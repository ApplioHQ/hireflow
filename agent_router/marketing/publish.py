"""Publish approved marketing content to the target platform."""
import logging
import re

log = logging.getLogger(__name__)

AI_SLOP = re.compile(
    r"in today's fast-paced|game-changer|unlock your potential|here's the thing|"
    r"let that sink in|without further ado|it's no secret that|at the end of the day|"
    r"the reality is|needless to say", re.I)
EM_DASH = re.compile(r"[–—]")


def validate_content(content, channel=None):
    """Check content for common issues. Returns list of warning strings."""
    warnings = []
    if EM_DASH.search(content):
        content = EM_DASH.sub(",", content)
        warnings.append("Replaced em/en dashes with commas")
    if AI_SLOP.search(content):
        warnings.append("Contains AI slop phrases")
    words = len(content.split())
    targets = {"linkedin": (150, 300), "substack": (500, 1000),
               "indiehackers": (200, 500), "devto": (400, 800), "facebook": (50, 150)}
    if channel and channel in targets:
        lo, hi = targets[channel]
        if words < lo * 0.5:
            warnings.append(f"Very short ({words} words, target {lo}-{hi})")
        elif words > hi * 1.5:
            warnings.append(f"Very long ({words} words, target {lo}-{hi})")
    return content, warnings


def extract_title(content):
    """Pull a title from the first line if it looks like a headline."""
    lines = content.strip().split("\n")
    first = lines[0].strip().lstrip("# ").strip()
    if len(first) < 120 and len(lines) > 1:
        return first, "\n".join(lines[1:]).strip()
    return "", content


def clean_metadata(content):
    """Remove agent metadata that should never appear in published posts."""
    content = re.sub(r"\[[\d,]+\s*tokens?\]", "", content, flags=re.I)
    content = re.sub(r"^---(?:POST|END)---\s*$", "", content, flags=re.M)
    return content.rstrip()


def extract_hashtags(content):
    """Strip trailing hashtag line and return (clean_content, tags_string)."""
    lines = content.rstrip().split("\n")
    last = lines[-1].strip()
    if last and all(w.startswith("#") for w in last.split()):
        tags = ",".join(w.lstrip("#") for w in last.split())
        return "\n".join(lines[:-1]).rstrip(), tags
    # Also handle "Tags: #foo #bar" or "Tags: #foo #bar [12345 tokens]"
    if re.match(r"^Tags:\s*#", last):
        tag_part = re.sub(r"\[.*?\]", "", last)
        tags_raw = re.findall(r"#(\w+)", tag_part)
        tags = ",".join(tags_raw) if tags_raw else ""
        return "\n".join(lines[:-1]).rstrip(), tags
    return content, ""


def publish(channel, content):
    """Post content to the given channel. Returns {"ok": bool, ...}."""
    if not content or not content.strip():
        return {"ok": False, "error": "No content to post"}

    content = clean_metadata(content)
    content, warnings = validate_content(content, channel)
    if warnings:
        log.info("Content warnings for %s: %s", channel, "; ".join(warnings))

    try:
        if channel == "linkedin":
            from .posters.linkedin import post
            return post(content)

        elif channel == "devto":
            title, body = extract_title(content)
            if not title:
                title = body[:80].split("\n")[0]
            body, tags = extract_hashtags(body)
            from .posters.devto import post
            return post(title, body, tags=tags)

        elif channel == "facebook":
            from .posters.facebook import post
            return post(content, link="https://appliohq.com")

        elif channel == "substack":
            title, body = extract_title(content)
            if not title:
                title = body[:80].split("\n")[0]
            from .posters.substack import post
            return post(title, body)

        elif channel == "indiehackers":
            return {"ok": False, "error": "Indie Hackers has no posting API. Copy the content and post manually."}

        else:
            return {"ok": False, "error": f"Unknown channel: {channel}"}

    except Exception as e:
        log.exception("Failed to publish to %s", channel)
        return {"ok": False, "error": str(e)}
