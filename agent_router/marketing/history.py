"""Durable marketing state. A publication must be claimed before making a request."""
import json
from datetime import datetime, timezone
from pathlib import Path

from storage import atomic_write, FileLock


class PostHistory:
    def __init__(self, path):
        self.path = Path(path)
        self.lock = FileLock(self.path.with_suffix(".lock"))

    def _load(self):
        try:
            return json.loads(self.path.read_text())
        except FileNotFoundError:
            return []

    def _save(self, entries):
        atomic_write(self.path, json.dumps(entries, indent=1))

    def add(self, channel, chat_id, summary, status="drafted", hook_type="", **fields):
        with self.lock:
            entries = self._load()
            entries.append({"channel": channel, "chat_id": chat_id, "summary": summary,
                            "status": status, "time": datetime.now(timezone.utc).isoformat(),
                            "hook_type": hook_type, "url": "", **fields})
            self._save(entries)

    def recent(self, channel=None, limit=5):
        entries = self.all_entries()
        if channel:
            entries = [e for e in entries if e["channel"] == channel]
        return entries[-limit:]

    def recent_hooks(self, channel, limit=3):
        return [e["hook_type"] for e in self.recent(channel, limit) if e.get("hook_type")]

    def transition(self, chat_id, allowed, status, *, expected=None, **fields):
        with self.lock:
            entries = self._load()
            for e in entries:
                if e["chat_id"] == chat_id:
                    if e["status"] not in allowed:
                        raise ValueError(f"Cannot change a post marked {e['status']}")
                    if expected is not None and expected != e:
                        raise ValueError("This post changed in another window. Reopen it to review the latest version.")
                    e.update(status=status, **fields)
                    self._save(entries)
                    return e
            raise ValueError("Post not found")

    def get_entry(self, chat_id):
        return next((e for e in self.all_entries() if e["chat_id"] == chat_id), None)

    def all_entries(self):
        with self.lock:
            return self._load()
