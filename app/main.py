"""IELTS Speaking Practice: PDF-backed prompts, recording and strict coaching."""
from __future__ import annotations

import uuid
import asyncio
import functools
import logging
import time
from typing import Literal
from datetime import datetime, timezone

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
import httpx

from .audio import InvalidAudio, transcript_metrics, prepare_audio
from .coach import AIUnavailable, TranscriptionUnavailable, evaluate, has_whisper, transcribe
from .config import PROJECT_ROOT, Settings, load_settings
from .db import Database
from .questions import BY_ID, Question
from .question_bank import load_bank, select_mock

WEB_DIR = PROJECT_ROOT / 'web'
logger = logging.getLogger(__name__)


def provider_status(exc: Exception) -> int:
    cause = exc.__cause__ or exc
    if isinstance(cause, httpx.TimeoutException):
        return 504
    if isinstance(cause, httpx.HTTPStatusError):
        status = cause.response.status_code
        # A server-owned key failure is a provider/configuration error, not
        # authentication failure by the person using the local application.
        return status if status in (413, 429) else 502
    if isinstance(cause, httpx.NetworkError):
        return 502
    return 422


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    database = Database(settings.data_dir / 'practice.db')
    bank = load_bank()
    database.install_question_bank(bank)
    def find_question(identifier: str) -> Question | None:
        row=database.question_by_id(identifier)
        if row:
            return Question(row['id'],row['part'],row['topic'],row['prompt'],tuple(row['cues']))
        # Compatibility only for a recording/history created before the PDF bank.
        return BY_ID.get(identifier)
    app = FastAPI(title='IELTS Speaking Practice', version='2.5.0',
                  description='Optional Groq STT/feedback. Unofficial language-only estimates, not IELTS scores.')
    request_locks = [asyncio.Lock() for _ in range(32)]
    stages: dict[str, str] = {}

    def stage(request_id: str, value: str):
        if len(stages) >= 256 and request_id not in stages:
            stages.pop(next(iter(stages)))
        stages[request_id] = value

    def serialized_request(handler):
        @functools.wraps(handler)
        async def wrapped(*args, **kwargs):
            request_id = kwargs.get('request_id', '')
            if request_id and (len(request_id) > 64 or not all(
                    ch.isascii() and (ch.isalnum() or ch in '-_') for ch in request_id)):
                raise HTTPException(422, 'Invalid request ID.')
            lock = request_locks[hash(request_id) % len(request_locks)]
            async with lock:
                existing = database.get(request_id) if request_id else None
                if existing:
                    upload = kwargs.get('audio')
                    if upload:
                        await upload.close()
                    if (existing['question_id'] != kwargs['question_id'] or
                        (kwargs.get('session_id') and existing['session_id'] != kwargs['session_id'])):
                        raise HTTPException(409, 'This request ID belongs to a different question/session.')
                    return existing
                try:
                    return await handler(*args, **kwargs)
                except Exception:
                    if request_id:
                        stage(request_id, 'error')
                    raise
        return wrapped

    @app.get('/api/attempt-status/{request_id}')
    def attempt_status(request_id: str):
        current = stages.get(request_id)
        if current is None:
            saved = database.get(request_id)
            current = ('completed' if saved.get('evaluation') else 'feedback_error') if saved else 'uploading'
        return {'stage': current}

    @app.get('/api/health')
    def health():
        return {'ok': True, 'version': '2.5.0'}

    @app.get('/api/config')
    def config():
        return {
            'ai_enabled': settings.ai_enabled,
            'llm_provider': settings.llm_provider,
            'local_stt_available': has_whisper(),
            'cloud_stt_available': settings.cloud_stt_available,
            'stt_provider': settings.stt_provider,
            'stt_available': (settings.stt_provider in ('auto', 'whisper') and has_whisper())
                             or settings.cloud_stt_available,
            'model': settings.groq_model if settings.ai_enabled else None,
            'stt_model': settings.groq_stt_model if settings.cloud_stt_available else None,
            'audio_storage': False,
            'max_audio_bytes': settings.max_audio_bytes,
            'strict_relevance_gate': True,
            'question_bank': {key:value for key,value in bank.items() if key!='questions'},
            'question_count': len(bank['questions']),
            'disclaimer': 'Review your transcript before requesting language and answer-development feedback.',
        }

    @app.get('/api/questions')
    def questions(part: int | None = Query(default=None, ge=1, le=3), topic: str | None = None):
        items = database.questions(part=part, topic=topic)
        return {'questions': items, 'total': len(items),
                'topics': sorted(set(q['topic'] for q in database.questions(part=part)))}

    @app.get('/api/mock')
    def mock(seed: int | None = None):
        return {'questions': select_mock(database.questions(),seed), 'note': 'PDF forecast practice: 5 Part 1, 1 cue card, 4 linked Part 3 prompts.'}

    @app.get('/api/stats')
    def stats():
        return database.stats()

    @app.get('/api/attempts')
    def attempts(limit: int = Query(30, ge=1, le=100), offset: int = Query(0, ge=0)):
        return {'attempts': database.list(limit, offset)}

    @app.get('/api/attempts/{attempt_id}')
    def attempt(attempt_id: str):
        item = database.get(attempt_id)
        if not item:
            raise HTTPException(status_code=404, detail='Attempt not found.')
        return item

    @app.post('/api/attempts/{attempt_id}/retry-feedback')
    async def retry_feedback(attempt_id: str):
        async with request_locks[hash(attempt_id) % len(request_locks)]:
            return await evaluate_saved_attempt(attempt_id)

    async def evaluate_saved_attempt(attempt_id: str):
        # Regrade the stored transcript only. Never retranscribe or upload audio here.
        existing = database.get(attempt_id)
        if existing is None:
            raise HTTPException(status_code=404, detail='Attempt not found.')
        if not settings.ai_enabled:
            raise HTTPException(status_code=503, detail='AI coach not configured. Add GROQ_API_KEY to .env.')
        current = find_question(existing['question_id'])
        snapshot = existing['metrics'].get('question_snapshot', {})
        saved_cues = snapshot.get('cues') if isinstance(snapshot,dict) and snapshot.get('id') == existing['question_id'] and snapshot.get('prompt') == existing['prompt'] else None
        cues = tuple(saved_cues) if isinstance(saved_cues,list) and all(isinstance(cue,str) for cue in saved_cues) else (
            current.cues if current and current.prompt == existing['prompt'] else ())
        question = Question(existing['question_id'],existing['part'],existing['topic'],existing['prompt'],
            cues)
        if question is None:
            raise HTTPException(status_code=422, detail='Original question no longer exists.')
        audio_stats = existing['metrics'].get('audio')
        try:
            stage(attempt_id, 'evaluating')
            assessment = await run_in_threadpool(evaluate, question, existing['transcript'], settings, audio_stats)
        except AIUnavailable as exc:
            database.update_feedback(attempt_id, existing.get('evaluation'), str(exc))
            stage(attempt_id, 'feedback_error')
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        stage(attempt_id, 'saving')
        database.update_feedback(attempt_id, assessment, None)
        stage(attempt_id, 'completed')
        return database.get(attempt_id)

    @app.delete('/api/attempts')
    def clear_history():
        return {'deleted': database.delete_all()}

    async def prepare_recording(audio: UploadFile, question: Question) -> tuple[bytes, dict]:
        try:
            audio_bytes = await audio.read(settings.max_audio_bytes + 1)
        finally:
            await audio.close()
        if len(audio_bytes) > settings.max_audio_bytes:
            raise HTTPException(413, 'Recording exceeds the application upload limit.')
        try:
            started = time.monotonic()
            prepared = await run_in_threadpool(prepare_audio, audio_bytes, audio.content_type or '',
                max_duration_seconds=120 if question.part == 2 else None)
        except InvalidAudio as exc:
            raise HTTPException(422, str(exc)) from exc
        stats = prepared.metrics
        if stats['active_seconds'] < 0.2 or stats['speech_ratio'] < 0.02:
            raise HTTPException(422, 'The recording appears silent. Check microphone permission and try again.')
        logger.info('Audio prepared input_bytes=%s provider_bytes=%s format=%s duration=%.2f elapsed=%.2fs',
            len(audio_bytes), len(prepared.data), prepared.mime_type,
            stats['duration_seconds'], time.monotonic() - started)
        provider_audio = prepared.pcm_wav if settings.stt_provider == 'whisper' else prepared.data
        return provider_audio, stats

    @app.post('/api/transcribe')
    async def preview_transcript(
        question_id: str = Form(...),
        allow_cloud_audio: bool = Form(False),
        audio: UploadFile = File(...),
    ):
        question = find_question(question_id)
        if question is None:
            raise HTTPException(404, 'Invalid question ID.')
        audio_bytes, stats = await prepare_recording(audio, question)
        try:
            transcript, source = await run_in_threadpool(
                transcribe, audio_bytes, settings, allow_cloud_audio)
        except (TranscriptionUnavailable, AIUnavailable) as exc:
            raise HTTPException(provider_status(exc), str(exc)) from exc
        if not transcript.strip():
            raise HTTPException(422, 'No spoken answer detected.')
        if len(transcript) > 10000:
            raise HTTPException(422, 'Transcription is too long (maximum 10,000 characters).')
        return {'transcript': transcript, 'transcription_source': source,
                'duration_seconds': round(stats['duration_seconds'], 2)}

    @app.post('/api/attempts', status_code=201)
    @serialized_request
    async def create_attempt(
        question_id: str = Form(...),
        transcript: str = Form(''),
        transcription_source: Literal['manual', 'groq_whisper', 'local_whisper'] = Form('manual'),
        duration_seconds: float = Form(0, ge=0, le=210),
        session_id: str = Form(''),
        request_id: str = Form(''),
        allow_cloud_audio: bool = Form(False),
        audio: UploadFile | None = File(default=None),
    ):
        question = find_question(question_id)
        request_id = request_id or str(uuid.uuid4())
        stage(request_id, 'preparing')
        if question is None:
            raise HTTPException(404, 'Invalid question ID.')
        transcript = transcript.strip()
        if len(transcript) > 10000:
            raise HTTPException(422, 'Transcript must be 10,000 characters or fewer.')
        if session_id and (len(session_id) > 64 or not all(ch.isalnum() or ch in '-_' for ch in session_id)):
            raise HTTPException(422, 'Invalid session ID.')

        audio_bytes = None
        audio_stats = None
        if audio is not None and audio.filename:
            audio_bytes, audio_stats = await prepare_recording(audio, question)
            duration_seconds = audio_stats['duration_seconds']

        source = transcription_source if audio_bytes and transcript else 'manual'
        if not transcript:
            if not audio_bytes:
                raise HTTPException(422, 'Record an answer or enter its transcript before evaluation.')
            try:
                stage(request_id, 'transcribing')
                transcript, source = await run_in_threadpool(transcribe, audio_bytes, settings, allow_cloud_audio)
            except (TranscriptionUnavailable, AIUnavailable) as exc:
                raise HTTPException(provider_status(exc), str(exc)) from exc
        if not transcript.strip():
            raise HTTPException(422, 'No spoken or written answer detected.')
        if len(transcript) > 10000:
            raise HTTPException(422, 'Transcription is too long (maximum 10,000 characters).')

        metrics = transcript_metrics(transcript, duration_seconds, audio_stats)
        metrics['question_snapshot'] = question.serialize()
        assessment = None
        ai_error = None
        entry = {
            'id': request_id,
            'session_id': session_id or str(uuid.uuid4()),
            'created_at': datetime.now(timezone.utc).isoformat(),
            'question_id': question.id,
            'part': question.part,
            'topic': question.topic,
            'prompt': question.prompt,
            'transcript': transcript,
            'transcription_source': source,
            'duration_seconds': round(float(duration_seconds), 2),
            'metrics': metrics,
            'evaluation': assessment,
            'ai_error': 'Feedback pending. Retry AI feedback if the connection was interrupted.',
            'cloud_audio_used': source == 'groq_whisper',
            'estimated_band': None,  # Never emit an IELTS overall score from text-only Groq.
            'language_estimate_band': assessment['language_estimate_band'] if assessment else None,
        }
        # Persist the transcript BEFORE asking the language model. A dropped
        # browser response or process restart must never require Whisper again.
        stage(request_id, 'saving_transcript')
        database.add(entry)
        if settings.ai_enabled:
            try:
                stage(request_id, 'evaluating')
                assessment = await run_in_threadpool(evaluate, question, transcript, settings, audio_stats)
            except AIUnavailable as exc:
                ai_error = str(exc)
        else:
            ai_error = 'AI coach not configured. Add GROQ_API_KEY to .env and restart.'
        stage(request_id, 'saving')
        database.update_feedback(request_id, assessment, ai_error)
        stage(request_id, 'completed' if assessment else 'feedback_error')
        return database.get(request_id)

    @app.get('/', include_in_schema=False)
    def index():
        return FileResponse(WEB_DIR / 'index.html')

    app.mount('/static', StaticFiles(directory=WEB_DIR), name='static')
    return app


app = create_app()
