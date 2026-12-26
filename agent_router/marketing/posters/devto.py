#!/usr/bin/env python3
"""Post an article to Dev.to."""
import argparse
import json
import ssl
import sys
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError

try:
    import certifi
    _CTX = ssl.create_default_context(cafile=certifi.where())
except ImportError:
    _CTX = None

CREDS = Path(__file__).resolve().parent.parent / "credentials.json"
API = "https://dev.to/api/articles"


def load_creds():
    data = json.loads(CREDS.read_text())
    return data.get("devto", {})


def post(title, body, tags=None, published=True):
    creds = load_creds()
    key = creds.get("api_key")
    if not key:
        return {"ok": False, "error": "No devto.api_key in credentials.json"}

    article = {"title": title, "body_markdown": body, "published": published}
    if tags:
        article["tags"] = [t.strip().lower() for t in tags.split(",")][:4]

    payload = json.dumps({"article": article}).encode()
    req = Request(API, data=payload, method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("api-key", key)
    req.add_header("User-Agent", "Applio/1.0")

    try:
        with urlopen(req, context=_CTX, timeout=30) as resp:
            result = json.loads(resp.read())
            return {"ok": True, "url": result.get("url", ""), "id": result.get("id")}
    except HTTPError as e:
        body = e.read().decode()
        return {"ok": False, "error": f"HTTP {e.code}: {body[:300]}"}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="Post to Dev.to")
    p.add_argument("--title", required=True)
    p.add_argument("--file", required=True, help="Markdown file with the article body")
    p.add_argument("--tags", default="", help="Comma-separated tags (max 4)")
    p.add_argument("--draft", action="store_true", help="Create as draft")
    args = p.parse_args()

    body = Path(args.file).read_text()
    result = post(args.title, body, tags=args.tags, published=not args.draft)
    print(json.dumps(result))
    sys.exit(0 if result["ok"] else 1)
