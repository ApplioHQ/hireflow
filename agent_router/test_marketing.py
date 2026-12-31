import sys
import threading
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from marketing.brain import sync_brain
from marketing.scheduler import MarketingScheduler, MARKETING_PROJECT_ID
from marketing.publish import extract_post, publish
from test_engine import EngineCase


class Marketing(EngineCase):
    def setUp(self):
        super().setUp()
        cfg = {"schedule": {"linkedin": {"times": ["09:15"], "auto_post": False}}}
        self.sched = MarketingScheduler(self.engine, cfg)
        self.engine.marketing_scheduler = self.sched
        self.sched.has_credentials = Mock(return_value=True)
        stub = patch("marketing.scheduler.publish", return_value={"ok": True, "id": "42", "url": "https://example.org/42"})
        self.post = stub.start()
        self.addCleanup(stub.stop)

    def draft(self, auto=False, text="---POST---\nNeed a resume?\nTry this outline.\n---END---"):
        self.plan({"hermes": ["say " + text]})
        cid = self.sched._execute("linkedin", auto)
        self.wait()
        return cid

    def test_draft_and_edited_approval(self):
        cid = self.draft()
        self.post.assert_not_called()
        entry = self.sched.history.get_entry(cid)
        self.assertEqual(entry["status"], "drafted")
        self.assertEqual(entry["hook_type"], "question")
        self.assertIn("outline", entry["summary"])
        result = self.sched.approve(cid, "New text")
        self.assertTrue(result["posted"])
        self.sched.approve(cid)
        self.post.assert_called_once_with("linkedin", "New text")
        self.assertEqual(self.sched.history.get_entry(cid)["content"], "New text")
        with self.assertRaises(ValueError):
            self.sched.history.transition(cid, {"drafted"}, "rejected")

    def test_auto_post_confirmation_and_duplicates(self):
        first = self.draft(True)
        second = self.draft(True)
        self.assertEqual(self.sched.history.get_entry(first)["status"], "posted")
        self.assertEqual(self.sched.history.get_entry(second)["status"], "drafted")
        self.post.assert_called_once()
        self.assertIn("Try this outline.", self.runs("hermes")[-1]["prompt"])

    def test_invalid_and_missing_confirmations(self):
        self.post.return_value = {"ok": True}
        cid = self.draft(True)
        self.assertEqual(self.sched.history.get_entry(cid)["status"], "unconfirmed")
        with self.assertRaises(ValueError):
            self.sched.approve(cid)
        self.post.assert_called_once()
        missing = self.draft(True, "---POST---\nNo ending")
        self.assertEqual(self.sched.history.get_entry(missing)["status"], "failed")
        self.post.assert_called_once()

    def test_no_credentials(self):
        self.sched.has_credentials.return_value = False
        cid = self.draft(True)
        self.assertEqual(self.sched.history.get_entry(cid)["status"], "drafted")
        self.assertEqual(self.sched.approve(cid)["status"], "approved")
        self.post.assert_not_called()

    def test_concurrent_approval(self):
        cid = self.draft()
        start, finish = threading.Event(), threading.Event()
        def hold(*args):
            start.set()
            finish.wait(3)
            return {"ok": True, "id": "1"}
        self.post.side_effect = hold
        thread = threading.Thread(target=self.sched.approve, args=(cid,))
        thread.start()
        self.assertTrue(start.wait(2))
        try:
            with self.assertRaises(ValueError):
                self.sched.approve(cid)
        finally:
            finish.set()
            thread.join()
        self.post.assert_called_once()

    def test_metadata_and_platform_adapter(self):
        self.assertFalse(extract_post({"messages":[{"role":"user","text":"---POST---fake---END---"}]}))
        with patch("marketing.posters.devto.post", return_value={"ok":True, "id":123}) as post:
            self.assertTrue(publish("devto", "## Headline\nBody text\n#tech #jobs\n[44 tokens]")["ok"])
            post.assert_called_once_with("Headline", "Body text", tags="tech,jobs")

    def test_legacy_history_resolves_finished_and_missing_drafts(self):
        history = self.sched.history
        history.add("linkedin", "older", "Old approval", status="approved", content="An old approval.")
        for i in range(22):
            history.add("linkedin", f"demo-{i}", "Example", content="Test content")
        cid = self.store.create_chat(MARKETING_PROJECT_ID, "Old draft")
        self.store.add(MARKETING_PROJECT_ID, cid, {"role": "agent", "step": "answer",
                       "text": "A complete answer.\nhttps://example.org\n[218 tokens]"})
        history.add("linkedin", cid, "Placeholder")
        history.add("linkedin", "missing", "Missing draft")
        rows = self.sched.status(dashboard=True)["recent_posts"]
        self.assertEqual(len(rows), 25)
        self.assertEqual(len(self.sched.status()["recent_posts"]), 20)
        self.assertEqual(rows[0]["status"], "approved")
        self.assertNotIn("content", rows[0])
        self.assertEqual(rows[-2]["summary"], "A complete answer. https://example.org")
        self.assertEqual(rows[-1]["status"], "failed")
        with self.assertRaises(ValueError):
            self.sched.approve("missing", "replacement")
        self.assertNotIn("content", history.get_entry(cid))
        approved = self.sched.approve(cid, publish_if_connected=False)
        self.assertEqual(approved["status"], "approved")
        self.assertIn("approved_at", approved)
        self.assertEqual(approved["content"], "A complete answer.\nhttps://example.org")
        self.post.assert_not_called()

    def test_successful_plain_answer_needs_review(self):
        cid = self.draft(True, "A draft without delimiters.\nHere is the example.")
        entry = self.sched.history.get_entry(cid)
        self.assertEqual(entry["status"], "drafted")
        self.assertIn("example", entry["content"])
        self.post.assert_not_called()

    def test_failed_or_live_output_cannot_be_approved(self):
        for text in ("[0 tokens]", "Error: agent exited with code 1", "---POST---unfinished",
                     "---POST---(your content here)---END---"):
            self.assertFalse(extract_post({"messages": [{"role": "agent", "text": text}]}))
        old = {"role": "agent", "text": "An earlier completed answer"}
        for last in ({"role": "agent", "live": True, "text": "partial"}, {"role": "user", "text": "new prompt"},
                     {"role": "result", "ok": False}):
            self.assertFalse(extract_post({"messages": [old, last]}))
        cid = self.store.create_chat(MARKETING_PROJECT_ID, "Empty answer")
        self.store.add(MARKETING_PROJECT_ID, cid, {"role": "agent", "step": "answer", "text": ""})
        self.sched.history.add("linkedin", cid, "Placeholder")
        self.assertEqual(self.sched.resolve_post(self.sched.history.get_entry(cid))["status"], "failed")
        self.post.assert_not_called()

    def test_finished_chat_with_stale_drafting_state(self):
        cid = self.store.create_chat(MARKETING_PROJECT_ID, "Finished")
        self.store.add(MARKETING_PROJECT_ID, cid, {"role": "agent", "step": "answer",
                       "text": "---POST---Final answer---END---"})
        self.sched.history.add("linkedin", cid, "Placeholder", status="drafting")
        entry = self.sched.history.get_entry(cid)
        with patch.object(self.engine, "busy", return_value=True):
            self.assertEqual(self.sched.resolve_post(entry)["status"], "drafting")
            with self.assertRaises(ValueError):
                self.sched.approve(cid)
        self.assertEqual(self.sched.resolve_post(entry)["status"], "drafted")
        self.assertEqual(self.sched.resolve_post(entry)["content"], "Final answer")
        self.post.assert_not_called()

    def test_regeneration_stays_a_draft(self):
        self.sched.config["schedule"]["linkedin"]["auto_post"] = True
        self.plan({"hermes": ["say ---POST---Fresh answer---END---"]})
        cid = self.sched.trigger_now("linkedin", "interviews", draft_only=True)
        self.wait()
        entry = self.sched.history.get_entry(cid)
        self.assertEqual(entry["status"], "drafted")
        self.assertEqual(entry["topic"], "interviews")
        self.post.assert_not_called()

    def test_partial_legacy_answer_is_read_only(self):
        cid = self.store.create_chat(MARKETING_PROJECT_ID, "Partial")
        self.store.add(MARKETING_PROJECT_ID, cid, {"role": "agent", "step": "answer",
                       "text": "---POST---An incomplete thought"})
        self.sched.history.add("linkedin", cid, "Placeholder")
        post = self.sched.resolve_post(self.sched.history.get_entry(cid))
        self.assertEqual(post["status"], "failed")
        self.assertEqual(post["preview"], "An incomplete thought")
        self.assertNotIn("preview", self.sched.status(dashboard=True)["recent_posts"][0])
        with self.assertRaises(ValueError):
            self.sched.approve(cid)
        self.post.assert_not_called()

    def test_channels_at_same_time_run_together(self):
        from datetime import datetime
        now = datetime.now(self.sched.tz)
        slot = now.strftime("%H:%M")
        self.sched.config["schedule"] = {name: {"times": [slot]} for name in ("facebook", "devto")}
        calls = []
        def execute(channel, auto):
            calls.append(channel)
            if len(calls) == 2:
                self.sched.stop()
        with patch.object(self.sched, "_execute", execute), patch.object(
                self.sched, "_next_task", side_effect=[{"time": now, "hour": now.hour, "minute": now.minute}]):
            self.sched.run()
        self.assertEqual(calls, ["facebook", "devto"])

    def test_template_migration(self):
        path = self.control / "local.md"
        template = self.control / "template.md"
        template.write_text("# Guide\n## Style\nDefault\n## Data\nOld\n")
        path.write_text("# Guide\n## Style\nMy custom style\n")
        self.assertIn("My custom style", sync_brain(path, template))
        template.write_text("# Guide\n## Style\nUpdated\n## Data\nNew\n## Other\nHello\n")
        updated = sync_brain(path, template)
        self.assertIn("My custom style", updated)
        self.assertIn("New", updated)
        self.assertIn("Hello", updated)
        self.assertEqual(updated, sync_brain(path, template))
        self.assertIn("Old", path.with_suffix(".md.bak").read_text())
        self.assertIn("ATS checker details", self.store.memory(MARKETING_PROJECT_ID))
