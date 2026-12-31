"""Keep automatic commits separate from the user's index and unpublished work."""
import hashlib
import os
import re
import subprocess
import tempfile
from pathlib import Path


class UnsafeChange(RuntimeError):
    pass


def git(repo, *args, index=None, timeout=30):
    env = dict(os.environ, GIT_LITERAL_PATHSPECS="1", GIT_TERMINAL_PROMPT="0")
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"):
        env.pop(key, None)
    if index:
        env["GIT_INDEX_FILE"] = str(index)
    p = subprocess.run(["git", *args], cwd=repo, env=env, capture_output=True, timeout=timeout)
    if p.returncode:
        raise UnsafeChange(f"git {args[0]} failed (exit {p.returncode})")
    return os.fsdecode(p.stdout).rstrip("\n")


def status(repo):
    records = git(repo, "status", "--porcelain=v1", "-z", "--no-renames", "-uall")
    result = set()
    for item in records.split("\0"):
        if not item:
            continue
        path = Path(repo) / item[3:]
        if path.is_symlink():
            digest = os.readlink(path)
        elif path.is_file():
            with path.open("rb") as f:
                digest = hashlib.file_digest(f, "sha256").hexdigest() + str(path.stat().st_mode)
        else:
            digest = "-"
        result.add(item + "\t" + digest)
    return result


def paths(records):
    return {row[3:].rsplit("\t", 1)[0] for row in records}


def identity(repo):
    branch = git(repo, "branch", "--show-current")
    head = git(repo, "rev-parse", "--verify", "HEAD")
    urls = git(repo, "remote", "get-url", "--push", "--all", "origin").splitlines()
    if not branch or len(urls) != 1 or git(repo, "remote", "get-url", "origin") != urls[0]:
        raise UnsafeChange("Need a named branch and a single origin push destination")
    return branch, head, urls[0]


def sensitive(path):
    return any(re.fullmatch(
        r"\.env(?:\..*)?|\.dev\.vars.*|\.npmrc|\.netrc|.*\.(?:pem|p12|pfx|key)|"
        r"(?:credentials?|secrets?|tokens?)(?:\..*)?|id_(?:rsa|ed25519|ecdsa)|\.ssh|\.aws",
        part, re.I) for part in Path(path).parts if part != "credentials.example.json")


def require_stable(repo, base, expected):
    if identity(repo) != base or status(repo) != expected:
        raise UnsafeChange("Branch, remote or files changed during verification")
    git_dir = Path(git(repo, "rev-parse", "--absolute-git-dir"))
    if any((git_dir / name).exists() for name in
           ("MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge", "sequencer")):
        raise UnsafeChange("Finish the active Git operation first")


def commit_and_push(repo, base, before, checked, files, message, stopped):
    """Build the exact tree separately. Commit only named paths and verify before pushing."""
    if not base:
        raise UnsafeChange("Need a named branch, existing commit and one origin remote")
    branch, head, remote = base
    ref = "refs/heads/" + branch
    if any(Path(f).is_absolute() or ".." in Path(f).parts for f in files):
        raise UnsafeChange("Invalid repository path")
    if not files or paths(before) & set(files) or paths(before ^ checked) != set(files):
        raise UnsafeChange("Changes overlap previous edits or include unexpected files")
    if any(sensitive(f) or (Path(repo) / f).is_symlink() or (Path(repo) / f).is_dir() for f in files):
        raise UnsafeChange("Sensitive path, symlink or nested repository needs manual review")
    if any(row[0] not in " ?" and row[3:].rsplit("\t", 1)[0] in files for row in checked):
        raise UnsafeChange("An agent path has staged changes")
    require_stable(repo, base, checked)
    remote_head = git(repo, "ls-remote", "--refs", "origin", ref)
    if remote_head != head + "\t" + ref:
        raise UnsafeChange("Origin branch is missing or differs from the starting commit")
    new = [row[3:].rsplit("\t", 1)[0] for row in checked if row.startswith("?? ")
           and row[3:].rsplit("\t", 1)[0] in files]
    with tempfile.TemporaryDirectory() as tmp:
        index = Path(tmp) / "index"
        git(repo, "read-tree", head, index=index)
        git(repo, "add", "-A", "--", *files, index=index)
        tree = git(repo, "write-tree", index=index)
        actual = git(repo, "diff", "--cached", "--name-only", "-z", "--no-renames", head, index=index)
        if set(actual.rstrip("\0").split("\0")) != set(files):
            raise UnsafeChange("Git would commit a different set of files")
    require_stable(repo, base, checked)
    if stopped():
        raise UnsafeChange("Stopped before committing")
    # --only leaves unrelated staged entries untouched. Mark new paths as intent-to-add
    # so Git recognizes them, without staging their contents if a commit hook rejects.
    if new:
        git(repo, "add", "--intent-to-add", "--", *new)
    git(repo, "commit", "--only", "-m", message, "--", *files, timeout=120)
    commit = git(repo, "rev-parse", "HEAD")
    try:
        if git(repo, "show", "-s", "--format=%P %T", commit) != head + " " + tree:
            raise UnsafeChange("Committed tree or parent differs from the verified version")
        require_stable(repo, (branch, commit, remote), before)
        if stopped():
            raise UnsafeChange("Stopped before pushing")
        git(repo, "push", "--no-follow-tags", "origin", commit + ":" + ref, timeout=120)
        if git(repo, "ls-remote", "--refs", "origin", ref) != commit + "\t" + ref:
            raise UnsafeChange("Remote did not confirm the expected commit")
    except (UnsafeChange, OSError, subprocess.TimeoutExpired) as exc:
        raise UnsafeChange(f"Local commit {commit[:10]} created, push unconfirmed. {exc}") from exc
    return commit
