"""Query-time helpers shared by the eval scripts: embed a question and run
the hybrid search function in Postgres."""
from __future__ import annotations

import os
from dataclasses import dataclass

from .ingest import EMBED_DIM, EMBED_MODEL, vector_literal


@dataclass(frozen=True)
class Hit:
    chunk_id: int
    document_id: str
    title: str
    source_url: str
    page: int
    content: str
    score: float
    vector_rank: int | None
    text_rank: int | None


def embed_queries(texts: list[str]) -> list[list[float]]:
    import voyageai

    client = voyageai.Client(api_key=os.environ["VOYAGE_API_KEY"])
    out: list[list[float]] = []
    for i in range(0, len(texts), 64):
        result = client.embed(texts[i : i + 64], model=EMBED_MODEL,
                              input_type="query", output_dimension=EMBED_DIM)
        out.extend(result.embeddings)
    return out


def search(conn, question: str, embedding: list[float], k: int = 5) -> list[Hit]:
    rows = conn.execute(
        "select * from public.match_chunks(%s::extensions.vector, %s, %s)",
        (vector_literal(embedding), question, k),
    ).fetchall()
    return [Hit(*row) for row in rows]
