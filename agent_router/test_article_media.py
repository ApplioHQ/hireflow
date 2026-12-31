"""Exercise real local renderers with a scripted Hermes and no external publication."""
import json
import shutil
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import browser
from marketing import media
from marketing.scheduler import MarketingScheduler
from test_engine import EngineCase

COVER = {"title": "Building without a framework", "subject": "computer",
         "excerpt": "Vanilla JavaScript, a Worker and KV caching."}
BRIEF = {"title": COVER["title"], "subject": "computer", "parts": [
    {"label": "Frontend", "detail": "Vanilla JavaScript"},
    {"label": "Worker", "detail": "API calls"},
    {"label": "Storage", "detail": "KV caching"}]}
BODY = "# Building without a framework\nVanilla JavaScript, a Worker and KV caching.\n#javascript #webdev"
RENDER = browser.CHROME and (browser.TOOLS / "node_modules/playwright-core").exists()


class ArticleTest(EngineCase):
    def setUp(self):
        super().setUp()
        self.scheduler = MarketingScheduler(self.engine, {"schedule": {}})
        self.history = self.scheduler.history
        self.history.add("devto", "dev", "Example", content=BODY)
        self.history.add("indiehackers", "ih", "Example", content=BODY)
        self.workspace = self.scheduler._workspace()
        self.asset = {"id": "a" * 32, "format": "png", "alt": "The three layers"}
        self.file = media.asset_path(self.workspace, self.asset)
        self.file.parent.mkdir(exist_ok=True)
        self.file.write_bytes(b"test")

    def attach(self, cid="dev"):
        with patch("marketing.media.render", return_value=self.asset):
            self.scheduler.change_media(cid, None, "png", "paper", "")

    def test_hermes_plan_and_validation(self):
        self.plan({"hermes": ["say " + json.dumps(COVER)]})
        self.assertEqual(media.plan(self.engine, BODY, "Explain storage"), COVER)
        prompt = self.runs("hermes")[0]["prompt"]
        self.assertIn("Explain storage", prompt)
        self.assertIn("Applio's official stylized A", prompt)
        self.assertIn("Vanilla JavaScript", prompt)
        for raw in ("No reply", '{"parts":[]}', '{"title":"A","parts":[{},{},{}]}'):
            with self.assertRaises(ValueError):
                media.parse_plan(raw)
        self.assertEqual(media.parse_plan("```json\n" + json.dumps(BRIEF) + "\n```\n[500 tokens]", motion=True), BRIEF)
        with self.assertRaises(ValueError):
            media.asset_path(self.workspace, {"id":"../secrets", "format":"png"})

    def test_cover_uses_only_real_prose(self):
        sentence = "I spent one afternoon fixing that bug."
        article = "I tried it. " + sentence + " Then I deleted the test.\n```text\nA fake sentence.\n```"
        for excerpt in (sentence, "I spent one afternoon.", "A fake sentence.", "Totally invented.", None):
            plan = media.parse_plan(json.dumps(dict(COVER, excerpt=excerpt)), article)
            self.assertEqual(plan["excerpt"], sentence if excerpt == sentence else "")
        with self.assertRaises(ValueError):
            media.parse_plan(json.dumps(dict(COVER, subject="custom-script")))
        with self.assertRaises(ValueError):
            media.parse_plan(json.dumps(COVER), motion=True)

    def test_channel_and_state_limits(self):
        for ch in ["facebook","linkedin","substack"]:
            self.history.add(ch, ch, "Short", content=BODY)
        self.history.add("devto", "posted", "Already live", status="posted", content=BODY)
        self.history.add("indiehackers", "rejected", "Rejected", status="rejected", content=BODY)
        with patch("marketing.media.render") as renderer:
            for cid in ["facebook","linkedin","substack","posted","rejected"]:
                with self.assertRaises(ValueError):
                    self.scheduler.change_media(cid, None, "png", "paper", "")
            renderer.assert_not_called()
        for fmt in ["svg", "../png", "html"]:
            with self.assertRaises(ValueError):
                self.scheduler.change_media("dev", None, fmt, "ink", "")

    def test_approval_must_match_reviewed_asset_and_cannot_drop_media(self):
        self.attach()
        self.scheduler.has_credentials = lambda ch: True
        with patch("marketing.scheduler.publish") as send, patch("marketing.media.upload") as upload:
            for key in (None, "stale", self.asset["id"]):
                with self.assertRaises(ValueError):
                    self.scheduler.approve("dev", media_id=key)
            approved = self.scheduler.approve("dev", media_id=self.asset["id"], publish_if_connected=False)
            self.assertEqual(approved["status"], "approved")
            self.assertEqual(approved["media"], self.asset)
            self.assertTrue(self.file.exists())
            send.assert_not_called()
            upload.assert_not_called()
        with self.assertRaises(ValueError):
            self.scheduler.attachment("ih", self.asset["id"])
        removed = self.scheduler.change_media("dev", self.asset["id"], "remove", "ink", "")
        self.assertEqual(removed["status"], "drafted")
        self.assertEqual(removed["content"], BODY)
        self.assertFalse(self.file.exists())

    def test_concurrent_change_does_not_replace_article(self):
        def finish(*args):
            self.history.transition("ih", {"drafted"}, "approved", content="Edited elsewhere")
            return self.asset
        with patch("marketing.media.render", side_effect=finish), self.assertRaises(ValueError):
            self.scheduler.change_media("ih", None, "png", "ink", "")
        self.assertEqual(self.history.get_entry("ih")["content"], "Edited elsewhere")
        self.assertFalse(self.file.exists())

    def test_approved_dev_media_and_retry(self):
        self.attach()
        self.scheduler.has_credentials = lambda ch: True
        options = {"media_id":self.asset["id"], "upload_media":True}
        url = "https://res.cloudinary.com/demo/image/upload/test.png"
        with patch("marketing.media.hosting", return_value={"cloud_name":"demo","api_key":"example","api_secret":"fake"}), \
             patch("marketing.media.urlopen") as host, \
             patch("marketing.posters.devto.post", return_value={"ok":True,"id":123}) as post:
            host.side_effect = OSError()
            with self.assertRaises(ValueError):
                self.scheduler.approve("dev", **options)
            self.assertEqual(self.history.get_entry("dev")["status"], "approved")
            post.assert_not_called()
            host.side_effect = None
            host.return_value.__enter__.return_value.read.return_value = json.dumps({"secure_url":url})
            approved = self.scheduler.approve("dev", **options)
            self.assertEqual(approved["status"], "posted")
            self.assertEqual(approved["content"], BODY)
            self.assertNotIn(b"fake", host.call_args.args[0].data)
            post.assert_called_once_with("Building without a framework",
                f"![The three layers]({url})\n\nVanilla JavaScript, a Worker and KV caching.", tags="javascript,webdev")
            self.assertIn("[Watch", media.embed({"format":"mp4"}, "https://example.com/file.mp4"))

    def assert_logo(self, path, dark, frames):
        # Compare the actual encoded frames with the homepage silhouette. Allow
        # antialiasing, palette quantization and video compression at the edges.
        def pixels(source, filters):
            return subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(source),
                "-vf", filters, "-pix_fmt", "gray", "-f", "rawvideo", "-"])

        mark = Path(media.__file__).with_name("applio-mark.png")
        alpha = pixels(mark, "alphaextract,scale=64:64:flags=area")
        expected = {i for i, value in enumerate(alpha) if value >= 128}
        self.assertGreater(len(expected), 300)
        data = pixels(path, "scale=1200:630,format=gray,crop=64:64:53:36")
        self.assertEqual(len(data), frames * len(alpha))
        for start in range(0, len(data), len(alpha)):
            crop = data[start:start + len(alpha)]
            actual = {i for i, value in enumerate(crop) if (value >= 128) == dark}
            self.assertGreater(len(expected & actual) / len(expected | actual), .85, start // len(alpha))

    @unittest.skipUnless(RENDER and shutil.which("ffmpeg"), "Install browser tools and FFmpeg")
    def test_logo_on_paper_and_midnight_covers(self):
        self.plan({"hermes": ["say " + json.dumps(COVER)] * 2})
        for theme in ("paper", "ink"):
            result = media.render(self.workspace, self.engine, BODY, "png", theme, "")
            self.assert_logo(media.asset_path(self.workspace, result), theme == "ink", 1)

    @unittest.skipUnless(RENDER and shutil.which("ffmpeg") and shutil.which("ffprobe"), "Install browser tools and FFmpeg")
    def test_motion_files(self):
        self.plan({"hermes": ["say "+json.dumps(BRIEF)]*2})
        previous = None
        for fmt, codec in (("gif","gif"),("mp4","h264")):
            subject = "typewriter" if fmt == "gif" else "files"
            theme = "ink" if fmt == "gif" else "paper"
            result = self.scheduler.change_media("ih", previous, fmt, theme, "", subject)
            self.assertEqual(result["media"]["subject"], subject)
            self.assertIn(media.SUBJECTS[subject], result["media"]["alt"])
            path = self.scheduler.attachment("ih", result["media"]["id"])
            probe = subprocess.check_output(["ffprobe","-v","error","-show_streams","-of","json",str(path)])
            stream = json.loads(probe)["streams"][0]
            self.assertEqual(stream["codec_name"], codec)
            self.assertAlmostEqual(float(stream["duration"]), 8)
            self.assertGreater(int(stream["nb_frames"]), 90)
            self.assert_logo(path, theme == "ink", int(stream["nb_frames"]))
            if previous:
                self.assertFalse(old.exists())
            old, previous = path, result["media"]["id"]
