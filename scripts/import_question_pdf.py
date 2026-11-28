r"""Extract a user-provided forecast PDF and install its questions into SQLite.

python scripts/import_question_pdf.py "F:\path\forecast.pdf"
Only the import command requires pypdf; runtime ships the extracted JSON.
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pypdf import PdfReader
from app.question_bank import BANK_PATH, extract_pages
from app.config import load_settings
from app.db import Database


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('pdf', type=Path)
    parser.add_argument('--extract-only', action='store_true')
    args = parser.parse_args()
    raw = args.pdf.read_bytes()
    reader = PdfReader(args.pdf)
    bank = extract_pages([page.extract_text() for page in reader.pages], args.pdf.name,
                         hashlib.sha256(raw).hexdigest())
    BANK_PATH.parent.mkdir(parents=True, exist_ok=True)
    BANK_PATH.write_text(json.dumps(bank, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    if not args.extract_only:
        database = Database(load_settings().data_dir / 'practice.db')
        database.install_question_bank(bank)
    print(json.dumps(dict(pages=bank['page_count'], total=len(bank['questions']),
        parts={part:sum(q['part']==part for q in bank['questions']) for part in (1,2,3)},
        warnings=bank['warnings']), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
