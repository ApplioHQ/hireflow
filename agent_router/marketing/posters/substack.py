#!/usr/bin/env python3
"""Post to Substack (unofficial API via python-substack)."""
import argparse
import json
import sys
from pathlib import Path

CREDS = Path(__file__).resolve().parent.parent / "credentials.json"


def load_creds():
    data = json.loads(CREDS.read_text())
    return data.get("substack", {})


def post(title, body, subtitle="", draft=False):
    creds = load_creds()
    email = creds.get("email")
    password = creds.get("password")
    pub_url = creds.get("publication_url")
    if not email or not password or not pub_url:
        return {"ok": False, "error": "No substack email/password/publication_url in credentials.json"}

    try:
        from substack import Api
    except ImportError:
        return {"ok": False, "error": "python-substack not installed. Run: pip install python-substack"}

    try:
        api = Api(email=email, password=password, publication_url=pub_url)
        result = api.post(title=title, subtitle=subtitle, body=body, draft=draft)
        return {"ok": True, "id": str(result.get("id", "")), "url": result.get("canonical_url", "")}
    except Exception as e:
        return {"ok": False, "error": str(e)[:300]}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="Post to Substack")
    p.add_argument("--title", required=True)
    p.add_argument("--file", required=True, help="HTML or markdown file with the article body")
    p.add_argument("--subtitle", default="")
    p.add_argument("--draft", action="store_true", help="Create as draft")
    args = p.parse_args()

    body = Path(args.file).read_text()
    result = post(args.title, body, subtitle=args.subtitle, draft=args.draft)
    print(json.dumps(result))
    sys.exit(0 if result["ok"] else 1)
