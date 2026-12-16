"""Split page text into overlapping chunks of about 500 tokens.

Chunks never cross a page boundary, so each chunk's citation is exact. Token
counts are estimated from words (about 1.33 tokens per English word), which is
close enough for sizing and needs no tokenizer download.
"""
from __future__ import annotations

from dataclasses import dataclass

TOKENS_PER_WORD = 1.33
TARGET_TOKENS = 500
OVERLAP_TOKENS = 75
MIN_WORDS = 15  # skip near-empty pages such as covers and blank backs


@dataclass(frozen=True)
class Chunk:
    page: int
    index: int
    content: str
    token_count: int


def estimate_tokens(text: str) -> int:
    return round(len(text.split()) * TOKENS_PER_WORD)


def chunk_pages(
    pages: list[tuple[int, str]],
    target_tokens: int = TARGET_TOKENS,
    overlap_tokens: int = OVERLAP_TOKENS,
) -> list[Chunk]:
    size = max(1, int(target_tokens / TOKENS_PER_WORD))
    overlap = min(size - 1, int(overlap_tokens / TOKENS_PER_WORD))
    step = size - overlap
    chunks: list[Chunk] = []
    for page, text in pages:
        words = text.split()
        if len(words) < MIN_WORDS:
            continue
        start = 0
        while True:
            piece = words[start : start + size]
            content = " ".join(piece)
            chunks.append(Chunk(page, len(chunks), content, estimate_tokens(content)))
            if start + size >= len(words):
                break
            start += step
    return chunks
