"""Check that every in-scope question's evidence quote appears in its document,
and fill in the real PDF page number.

Run after scripts/fetch_docs.py. Writes the page back into evals/questions.jsonl
(page_status becomes "verified") and exits non-zero if any quote can't be found,
so a question never points at a page that doesn't support it.

Usage: python evals/verify_questions.py [--check]   (--check: don't write)
"""
from __future__ import annotations

import difflib
import json
import re
import sys
import unicodedata
from pathlib import Path

from pypdf import PdfReader

ROOT = Path(__file__).resolve().parent.parent
QUESTIONS = ROOT / "evals" / "questions.jsonl"
PDF_DIR = ROOT / "docs" / "pdf"

_SUBS = {"\u2013": "-", "\u2014": "-", "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u00ba": "\u00b0", "\u00ad": ""}


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFKC", text)
    for a, b in _SUBS.items():
        text = text.replace(a, b)
    text = re.sub(r"-\s*\n\s*", "", text)  # join hyphenated line breaks
    text = re.sub(r"\s+", " ", text)
    text = re.sub(r"\s+([.,;:])", r"\1", text)
    return text.lower().strip()


def best_page(pages: list[str], quote: str) -> tuple[int | None, float]:
    """Return (1-based page, score). Exact substring scores 1.0."""
    q = normalize(quote)
    for i, page in enumerate(pages, 1):
        if q in page:
            return i, 1.0
    best = (None, 0.0)
    for i, page in enumerate(pages, 1):
        matcher = difflib.SequenceMatcher(None, page, q, autojunk=False)
        match = matcher.find_longest_match(0, len(page), 0, len(q))
        start = max(0, match.a - match.b)
        window = page[start : start + len(q) + 20]
        score = difflib.SequenceMatcher(None, window, q).ratio()
        if score > best[1]:
            best = (i, score)
    return best


def main() -> int:
    write = "--check" not in sys.argv
    rows = [json.loads(line) for line in QUESTIONS.read_text().splitlines() if line.strip()]
    cache: dict[str, list[str]] = {}
    problems = []
    for row in rows:
        if row["type"] != "in_scope":
            continue
        path = PDF_DIR / f"{row['doc']}.pdf"
        if not path.exists():
            problems.append(f"{row['id']}: missing {path.name} (run scripts/fetch_docs.py)")
            continue
        if row["doc"] not in cache:
            cache[row["doc"]] = [normalize(p.extract_text() or "") for p in PdfReader(path).pages]
        page, score = best_page(cache[row["doc"]], row["evidence"])
        if page is not None and score >= 0.85:
            row["page"] = page
            row["page_status"] = "verified" if score == 1.0 else f"fuzzy:{score:.2f}"
        else:
            row["page_status"] = "not_found"
            problems.append(f"{row['id']}: evidence not found in {row['doc']} (best {score:.2f} on p.{page})")
    if write:
        QUESTIONS.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
    for p in problems:
        print(p, file=sys.stderr)
    ok = sum(1 for r in rows if r["type"] == "in_scope") - len(problems)
    print(f"{ok} questions verified, {len(problems)} problems")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
