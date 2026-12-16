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
# Some agency sites turn away non-browser clients, so a second try sends the
# headers a browser would send.
BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/140.0 Safari/537.36"
    ),
    "Accept": "application/pdf,text/html;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}


def candidate_urls(doc: dict) -> list[str]:
    """The listed URL, any mirrors, and the www / non-www form of each."""
    urls = [doc["url"], *doc.get("mirrors", [])]
    out: list[str] = []
    for url in urls:
        variants = [url]
        if url.startswith("https://www."):
            variants.append("https://" + url[len("https://www."):])
        elif url.startswith("https://"):
            variants.append("https://www." + url[len("https://"):])
        for v in variants:
            if v not in out:
                out.append(v)
    return out


def fetch_once(url: str, headers: dict) -> bytes:
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=120) as resp:
        return resp.read()


def fetch(doc: dict) -> tuple[bytes, str]:
    """Try every candidate URL with both header sets. Returns (bytes, url)."""
    errors = []
    for url in candidate_urls(doc):
        for headers in ({"User-Agent": UA}, BROWSER_HEADERS):
            for attempt in range(2):
                try:
                    data = fetch_once(url, headers)
                except Exception as exc:
                    errors.append(f"{url}: {exc}")
                    if "Name or service not known" in str(exc) or "404" in str(exc):
                        break  # retrying the same request won't help
                    time.sleep(2 * (attempt + 1))
                    continue
                if data.startswith(b"%PDF"):
                    return data, url
                errors.append(f"{url}: response is not a PDF")
                break
    raise RuntimeError("; ".join(errors[-4:]))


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
            try:
                data, used = fetch(doc)
            except Exception as exc:
                failures.append((doc["id"], str(exc)))
                continue
            note = "" if used == doc["url"] else "  (from another address; update sources.json)"
            print(f"ok    {doc['id']} <- {used}{note}")
            path.write_bytes(data)
        checksums[doc["id"]] = hashlib.sha256(data).hexdigest()
    (OUT / "checksums.json").write_text(json.dumps(checksums, indent=2) + "\n")
    for doc_id, why in failures:
        print(f"FAILED {doc_id}: {why}", file=sys.stderr)
    print(f"{len(checksums)}/{len(docs)} documents ready in {OUT.relative_to(ROOT)}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
