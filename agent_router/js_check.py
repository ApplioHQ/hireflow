"""Parse JavaScript without running project code or requiring npm packages."""
import os
import subprocess
import sys
from pathlib import Path


def check():
    if Path(".git").exists():
        files = subprocess.check_output(["git", "ls-files", "-co", "--exclude-standard", "-z",
                                         "--", "*.js", "*.mjs", "*.cjs"])
        paths = [Path(os.fsdecode(f)) for f in files.split(b"\0") if f]
    else:
        paths = [p for p in Path(".").rglob("*") if p.suffix in {".js", ".mjs", ".cjs"}
                 and "node_modules" not in p.parts]
    failed = False
    for path in paths:
        if path.is_symlink() or not path.is_file():
            continue
        result = subprocess.run(["node", "--check", str(path.resolve())], capture_output=True)
        if result.returncode and path.suffix == ".js":
            retry = subprocess.run(["node", "--input-type=module", "--check"],
                                   input=path.read_bytes(), capture_output=True)
            if not retry.returncode:
                continue
        if result.returncode:
            sys.stderr.buffer.write(result.stderr)
            failed = True
    return int(failed)


if __name__ == "__main__":
    sys.exit(check())
