"""Post history tracking for marketing mode."""
import json
import threading
from pathlib import Path


class PostHistory:
    def __init__(self, path):
        self.path = Path(path)
        self.lock = threading.Lock()

    def _load(self):
        try:
            return json.loads(self.path.read_text())
        except (OSError, ValueError):
            return []

    def _save(self, entries):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(entries, indent=1))

    def add(self, channel, chat_id, summary, status="drafted", hook_type=""):
        from datetime import datetime, timezone
        with self.lock:
            entries = self._load()
            entries.append({"channel": channel, "chat_id": chat_id, "summary": summary,
                            "status": status, "time": datetime.now(timezone.utc).isoformat(),
                            "hook_type": hook_type, "url": ""})
            self._save(entries)

    def recent(self, channel=None, limit=5):
        with self.lock:
            entries = self._load()
        if channel:
            entries = [e for e in entries if e["channel"] == channel]
        return entries[-limit:]

    def recent_hooks(self, channel, limit=3):
        entries = self.recent(channel, limit=limit)
        return [e.get("hook_type", "") for e in entries if e.get("hook_type")]

    def update_status(self, chat_id, status, url=""):
        with self.lock:
            entries = self._load()
            for e in entries:
                if e.get("chat_id") == chat_id:
                    e["status"] = status
                    if url:
                        e["url"] = url
            self._save(entries)

    def update_hook(self, chat_id, hook_type):
        with self.lock:
            entries = self._load()
            for e in entries:
                if e.get("chat_id") == chat_id:
                    e["hook_type"] = hook_type
            self._save(entries)

    def get_entry(self, chat_id):
        with self.lock:
            for e in self._load():
                if e.get("chat_id") == chat_id:
                    return dict(e)
        return None

    def all_entries(self):
        with self.lock:
            return self._load()
