"""Retrieval check: does hybrid search put the right source in the top 5?

For each in-scope question it records two hits:
- document hit: a top-k chunk comes from the question's document, or from a
  document listed in also_in (those say the same thing).
- page hit: a top-k chunk comes from the question's document and page.

    python -m evals.retrieval_eval            # needs VOYAGE_API_KEY, DATABASE_URL
    python -m evals.retrieval_eval --k 8

Writes evals/results/retrieval.json and prints a summary.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
QUESTIONS = ROOT / "evals" / "questions.jsonl"
OUT = ROOT / "evals" / "results" / "retrieval.json"


def load_questions() -> list[dict]:
    rows = [json.loads(l) for l in QUESTIONS.read_text().splitlines() if l.strip()]
    return [r for r in rows if r["type"] == "in_scope"]


def score_hits(hits: list[tuple[str, int]], question: dict) -> dict:
    """hits are (document_id, page) pairs in rank order."""
    accepted = {question["doc"], *question.get("also_in", [])}
    doc_rank = next((i for i, (d, _) in enumerate(hits, 1) if d in accepted), None)
    page_rank = None
    if question.get("page") is not None:
        page_rank = next(
            (i for i, (d, p) in enumerate(hits, 1) if d == question["doc"] and p == question["page"]),
            None,
        )
    return {"doc_hit": doc_rank is not None, "doc_rank": doc_rank,
            "page_hit": page_rank is not None, "page_rank": page_rank,
            "page_known": question.get("page") is not None}


def summarize(results: list[dict]) -> dict:
    n = len(results)
    paged = [r for r in results if r["page_known"]]
    mrr = sum(1 / r["doc_rank"] for r in results if r["doc_rank"]) / n if n else 0.0
    return {
        "questions": n,
        "doc_hit_rate": round(sum(r["doc_hit"] for r in results) / n, 4) if n else 0.0,
        "page_hit_rate": round(sum(r["page_hit"] for r in paged) / len(paged), 4) if paged else None,
        "doc_mrr": round(mrr, 4),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--k", type=int, default=5)
    args = parser.parse_args(argv)

    from ingest.ingest import load_env
    load_env()
    missing = [k for k in ("VOYAGE_API_KEY", "DATABASE_URL") if not os.environ.get(k)]
    if missing:
        print(f"Missing {', '.join(missing)}. Add them to .env.", file=sys.stderr)
        return 2

    import psycopg
    from ingest.search import embed_queries, search

    questions = load_questions()
    vectors = embed_queries([q["question"] for q in questions])
    results = []
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        for q, vec in zip(questions, vectors, strict=True):
            hits = search(conn, q["question"], vec, k=args.k)
            scored = score_hits([(h.document_id, h.page) for h in hits], q)
            scored.update(id=q["id"], doc=q["doc"], page=q.get("page"),
                          retrieved=[f"{h.document_id} p.{h.page}" for h in hits])
            results.append(scored)

    summary = {"k": args.k, **summarize(results)}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"summary": summary, "results": results}, indent=2) + "\n")
    print(json.dumps(summary, indent=2))
    for r in results:
        if not r["doc_hit"]:
            print(f"MISS {r['id']} expected {r['doc']} p.{r['page']}; got {', '.join(r['retrieved'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
