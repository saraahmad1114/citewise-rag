"""Download every document listed in docs/sources.json into docs/pdf/.

The PDFs are U.S. federal government works (public domain), but they are not
committed to the repo: this script fetches them from the agencies' own sites.
It records each file's SHA-256 in docs/pdf/checksums.json so ingestion can
skip unchanged files.

Usage: python scripts/fetch_docs.py [--force]
"""
from __future__ import annotations

import hashlib
import json
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCES = ROOT / "docs" / "sources.json"
OUT = ROOT / "docs" / "pdf"
UA = "citewise-rag document fetcher (+https://github.com/saraahmad1114/citewise-rag)"


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                return resp.read()
        except Exception as exc:  # network hiccups: retry with backoff
            if attempt == 2:
                raise
            print(f"  retry after error: {exc}")
            time.sleep(2 * (attempt + 1))
    raise RuntimeError("unreachable")


def main() -> int:
    force = "--force" in sys.argv
    OUT.mkdir(parents=True, exist_ok=True)
    docs = json.loads(SOURCES.read_text())["documents"]
    checksums: dict[str, str] = {}
    failures = []
    for doc in docs:
        path = OUT / f"{doc['id']}.pdf"
        if path.exists() and not force:
            data = path.read_bytes()
            print(f"have  {path.name}")
        else:
            print(f"fetch {doc['url']}")
            try:
                data = fetch(doc["url"])
            except Exception as exc:
                failures.append((doc["id"], str(exc)))
                continue
            if not data.startswith(b"%PDF"):
                failures.append((doc["id"], "response is not a PDF"))
                continue
            path.write_bytes(data)
        checksums[doc["id"]] = hashlib.sha256(data).hexdigest()
    (OUT / "checksums.json").write_text(json.dumps(checksums, indent=2) + "\n")
    for doc_id, why in failures:
        print(f"FAILED {doc_id}: {why}", file=sys.stderr)
    print(f"{len(checksums)}/{len(docs)} documents ready in {OUT.relative_to(ROOT)}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
