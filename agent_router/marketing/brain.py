"""Update untouched sections while keeping local instructions and a recovery copy."""
import re
from pathlib import Path

from storage import FileLock, atomic_write


def sections(text):
    chunks = re.split(r"(?m)(?=^## )", text)
    return {chunk.split("\n", 1)[0]: chunk for chunk in chunks if chunk}


def sync_brain(path, template=None):
    template = template or Path(__file__).with_name("brain_template.md")
    with FileLock(path.with_suffix(".lock")):
        baseline = path.with_suffix(".template")
        new = template.read_text()
        if not path.exists():
            atomic_write(path, new)
        current = path.read_text()
        old = baseline.read_text() if baseline.exists() else ""
        if old == new:
            return current
        if not current.strip() or current == old:
            merged = new
        else:
            prior, updated = sections(old), sections(new)
            local = re.split(r"(?m)(?=^## )", current)
            seen = set()
            for i, block in enumerate(local):
                key = block.split("\n", 1)[0]
                seen.add(key)
                if block == prior.get(key) and key in updated:
                    local[i] = updated[key]
            merged = "".join(local)
            for key, block in updated.items():
                if key.startswith("## ") and key not in seen and key not in prior:
                    merged = merged.rstrip() + "\n\n" + block
        if current != merged:
            atomic_write(path.with_suffix(".md.bak"), current)
            atomic_write(path, merged)
        atomic_write(baseline, new)
        return merged
