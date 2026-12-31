#!/usr/bin/env python3
"""Post to LinkedIn."""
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
API = "https://api.linkedin.com/rest/posts"


def load_creds():
    data = json.loads(CREDS.read_text())
    return data.get("linkedin", {})


def post(text):
    creds = load_creds()
    token = creds.get("access_token")
    urn = creds.get("person_urn")
    if not token or not urn:
        return {"ok": False, "error": "No linkedin.access_token or person_urn in credentials.json"}

    payload = json.dumps({
        "author": urn,
        "commentary": text,
        "visibility": "PUBLIC",
        "distribution": {"feedDistribution": "MAIN_FEED", "targetEntities": [], "thirdPartyDistributionChannels": []},
        "lifecycleState": "PUBLISHED",
    }).encode()

    req = Request(API, data=payload, method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("LinkedIn-Version", "202610")
    req.add_header("X-Restli-Protocol-Version", "2.0.0")

    try:
        with urlopen(req, context=_CTX, timeout=30) as resp:
            loc = resp.headers.get("x-restli-id", "")
            return {"ok": bool(loc), "id": loc, "url": f"https://www.linkedin.com/feed/update/{loc}/"}
    except HTTPError as e:
        body = e.read().decode()
        return {"ok": False, "error": f"HTTP {e.code}: {body[:300]}"}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="Post to LinkedIn")
    p.add_argument("--file", required=True, help="Text file with the post content")
    args = p.parse_args()

    text = Path(args.file).read_text()
    result = post(text)
    print(json.dumps(result))
    sys.exit(0 if result["ok"] else 1)
