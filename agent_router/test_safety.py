"""Run the complete release path with fake agents and a local bare Git remote."""
import json
import os
import subprocess
import sys
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import engine
import router
import safe_git
from test_engine import EngineCase


class GitSafety(EngineCase):
    def setUp(self):
        super().setUp()
        self.engine.namer = None
        self.engine.report_enabled = False
        self.cfg["auto_commit"] = True
        self.remote = self.control / "remote.git"
        self.git("init", "--bare", str(self.remote))
        self.git("config", "user.name", "Test Agent")
        self.git("config", "user.email", "test@example.org")
        self.git("remote", "add", "origin", str(self.remote))
        self.branch = self.git("branch", "--show-current")
        self.git("push", "-q", "origin", self.branch)
        self.original = self.git("rev-parse", "HEAD")
        self.marker = self.control / "deployed"

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.applio, text=True).strip()

    def do_job(self, review=None, deploy=False, action="write a.js var a = 2;"):
        if deploy:
            self.store.update_project("applio", deploy=f"touch {self.marker}")
        self.plan({"hermes": ["delegate claude" + (" review" if review else "")],
                   "claude": [action], "chatgpt": [review] if review else []})
        _, messages = self.chat("applio", "Make the change")
        return next(m for m in messages if m["role"] == "result")

    def test_unrelated_work_preserved(self):
        f = self.applio / "index.js"
        f.write_text("var x=12;")
        self.git("add", "index.js")
        f.write_text("var x=13;")
        (self.applio / "notes.txt").write_text("mine")
        staged = self.git("diff", "--cached")
        result = self.do_job()
        self.assertTrue(result["committed"], result)
        self.assertEqual(self.git("diff", "--cached"), staged)
        self.assertEqual(f.read_text(), "var x=13;")
        self.assertEqual(self.git("show", "--format=", "--name-only", "HEAD"), "a.js")
        self.assertEqual(self.git("rev-parse", "HEAD"), self.git("rev-parse", "origin/" + self.branch))

    def test_real_stream_file_claim(self):
        self.cfg["agents"]["claude"].update(format="stream-json")
        script = self.control / "stream.py"
        script.write_text('import sys,json,pathlib\nsys.stdin.read()\npathlib.Path("a.js").write_text("true;")\n'
                          'print(json.dumps({"type":"text","text":\'FILES: ["a.js"]\'}))\n'
                          'print(json.dumps({"type":"result","total_cost_usd":0.008,"usage":{"input_tokens":8}}))\n')
        self.cfg["agents"]["claude"]["command"] = [sys.executable, str(script)]
        self.assertTrue(self.do_job()["committed"])
        cid = self.store.chats("applio")[0]["id"]
        self.assertEqual(self.store.chat("applio", cid)["usage"]["claude"], {"tokens": 8, "usd": 0.008})

    def test_approved_push_then_deploy(self):
        result = self.do_job("approve", True)
        self.assertTrue(result["ok"], result)
        self.assertTrue(result["deployed"])
        self.assertTrue(self.marker.is_file())

    def test_failed_review_blocks_commit(self):
        result = self.do_job("say APPROVED\nI object.", True)
        self.assertFalse(result["ok"])
        self.assertEqual(self.git("rev-parse", "HEAD"), self.original)
        self.assertFalse(self.marker.exists())

    def test_reviewer_edits_do_not_count_as_approval(self):
        result = self.do_job("write r.js true;", True)
        self.assertFalse(result["ok"])
        self.assertFalse(self.marker.exists())

    def test_no_eligible_reviewer(self):
        self.engine.coders = ["claude"]
        self.assertIn("unavailable", self.do_job("approve")["reason"])

    def test_rejected_push_cannot_deploy(self):
        hook = self.remote / "hooks" / "pre-receive"
        hook.write_text("#!/bin/sh\nexit 1\n")
        hook.chmod(0o755)
        result = self.do_job(deploy=True)
        self.assertFalse(result["ok"])
        self.assertIn("push unconfirmed", result["reason"])
        self.assertFalse(self.marker.exists())
        self.assertNotEqual(self.git("rev-parse", "HEAD"), self.original)
        self.assertEqual(self.git("rev-parse", "origin/" + self.branch), self.original)

    def test_preexisting_edit_same_path(self):
        (self.applio / "a.js").write_text("var mine=1;")
        self.assertFalse(self.do_job()["ok"])
        self.assertEqual(self.git("rev-parse", "HEAD"), self.original)

    def test_unpushed_commit(self):
        self.git("commit", "--allow-empty", "-qm", "private")
        self.assertFalse(self.do_job()["ok"])
        self.assertEqual(self.git("rev-parse", "origin/" + self.branch), self.original)

    def test_detached_head(self):
        self.git("checkout", "-q", "--detach")
        self.assertFalse(self.do_job()["ok"])

    def test_changes_during_check(self):
        self.store.update_project("applio", check="echo hi > human.txt")
        self.assertFalse(self.do_job()["ok"])

    def test_no_check(self):
        self.store.update_project("applio", check="")
        self.assertFalse(self.do_job()["ok"])

    def test_private_files(self):
        self.assertFalse(self.do_job(action="write .env KEY=value")["ok"])

    def test_mismatch_claimed_but_not_changed(self):
        # Agent claims it changed phantom.js but only wrote a.js
        script = self.control / "claim_extra.py"
        script.write_text(
            'import sys, pathlib, json\n'
            'sys.stdin.read()\n'
            'pathlib.Path("a.js").write_text("var a = 1;\\n")\n'
            'print("Wrote a.js.")\n'
            'print("FILES: " + json.dumps(["a.js", "phantom.js"]))\n')
        self.cfg["agents"]["claude"]["command"] = [sys.executable, str(script)]
        result = self.do_job()
        self.assertFalse(result["ok"])
        self.assertIn("claimed but not changed", result["reason"])
        self.assertIn("phantom.js", result["reason"])

    def test_mismatch_changed_but_unreported(self):
        # Agent writes both a.js and sneaky.js but only claims a.js
        script = self.control / "hide_file.py"
        script.write_text(
            'import sys, pathlib, json\n'
            'sys.stdin.read()\n'
            'pathlib.Path("a.js").write_text("var a = 1;\\n")\n'
            'pathlib.Path("sneaky.js").write_text("var s = 1;\\n")\n'
            'print("Wrote files.")\n'
            'print("FILES: " + json.dumps(["a.js"]))\n')
        self.cfg["agents"]["claude"]["command"] = [sys.executable, str(script)]
        result = self.do_job()
        self.assertFalse(result["ok"])
        self.assertIn("changed but unreported", result["reason"])
        self.assertIn("sneaky.js", result["reason"])

    def test_literal_paths_and_deletion(self):
        base = safe_git.identity(self.applio)
        (self.applio / "index.js").unlink()
        name = "tab\t space [test] ü.js"
        (self.applio / name).write_text("true;")
        safe_git.commit_and_push(self.applio, base, set(), safe_git.status(self.applio),
                                 [name, "index.js"], "test", lambda: False)
        self.assertEqual(self.git("status", "--porcelain"), "")


