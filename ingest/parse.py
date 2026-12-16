"""Turn PDF, DOCX and XLSX files into numbered pages of clean text.

Pages matter because every answer cites one. A PDF page is a page. A Word
file has no fixed pages, so each block of about 500 words counts as one. Each
sheet of a spreadsheet counts as one page.
"""
from __future__ import annotations

import re
from pathlib import Path

WORDS_PER_DOCX_PAGE = 500


def clean(text: str) -> str:
    text = text.replace("\u00ad", "")                  # soft hyphens
    text = re.sub(r"(\w)-\n(\w)", r"\1\2", text)        # words split across lines
    text = re.sub(r"[ \t\u00a0]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def pdf_pages(path: Path) -> list[tuple[int, str]]:
    from pypdf import PdfReader

    reader = PdfReader(str(path))
    return [(i, clean(page.extract_text() or "")) for i, page in enumerate(reader.pages, start=1)]


def docx_pages(path: Path) -> list[tuple[int, str]]:
    import docx

    paragraphs = [p.text for p in docx.Document(str(path)).paragraphs if p.text.strip()]
    pages: list[tuple[int, str]] = []
    current: list[str] = []
    words = 0
    for para in paragraphs:
        current.append(para)
        words += len(para.split())
        if words >= WORDS_PER_DOCX_PAGE:
            pages.append((len(pages) + 1, clean("\n".join(current))))
            current, words = [], 0
    if current:
        pages.append((len(pages) + 1, clean("\n".join(current))))
    return pages


def xlsx_pages(path: Path) -> list[tuple[int, str]]:
    import openpyxl

    wb = openpyxl.load_workbook(str(path), read_only=True, data_only=True)
    pages = []
    for i, ws in enumerate(wb.worksheets, start=1):
        rows = []
        for row in ws.iter_rows(values_only=True):
            cells = ["" if v is None else str(v) for v in row]
            if any(cells):
                rows.append(" | ".join(cells).rstrip(" |"))
        pages.append((i, clean(f"Sheet: {ws.title}\n" + "\n".join(rows))))
    wb.close()
    return pages


def extract_pages(path: Path) -> list[tuple[int, str]]:
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        return pdf_pages(path)
    if suffix == ".docx":
        return docx_pages(path)
    if suffix == ".xlsx":
        return xlsx_pages(path)
    raise ValueError(f"unsupported file type: {path.name}")
