"""Server-only settings for Groq AI. Never expose keys in HTTP responses."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import dotenv_values

PROJECT_ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    groq_api_key: str = ''
    groq_model: str = 'openai/gpt-oss-20b'
    groq_stt_model: str = 'whisper-large-v3-turbo'
    llm_provider: str = 'groq'
    stt_provider: str = 'groq'
    whisper_model: str = 'base.en'
    max_audio_bytes: int = 16 * 1024 * 1024
    groq_connect_timeout: float = 10.0
    groq_read_timeout: float = 120.0
    groq_write_timeout: float = 120.0
    groq_pool_timeout: float = 10.0
    groq_total_timeout: float = 250.0

    @property
    def ai_enabled(self) -> bool:
        return self.llm_provider == 'groq' and bool(self.groq_api_key)

    @property
    def cloud_stt_available(self) -> bool:
        return self.stt_provider in ('groq', 'auto') and bool(self.groq_api_key)


def load_settings() -> Settings:
    # Read the key from the file only; never reuse or update the shell key.
    file_settings = {
        key: value
        for key, value in dotenv_values(PROJECT_ROOT / '.env', interpolate=False).items()
        if value is not None
    }
    # Keep environment overrides for non-secret settings such as Docker's data path.
    values = {**file_settings, **os.environ}
    stt = values.get('STT_PROVIDER', 'groq').lower().strip()
    if stt not in ('auto', 'whisper', 'groq', 'none'):
        raise ValueError('STT_PROVIDER must be auto, whisper, groq or none')
    llm = values.get('LLM_PROVIDER', 'groq').lower().strip()
    if llm not in ('groq', 'none'):
        raise ValueError('LLM_PROVIDER must be groq or none')
    data_dir = Path(values.get('APP_DATA_DIR', './data')).expanduser()
    if not data_dir.is_absolute():
        data_dir = PROJECT_ROOT / data_dir
    timeout_values = {}
    for phase, default in (('connect', 10.), ('read', 120.), ('write', 120.), ('pool', 10.), ('total', 250.)):
        name = f'GROQ_{phase.upper()}_TIMEOUT'
        value = float(values.get(name, str(default)))
        if not 0 < value <= 3600:
            raise ValueError(f'{name} must be greater than zero and at most 3600 seconds')
        timeout_values[f'groq_{phase}_timeout'] = value
    return Settings(
        data_dir=data_dir.resolve(),
        groq_api_key=(file_settings.get('GROQ_API_KEY') or os.environ.get('GROQ_API_KEY', '')).strip(),
        groq_model=values.get('GROQ_MODEL', 'openai/gpt-oss-20b').strip(),
        groq_stt_model=values.get('GROQ_STT_MODEL', 'whisper-large-v3-turbo').strip(),
        llm_provider=llm,
        stt_provider=stt,
        whisper_model=values.get('WHISPER_MODEL', 'base.en').strip(),
        **timeout_values,
    )