class Reliability(EngineCase):
    def test_stale_cache_and_recovery(self):
        other = engine.Store(self.store.home)
        cid = self.store.create_chat("applio", "Original")
        other.update_chat("applio", cid, pinned=True)
        self.store.update_chat("applio", cid, title="New title")
        self.assertTrue(other.chat("applio", cid)["pinned"])
        self.store.claim("applio", cid, {"role": "user", "text": "test"})
        with self.assertRaises(engine.ChatError):
            other.claim("applio", cid, {"role": "user", "text": "duplicate"})
        self.store.add("applio", cid, {"role": "agent", "text": "", "live": True})
        self.store.append_text("applio", cid, "partial")
        with patch("engine.os.kill", side_effect=ProcessLookupError):
            recovered = engine.Store(self.store.home).chat("applio", cid)
        self.assertIn("Interrupted", recovered["messages"][-1]["reason"])
        self.assertFalse(recovered["messages"][-2]["live"])
        self.assertEqual(recovered["messages"][-2]["text"], "partial")

    def test_concurrent_updates(self):
        cid = self.store.create_chat("applio", "test")
        def add():
            store = engine.Store(self.store.home)
            for i in range(10):
                store.add("applio", cid, {"role": "note", "text": str(i)})
        writers = [threading.Thread(target=add) for _ in range(3)]
        for thread in writers:
            thread.start()
        for thread in writers:
            thread.join()
        self.assertEqual(len(self.store.chat("applio", cid)["messages"]), 30)

    def test_usage_and_bounded_output(self):
        usage = {}
        router.collect_usage('{"type":"turn.completed","usage":{"input_tokens":6,"output_tokens":4,"cached_input_tokens":5}}', usage)
        router.collect_usage('{"type":"result","tokens":{"total":20}}', usage)
        router.collect_usage('{"type":"result","usage":{"input_tokens":3,"cache_read_input_tokens":4},"total_cost_usd":0.002}', usage)
        self.assertEqual(usage, {"tokens":37, "usd":0.002})
        cfg = {"agents":{"fake":{"command":[sys.executable, "-c", "print('a'*400000+'end')"]}}}
        code, text, _ = router.run_agent(cfg, "fake", "test", cwd=self.applio)
        self.assertEqual(code, 0)
        self.assertEqual(len(text), router.MAX_OUTPUT)
        self.assertTrue(text.endswith("end\n"))

    def test_javascript_modules_and_real_error(self):
        (self.applio / "package.json").write_text('{"type":"commonjs"}')
        (self.applio / "worker.js").write_text("export default {fetch() {}}")
        check = engine.detect_check(self.applio)
        self.assertEqual(router.run_check(check, self.applio)[0], 0)
        (self.applio / "bad.js").write_text("let x = ;")
        self.assertNotEqual(router.run_check(check, self.applio)[0], 0)

    def test_portable_agent_paths(self):
        with patch.dict(os.environ, APPLIO_CHATGPT_BIN="/tmp/example"):
            cfg = router.load_config()
        for key in ("command", "resume_command"):
            self.assertEqual(cfg["agents"]["chatgpt"][key][0], "/tmp/example")
        self.assertIn("bypassPermissions", cfg["agents"]["claude"]["command"])
        self.assertTrue(cfg["auto_commit"])
