"""Load the documents in docs/pdf into Supabase as embedded, searchable chunks.

    python -m ingest.ingest --dry-run   # parse and chunk only; no keys needed
    python -m ingest.ingest             # embed with Voyage and write to Postgres
    python -m ingest.ingest --force     # re-ingest even unchanged documents

Needs VOYAGE_API_KEY and DATABASE_URL in the environment or in .env.
A document whose file checksum matches the one stored is skipped.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path

from .chunk import Chunk, chunk_pages
from .parse import extract_pages

ROOT = Path(__file__).resolve().parent.parent
SOURCES = ROOT / "docs" / "sources.json"
DOC_DIR = ROOT / "docs" / "pdf"
TEST_SOURCES = ROOT / "docs" / "test" / "sources.json"
TEST_DIR = ROOT / "docs" / "test"

EMBED_MODEL = "voyage-4-lite"
EMBED_DIM = 1024
EMBED_BATCH = 64


def load_env() -> None:
    try:
        from dotenv import load_dotenv
    except ImportError:
        return
    load_dotenv(ROOT / ".env")


def find_file(doc_id: str) -> Path | None:
    for folder in (DOC_DIR, TEST_DIR):
        for suffix in (".pdf", ".docx", ".xlsx"):
            path = folder / f"{doc_id}{suffix}"
            if path.exists():
                return path
    return None


def load_sources(include_tests: bool = True) -> list[dict]:
    docs = json.loads(SOURCES.read_text())["documents"]
    if include_tests and TEST_SOURCES.exists():
        docs += json.loads(TEST_SOURCES.read_text())["documents"]
    return docs


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def vector_literal(values: list[float]) -> str:
    return "[" + ",".join(f"{v:.7g}" for v in values) + "]"


def embed_documents(texts: list[str]) -> list[list[float]]:
    import voyageai

    client = voyageai.Client(api_key=os.environ["VOYAGE_API_KEY"])
    out: list[list[float]] = []
    for i in range(0, len(texts), EMBED_BATCH):
        batch = texts[i : i + EMBED_BATCH]
        for attempt in range(5):
            try:
                result = client.embed(
                    batch,
                    model=EMBED_MODEL,
                    input_type="document",
                    output_dimension=EMBED_DIM,
                )
                break
            except Exception as exc:  # rate limits on free tiers are common
                if attempt == 4:
                    raise
                wait = 2 ** attempt * 5
                print(f"  embed retry in {wait}s: {exc}")
                time.sleep(wait)
        out.extend(result.embeddings)
    return out


def write_document(conn, doc: dict, checksum: str, page_count: int,
                   chunks: list[Chunk], vectors: list[list[float]]) -> None:
    with conn.transaction():
        conn.execute(
            """
            insert into public.documents (id, title, publisher, year, source_url, checksum, page_count, ingested_at)
            values (%s, %s, %s, %s, %s, %s, %s, now())
            on conflict (id) do update set
              title = excluded.title, publisher = excluded.publisher, year = excluded.year,
              source_url = excluded.source_url, checksum = excluded.checksum,
              page_count = excluded.page_count, ingested_at = now()
            """,
            (doc["id"], doc["title"], doc.get("publisher"), doc.get("year"),
             doc["url"], checksum, page_count),
        )
        conn.execute("delete from public.chunks where document_id = %s", (doc["id"],))
        with conn.cursor() as cur:
            cur.executemany(
                """
                insert into public.chunks (document_id, chunk_index, page, content, token_count, embedding)
                values (%s, %s, %s, %s, %s, %s::extensions.vector)
                """,
                [
                    (doc["id"], c.index, c.page, c.content, c.token_count, vector_literal(v))
                    for c, v in zip(chunks, vectors, strict=True)
                ],
            )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dry-run", action="store_true", help="parse and chunk only")
    parser.add_argument("--force", action="store_true", help="re-ingest unchanged documents")
    parser.add_argument("--only", nargs="*", help="document ids to ingest")
    parser.add_argument("--skip-tests", action="store_true", help="leave out the planted injection-test documents")
    args = parser.parse_args(argv)

    load_env()
    docs = load_sources(include_tests=not args.skip_tests)
    if args.only:
        docs = [d for d in docs if d["id"] in set(args.only)]

    conn = None
    stored: dict[str, str] = {}
    if not args.dry_run:
        missing = [k for k in ("VOYAGE_API_KEY", "DATABASE_URL") if not os.environ.get(k)]
        if missing:
            print(f"Missing {', '.join(missing)}. Add them to .env, or use --dry-run.", file=sys.stderr)
            return 2
        import psycopg

        conn = psycopg.connect(os.environ["DATABASE_URL"], autocommit=True)
        stored = dict(conn.execute("select id, checksum from public.documents").fetchall())

    total_chunks = 0
    problems = []
    for doc in docs:
        path = find_file(doc["id"])
        if path is None:
            problems.append(f"{doc['id']}: no file in docs/pdf (run scripts/fetch_docs.py)")
            continue
        checksum = sha256(path)
        if stored.get(doc["id"]) == checksum and not args.force:
            print(f"skip  {doc['id']} (unchanged)")
            continue
        pages = extract_pages(path)
        chunks = chunk_pages(pages)
        if not chunks:
            problems.append(f"{doc['id']}: no text extracted")
            continue
        total_chunks += len(chunks)
        tokens = sum(c.token_count for c in chunks)
        print(f"parse {doc['id']}: {len(pages)} pages, {len(chunks)} chunks, ~{tokens} tokens")
        if args.dry_run:
            continue
        vectors = embed_documents([c.content for c in chunks])
        write_document(conn, doc, checksum, len(pages), chunks, vectors)
        print(f"wrote {doc['id']}")

    if conn is not None:
        conn.close()
    for p in problems:
        print(f"PROBLEM {p}", file=sys.stderr)
    print(f"{total_chunks} chunks {'parsed' if args.dry_run else 'written'}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
