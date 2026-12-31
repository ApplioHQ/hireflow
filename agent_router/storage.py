"""Atomic replacements and process-shared, reentrant locks on local state."""
import fcntl
import os
import tempfile
import threading
from pathlib import Path


def atomic_write(path, text):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False, encoding="utf-8") as f:
        tmp = Path(f.name)
        try:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


class FileLock:
    def __init__(self, path, blocking=True):
        self.path = path
        self.blocking = blocking
        self.mutex = threading.RLock()
        self.depth = 0

    def __enter__(self):
        self.mutex.acquire()
        try:
            if not self.depth:
                self.path.parent.mkdir(parents=True, exist_ok=True)
                self.file = self.path.open("a")
                try:
                    fcntl.flock(self.file, fcntl.LOCK_EX | (0 if self.blocking else fcntl.LOCK_NB))
                except BaseException:
                    self.file.close()
                    raise
            self.depth += 1
            return self
        except BaseException:
            self.mutex.release()
            raise

    def __exit__(self, *exc):
        self.depth -= 1
        if not self.depth:
            self.file.close()
        self.mutex.release()
