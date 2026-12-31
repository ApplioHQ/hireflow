#!/usr/bin/env python3
"""Post to a Facebook Page."""
import argparse
import json
import ssl
import sys
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from urllib.parse import urlencode

try:
    import certifi
    _CTX = ssl.create_default_context(cafile=certifi.where())
except ImportError:
    _CTX = None

CREDS = Path(__file__).resolve().parent.parent / "credentials.json"


def load_creds():
    data = json.loads(CREDS.read_text())
    return data.get("facebook", {})


def post(message, link=None):
    creds = load_creds()
    page_id = creds.get("page_id")
    token = creds.get("page_token")
    if not page_id or not token:
        return {"ok": False, "error": "No facebook.page_id or page_token in credentials.json"}

    params = {"message": message, "access_token": token}
    if link:
        params["link"] = link

    url = f"https://graph.facebook.com/v19.0/{page_id}/feed"
    payload = urlencode(params).encode()
    req = Request(url, data=payload, method="POST")

    try:
        with urlopen(req, context=_CTX, timeout=30) as resp:
            result = json.loads(resp.read())
            post_id = result.get("id", "")
            return {"ok": bool(post_id), "id": post_id, "url": f"https://facebook.com/{post_id}"}
    except HTTPError as e:
        body = e.read().decode()
        return {"ok": False, "error": f"HTTP {e.code}: {body[:300]}"}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="Post to Facebook Page")
    p.add_argument("--file", required=True, help="Text file with the post content")
    p.add_argument("--link", default=None, help="Optional link to attach")
    args = p.parse_args()

    text = Path(args.file).read_text()
    result = post(text, link=args.link)
    print(json.dumps(result))
    sys.exit(0 if result["ok"] else 1)
