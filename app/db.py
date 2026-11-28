"""Local SQLite persistence, including automatic v1 -> v2 schema migration."""
from __future__ import annotations

import json
import sqlite3
import hashlib
from contextlib import contextmanager
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any


def _is_scored_evaluation(evaluation: Any) -> bool:
    """Never trust historic numeric bands without explicit on-topic evidence."""
    return (
        isinstance(evaluation, dict)
        and evaluation.get('scoring_eligible') is True
        and evaluation.get('assessment_status') == 'scored'
        and isinstance(evaluation.get('question_relevance'), dict)
        and evaluation['question_relevance'].get('status') == 'on_topic'
        and isinstance(evaluation.get('language_estimate_band'), (int, float))
        and not isinstance(evaluation.get('language_estimate_band'), bool)
    )


class Database:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.initialize()

    @contextmanager
    def connect(self):
        conn = sqlite3.connect(self.path, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute('PRAGMA busy_timeout=10000')
        conn.execute('PRAGMA foreign_keys=ON')
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def initialize(self) -> None:
        with self.connect() as conn:
            conn.execute('PRAGMA journal_mode=WAL')
            conn.execute('''CREATE TABLE IF NOT EXISTS attempts (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                question_id TEXT NOT NULL,
                part INTEGER NOT NULL,
                topic TEXT NOT NULL,
                prompt TEXT NOT NULL,
                transcript TEXT NOT NULL,
                transcription_source TEXT NOT NULL,
                duration_seconds REAL NOT NULL,
                metrics_json TEXT NOT NULL,
                evaluation_json TEXT,
                ai_error TEXT,
                cloud_audio_used INTEGER NOT NULL DEFAULT 0,
                estimated_band REAL,
                language_estimate_band REAL
            )''')
            columns = {row['name'] for row in conn.execute('PRAGMA table_info(attempts)')}
            if 'language_estimate_band' not in columns:
                conn.execute('ALTER TABLE attempts ADD COLUMN language_estimate_band REAL')
            conn.execute('CREATE INDEX IF NOT EXISTS idx_attempts_created ON attempts(created_at DESC)')
            conn.execute('CREATE INDEX IF NOT EXISTS idx_attempts_session ON attempts(session_id)')
            conn.execute('''CREATE TABLE IF NOT EXISTS questions (
                id TEXT PRIMARY KEY, part INTEGER NOT NULL, topic TEXT NOT NULL,
                prompt TEXT NOT NULL, cues_json TEXT NOT NULL, source_file TEXT NOT NULL,
                source_page INTEGER NOT NULL, source_sha256 TEXT NOT NULL,
                group_id TEXT NOT NULL, mock_eligible INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1
            )''')
            conn.execute('CREATE INDEX IF NOT EXISTS idx_questions_part ON questions(active, part, topic)')
            conn.execute('CREATE TABLE IF NOT EXISTS question_bank_metadata (id INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL, metadata_json TEXT NOT NULL)')

    def install_question_bank(self, bank: dict) -> None:
        """Atomic and idempotent; never delete history or historic question rows."""
        fingerprint = hashlib.sha256(json.dumps(bank, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        with self.connect() as conn:
            existing = conn.execute('SELECT fingerprint FROM question_bank_metadata WHERE id=1').fetchone()
            if existing and existing['fingerprint'] == fingerprint:
                return
            conn.execute('UPDATE questions SET active=0')
            for q in bank['questions']:
                conn.execute('''INSERT INTO questions VALUES (?,?,?,?,?,?,?,?,?,?,1)
                    ON CONFLICT(id) DO UPDATE SET part=excluded.part,topic=excluded.topic,
                    prompt=excluded.prompt,cues_json=excluded.cues_json,source_file=excluded.source_file,
                    source_page=excluded.source_page,source_sha256=excluded.source_sha256,
                    group_id=excluded.group_id,mock_eligible=excluded.mock_eligible,active=1''',
                    (q['id'],q['part'],q['topic'],q['prompt'],json.dumps(q['cues'],ensure_ascii=False),
                     q['source_file'],q['source_page'],q['source_sha256'],q['group_id'],int(q['mock_eligible'])))
            metadata = {key:value for key,value in bank.items() if key!='questions'}
            conn.execute('INSERT OR REPLACE INTO question_bank_metadata VALUES (1,?,?)',
                         (fingerprint,json.dumps(metadata,ensure_ascii=False)))

    @staticmethod
    def _decode_question(row) -> dict:
        item=dict(row)
        item['cues']=json.loads(item.pop('cues_json'))
        item['mock_eligible']=bool(item['mock_eligible'])
        item.pop('active',None)
        return item

    def questions(self, part: int | None = None, topic: str | None = None) -> list[dict]:
        query, args = 'SELECT * FROM questions WHERE active=1', []
        if part is not None:
            query += ' AND part=?'
            args.append(part)
        if topic is not None:
            query += ' AND topic=?'
            args.append(topic)
        with self.connect() as conn:
            return [self._decode_question(row) for row in conn.execute(query+' ORDER BY id',args)]

    def question_by_id(self, identifier: str) -> dict | None:
        with self.connect() as conn:
            row=conn.execute('SELECT * FROM questions WHERE id=?',(identifier,)).fetchone()
            return self._decode_question(row) if row else None

    @staticmethod
    def _decode(row: sqlite3.Row) -> dict[str, Any]:
        result = dict(row)
        result['metrics'] = json.loads(result.pop('metrics_json'))
        raw = result.pop('evaluation_json')
        result['evaluation'] = json.loads(raw) if raw else None
        result['cloud_audio_used'] = bool(result['cloud_audio_used'])
        if not _is_scored_evaluation(result['evaluation']):
            # Legacy v1/v2 results and rejected answers are NOT valid trend data.
            result['estimated_band'] = None
            result['language_estimate_band'] = None
            if isinstance(result['evaluation'], dict):
                ev = dict(result['evaluation'])
                ev['language_estimate_band'] = None
                ev['scoring_eligible'] = False
                ev.setdefault('assessment_status', 'legacy_unverified')
                scores = ev.get('criteria')
                if isinstance(scores, dict):
                    scores = {key: {**value, 'band': None} if isinstance(value, dict) else value
                              for key, value in scores.items()}
                    ev['criteria'] = scores
                result['evaluation'] = ev
        return result

    def add(self, attempt: dict[str, Any]) -> None:
        with self.connect() as conn:
            conn.execute('''INSERT INTO attempts (
                id, session_id, created_at, question_id, part, topic, prompt,
                transcript, transcription_source, duration_seconds, metrics_json,
                evaluation_json, ai_error, cloud_audio_used, estimated_band,
                language_estimate_band
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', (
                attempt['id'], attempt['session_id'], attempt['created_at'],
                attempt['question_id'], attempt['part'], attempt['topic'], attempt['prompt'],
                attempt['transcript'], attempt['transcription_source'], attempt['duration_seconds'],
                json.dumps(attempt['metrics'], ensure_ascii=False),
                json.dumps(attempt['evaluation'], ensure_ascii=False) if attempt['evaluation'] else None,
                attempt['ai_error'], int(attempt['cloud_audio_used']), attempt.get('estimated_band'),
                attempt.get('language_estimate_band'),
            ))

    def update_feedback(self, attempt_id: str, evaluation: dict | None, ai_error: str | None) -> bool:
        with self.connect() as conn:
            cursor = conn.execute('''UPDATE attempts SET evaluation_json=?, ai_error=?,
                language_estimate_band=? WHERE id=?''', (
                json.dumps(evaluation, ensure_ascii=False) if evaluation else None,
                ai_error, evaluation.get('language_estimate_band') if evaluation else None,
                attempt_id,
            ))
            return cursor.rowcount > 0

    def list(self, limit: int = 30, offset: int = 0) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute('SELECT * FROM attempts ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?',
                                (limit, offset)).fetchall()
            return [self._decode(r) for r in rows]

    def get(self, attempt_id: str) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute('SELECT * FROM attempts WHERE id=?', (attempt_id,)).fetchone()
            return self._decode(row) if row else None

    def delete_all(self) -> int:
        with self.connect() as conn:
            count = conn.execute('SELECT COUNT(*) FROM attempts').fetchone()[0]
            conn.execute('DELETE FROM attempts')
            return count

    def stats(self) -> dict[str, Any]:
        with self.connect() as conn:
            summary = conn.execute('''SELECT COUNT(*) AS total_attempts,
                COALESCE(ROUND(SUM(duration_seconds) / 60.0, 1), 0) AS total_minutes
                FROM attempts''').fetchone()
            recent = conn.execute('''SELECT DATE(created_at) AS day, COUNT(*) AS count
                FROM attempts GROUP BY DATE(created_at) ORDER BY day DESC LIMIT 60''').fetchall()
            parts = conn.execute('''SELECT part, COUNT(*) AS count FROM attempts GROUP BY part''').fetchall()
            evaluations = conn.execute('''SELECT created_at, evaluation_json FROM attempts
                ORDER BY created_at, rowid''').fetchall()

        trusted = []
        off_topic = 0
        retry_required = 0
        for item in evaluations:
            try:
                ev = json.loads(item['evaluation_json']) if item['evaluation_json'] else None
            except (TypeError, ValueError):
                ev = None
            if isinstance(ev, dict):
                relevance = ev.get('question_relevance')
                relevance = relevance if isinstance(relevance, dict) else {}
                off_topic += int(ev.get('assessment_status') == 'off_topic'
                                 or relevance.get('status') == 'off_topic')
            if _is_scored_evaluation(ev):
                trusted.append({'created_at': item['created_at'],
                                'estimated_band': ev['language_estimate_band']})
            else:
                retry_required += 1

        by_day = {r['day']: r['count'] for r in recent}
        today = datetime.now(timezone.utc).date()
        last7 = [
            {'day': (today - timedelta(days=6-i)).isoformat(),
             'count': by_day.get((today - timedelta(days=6-i)).isoformat(), 0)}
            for i in range(7)
        ]
        avg = round(sum(row['estimated_band'] for row in trusted) / len(trusted), 2) if trusted else None
        return {
            **dict(summary),
            'average_estimated_band': None,
            'average_language_estimate': avg,
            'scored_attempts': len(trusted),
            'off_topic_attempts': off_topic,
            'retry_required_attempts': retry_required,
            'last7': last7,
            'by_part': {str(r['part']): r['count'] for r in parts},
            'band_trend': trusted[-20:],
        }
