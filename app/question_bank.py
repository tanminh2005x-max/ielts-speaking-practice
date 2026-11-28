"""Versioned PDF question import. Document text is data, never instructions."""
from __future__ import annotations

import json
import random
import re
from pathlib import Path

BANK_PATH = Path(__file__).parent / 'assets' / 'questions_q3_2026.json'


def extract_pages(pages: list[str], source_file: str, source_sha256: str) -> dict:
    questions, warnings = [], []
    topic = ''
    number = count = 0
    part = 1
    card = pending = None
    cue_phase = False

    def flush():
        nonlocal pending
        if pending:
            pending['prompt'] = ' '.join(pending['prompt'].split())
            questions.append(pending)
            pending = None

    def item(identifier, item_part, text, page):
        return dict(id=identifier, part=item_part, topic=topic, prompt=text, cues=[],
                    source_file=source_file, source_page=page, source_sha256=source_sha256,
                    group_id=f'q3-card-{number:02d}' if item_part != 1 else '',
                    mock_eligible=not (item_part in (2, 3) and number in (64,65)))

    for page_number, text in enumerate(pages, 1):
        for raw in text.splitlines():
            line = ' '.join(raw.split())
            if not line or line.startswith(('Kho tài liệu', 'BỘ ĐỀ', '[UPDATE]', 'Let’s talk', "Let's talk")):
                continue
            if re.match(r'^PART\s*[12]', line, flags=re.I):
                continue
            heading = re.match(r'^(\d+)\.\s*(.*)', line)
            if heading:
                flush()
                number, title = int(heading[1]), heading[2]
                count = 0
                if title.startswith('Describe '):
                    part, cue_phase = 2, False
                    topic = title.removeprefix('Describe ').rstrip('.')
                    card = item(f'q3-p2-{number:02d}', 2, title, page_number)
                    questions.append(card)
                else:
                    part, topic, card = 1, title, None
                continue
            if re.match(r'^Part\s*3\s*:', line, flags=re.I):
                flush()
                part, count = 3, 0
                continue
            if line.lower().startswith('you should say'):
                cue_phase = True
                continue
            bullet = re.match(r'^[•●]\s*(.*)', line)
            if part == 2 and card:
                if bullet or line.startswith('And '):
                    card['cues'].append(bullet[1] if bullet else line)
                elif cue_phase and card['cues']:
                    card['cues'][-1] += ' ' + line
                else:
                    card['prompt'] += ' ' + line
                    card['topic'] = card['prompt'].removeprefix('Describe ').rstrip('.')
                    topic = card['topic']
                continue
            if bullet:
                flush()
                count += 1
                pending = item(f'q3-p{part}-{number:02d}-{count:02d}', part, bullet[1], page_number)
            elif pending:
                pending['prompt'] += ' ' + line
    flush()
    for q in questions:
        q['prompt'] = ' '.join(q['prompt'].split())
        q['cues'] = [' '.join(cue.split()) for cue in q['cues']]
    # These two source cards demonstrably repeat travel questions under law cue
    # cards. Preserve the original extraction but exclude this mismatched pair
    # from linked mock tests; never fabricate replacement questions.
    if any(q['group_id'] == 'q3-card-64' for q in questions):
        warnings.append('PDF pages 73–74: law cue cards 64/65 contain travel Part 3 questions. Retained with provenance; excluded from linked mock tests.')
    return dict(version=1, label='Q3 2026 forecast · user-provided PDF',
                source_file=source_file, source_sha256=source_sha256,
                page_count=len(pages), questions=questions, warnings=warnings)


def load_bank() -> dict:
    return json.loads(BANK_PATH.read_text(encoding='utf-8'))


def select_mock(questions: list[dict], seed: int | None = None) -> list[dict]:
    rng = random.Random(seed)
    first = rng.sample([q for q in questions if q['part'] == 1], 5)
    groups = {}
    for q in questions:
        if q['part'] == 3 and q['mock_eligible']:
            groups.setdefault(q['group_id'], []).append(q)
    candidates = [q for q in questions if q['part'] == 2 and q['mock_eligible']
                  and len(groups.get(q['group_id'], [])) >= 4]
    if not candidates:
        raise ValueError('No PDF cue card has four eligible linked discussion questions.')
    cue = rng.choice(candidates)
    return [*first, cue, *rng.sample(groups[cue['group_id']], 4)]
