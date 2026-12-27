"""Tests for the web app's server. Run: python3 -m unittest agent_router/test_server.py"""
import http.client
import json
import sys
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent / "app"))
import server  # noqa: E402
from test_engine import EngineCase  # noqa: E402


class ServerTest(EngineCase):
    def setUp(self):
        super().setUp()
        (self.cfg["repo"]).mkdir(exist_ok=True)
        self.server = server.make_server(self.cfg, 0, self.store)
        self.port = self.server.server_address[1]
        self.engine = self.server.RequestHandlerClass.engine
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.wait()
        self.server.shutdown()
        self.server.server_close()
        super().tearDown()

    def request(self, method, path, body=None, headers=None, host=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"Host": host or f"localhost:{self.port}"}
        if method == "POST":
            h.update({"Content-Type": "application/json", "X-Agents": "1"})
        h.update(headers or {})
        conn.request(method, path, json.dumps(body) if body is not None else None, h)
        res = conn.getresponse()
        data = res.read()
        conn.close()
        try:
            return res.status, json.loads(data)
        except ValueError:
            return res.status, data

    def post(self, path, body=None):
        return self.request("POST", path, body or {})

    def get_chat(self, pid, cid):
        return self.request("GET", f"/api/chat?project={pid}&chat={cid}")[1]

    def test_page_and_icons(self):
        status, body = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn(b"Agents", body)
        self.assertEqual(self.request("GET", "/icon-192.png")[0], 200)  # served from the static folder
        self.assertEqual(self.request("GET", "/logo.svg")[0], 200)
        for name in ("nous-girl.png", "nous-girl-dark.png", "nous-girl-app.png"):
            self.assertEqual(self.request("GET", "/" + name)[0], 200)
        self.assertEqual(self.request("GET", "/../engine.py")[0], 404)

    def test_activity_tracks_latest_turn_and_saved_replies(self):
        cid = self.store.create_chat("applio", "Fix signup")
        add = lambda **m: self.store.add("applio", cid, m)
        add(role="user", text="Fix signup")
        add(role="agent", agent="claude", text="Checking the form")
        add(role="result", agent="claude", ok=False, reason="Check failed", files=["form.js"])
        add(role="agent", agent="hermes", step="report", text="Here is the report")
        keys = [f"applio|{cid}|{i}" for i in (0, 1, 1, 2, 99, -1)]
        keys.extend([None, "bad", "a|b|x"])
        def activity():
            status, response = self.post("/api/activity", {"saved": keys})
            self.assertEqual(status, 200)
            return next(c for c in response["chats"] if c["id"] == cid)

        row = activity()
        self.assertTrue(row["failed"])
        self.assertEqual(row["preview"], "Check failed")
        self.assertEqual(row["files"], 1)
        self.assertEqual([m["index"] for m in row["saved"]], [1])
        self.assertEqual(row["saved"][0]["preview"], "Checking the form")
        add(role="user", text="Explain")
        add(role="agent", agent="hermes", step="answer", text="abc" * 300)
        row = activity()
        self.assertFalse(row["failed"])
        self.assertEqual(len(row["preview"]), 180)
        self.assertEqual(row["files"], 0)
        self.assertEqual(row["messages"], 6)
        self.assertNotIn("preview", self.store.chats("applio")[0])
        add(role="result", ok=False, reason="stopped by you")
        self.assertTrue(activity()["stopped"])
        self.assertFalse(activity()["failed"])
        self.assertEqual(self.post("/api/activity", {"saved": 1})[0], 400)

    def test_archiving_while_busy_and_replying_to_archive(self):
        cid = self.store.create_chat("applio", "Keep this thread")
        update = {"project": "applio", "chat": cid, "archived": True}
        self.assertEqual(self.post("/api/chats/update", update)[0], 200)
        self.assertFalse(self.store.chats("applio"))
        self.assertTrue(self.post("/api/activity")[1]["chats"][0]["archived"])
        self.store.claim("applio", cid, {"role":"user", "text":"Continue"})
        try:
            self.assertEqual(self.post("/api/chats/update", update)[0], 400)
            self.assertFalse(self.store.chats("applio")[0]["archived"])
        finally:
            self.store.release("applio", cid)

    @unittest.skipUnless(server.browser.CHROME and (server.browser.TOOLS / "node_modules/playwright-core").exists(),
                         "Install browser tools for UI tests")
    def test_activity_navigation_and_command_output_in_chrome(self):
        cid = self.store.create_chat("applio", "Check signup")
        self.store.add("applio", cid, {"role": "note", "text": "Earlier note"})
        self.store.add("applio", cid, {"role": "agent", "agent": "hermes", "step": "answer",
            "text": "Try this example.\n```bash\necho example-error >&2\nexit 2\n```"})
        self.store.add("applio", cid, {"role": "result", "ok": False, "reason": "Signup failed"})
        self.store.add("applio", cid, {"role": "agent", "agent": "hermes", "step": "report",
            "text": "Final status"})
        steps = [
            {"action": "wait", "selector": ".msg-focused:has-text('Try this example')"},
            {"action": "click", "selector": ".run-btn"},
            {"action": "wait", "selector": ".run-output.run-error:has-text('example-error')"},
            {"action": "click", "selector": ".run-ask"},
            {"action": "wait", "selector": "#send-btn:enabled"},
            {"action": "click", "selector": ".msg-focused .bookmark-btn"},
            {"action": "click", "selector": "#activity-open"},
            {"action": "click", "selector": "[data-activity-tab=attention]"},
            {"action": "wait", "selector": ".activity-link:has-text('Signup failed')"},
            {"action": "click", "selector": "[data-activity-tab=saved]"},
            {"action": "click", "selector": ".activity-link:has-text('Try this example')"},
            {"action": "wait", "selector": ".msg-focused .run-output.run-error"},
            {"action": "click", "selector": ".edit-code"},
            {"action": "type", "selector": ".snippet-editor", "text": "echo edited"},
            {"action": "click", "selector": ".run-btn"},
            {"action": "wait", "selector": ".run-output.run-ok:text-is('edited')"},
            {"action": "click", "selector": ".edit-code"},
            {"action": "wait", "selector": ".code-block pre:has-text('example-error')"},
            {"action": "click", "selector": "#activity-open"},
            {"action": "click", "selector": "[data-archive]"},
            {"action": "wait", "selector": ".welcome"},
            {"action": "click", "selector": "#activity-open"},
            {"action": "click", "selector": "[data-activity-tab=archived]"},
            {"action": "click", "selector": "[data-archive]:has-text('Restore')"},
            {"action": "wait", "selector": ".activity-empty:has-text('No archived chats')"},
            {"action": "click", "selector": "[data-activity-tab=saved]"},
            {"action": "click", "selector": ".activity-link"},
            {"action": "wait", "selector": ".msg-focused:has-text('Try this example')"},
            {"action": "wait", "selector": "#send-btn:enabled"},
        ]
        url = f"http://127.0.0.1:{self.port}/#/applio/{cid}?msg=1"
        results = server.browser.run_flow(url, steps, self.control)
        self.assertTrue(all(r["ok"] for r in results), results)
        self.assertEqual(len(self.get_chat("applio", cid)["messages"]), 4)
        self.assertFalse(self.store.chats("applio")[0]["archived"])

    def test_exec_rejects_unknown_language_and_checks_whole_script(self):
        marker = self.applio / "should-not-exist.txt"
        code = f"echo premature > {marker.name}"
        response, _ = self.post("/api/exec", {"project": "applio", "lang": "markdown", "code": code})
        self.assertEqual(response, 400)
        self.assertFalse(marker.exists())
        response, result = self.post("/api/exec", {"project": "applio", "lang": "bash",
                                                   "code": code + "\necho 'unclosed"})
        self.assertEqual(response, 200)
        self.assertFalse(result["ok"])
        self.assertIn("No commands ran", result["stderr"])
        self.assertFalse(marker.exists())

    @unittest.skipUnless(server.browser.CHROME and (server.browser.TOOLS / "node_modules/playwright-core").exists(),
                         "Install browser tools for UI tests")
    def test_chat_fences_and_runnable_source_in_chrome(self):
        # Reproduce a closing fence attached to the command and a missing newline
        # between the language and the command in a later block.
        cid = self.store.create_chat("applio", "Formatting")
        self.store.add("applio", cid, {"role": "agent", "agent": "hermes", "step": "answer",
            "text": """```bash
echo first```
Follow-up instructions.
- Use `example` for details.
**Next step**
```bash
value='hello'
echo "$value"
echo '<span>safe</span>'
echo done
```
```bashecho recovered
```
```bash
- A list, not a command
```
```
echo no language
```
```bash
echo unfinished"""})
        steps = [
            {"action": "wait", "selector": ".body .list-item:has-text('for details')"},
            {"action": "wait", "selector": ".body strong:has-text('Next step')"},
            {"action": "wait", "selector": ".code-block:has-text('echo recovered'):not(:has(.run-btn))"},
            {"action": "wait", "selector": ".code-block:has-text('A list'):not(:has(.run-btn))"},
            {"action": "wait", "selector": ".code-block:has-text('no language'):not(:has(.run-btn))"},
            {"action": "wait", "selector": ".code-block:has-text('unfinished'):not(:has(.run-btn))"},
            {"action": "click", "selector": ".code-block:has-text('echo first') .run-btn"},
            {"action": "wait", "selector": ".run-output.run-ok:text-is('first')"},
            {"action": "click", "selector": ".code-block:has-text('echo done') .run-btn"},
            {"action": "wait", "selector": ".run-output.run-ok:text-is('hello <span>safe</span> done')"},
        ]
        results = server.browser.run_flow(f"http://127.0.0.1:{self.port}/#/applio/{cid}", steps, self.control)
        self.assertTrue(all(r["ok"] for r in results), results)

    @unittest.skipUnless(server.browser.CHROME and (server.browser.TOOLS / "node_modules/playwright-core").exists(),
                         "Install browser tools for UI tests")
    def test_mobile_chat_draft_isolation_in_chrome(self):
        self.plan({"hermes": ["say Done"]})
        steps = [
            {"action": "wait", "selector": ".welcome"},
            {"action": "type", "selector": "#input", "text": "First project draft"},
            {"action": "click", "selector": "#menu-btn"},
            {"action": "click", "selector": "[data-new=stockbot]"},
            {"action": "wait", "selector": ".welcome em:text('Stockbot')"},
            {"action": "wait", "selector": "#send-btn:disabled"},
            {"action": "click", "selector": "#starters .tip:first-child"},
            {"action": "wait", "selector": "#send-btn:enabled"},
            {"action": "click", "selector": "#menu-btn"},
            {"action": "click", "selector": "[data-new=applio]"},
            {"action": "wait", "selector": ".welcome em:text('Applio')"},
            {"action": "click", "selector": "#send-btn"},
            {"action": "wait", "selector": ".thread .msg.user .msg-time"},
            {"action": "click", "selector": "#menu-btn"},
            {"action": "click", "selector": "#new-chat"},
            {"action": "wait", "selector": ".welcome"},
            {"action": "wait", "selector": "#send-btn:disabled"},
        ]
        results = server.browser.run_flow(f"http://127.0.0.1:{self.port}/", steps, self.control, width=390, height=844)
        self.assertTrue(all(r["ok"] for r in results), results)
        self.assertEqual(self.store.chats("stockbot"), [])
        [created] = self.store.chats("applio")
        self.assertEqual(self.get_chat("applio", created["id"])["messages"][0]["text"], "First project draft")

    @unittest.skipUnless(server.browser.CHROME and (server.browser.TOOLS / "node_modules/playwright-core").exists(),
                         "Install browser tools for UI tests")
    def test_marketing_viewer_in_chrome(self):
        scheduler = server.MarketingScheduler(self.engine, {"schedule": {"linkedin": {"times": ["10:00"]}}})
        scheduler.has_credentials = lambda channel: False
        self.engine.marketing_scheduler = scheduler
        self.plan({"hermes": ["say ---POST---\\nReal test content\\n---END---"]})
        steps = [{"action":"click","selector":"#topbar-mkt-btn"},
                 {"action":"click","selector":"[data-mkt-trigger=linkedin]"},
                 {"action":"wait","selector":".mkt-draft-text"},
                 {"action":"click","selector":"#mkt-edit-post"},
                 {"action":"type","selector":".mkt-edit-area","text":"Edited sample draft"},
                 {"action":"click","selector":"#mkt-approve-post"},
                 {"action":"wait","selector":"[data-mkt-tab=drafts]:has-text('0')"},
                 {"action":"click","selector":"[data-mkt-tab=approved]"},
                 {"action":"click","selector":".mkt-open:has-text('Edited sample draft')"},
                 {"action":"wait","selector":".mkt-draft-text:has-text('Edited sample draft')"},
                 {"action":"click","selector":"#mkt-viewer-back"},
                 {"action":"click","selector":"[data-mkt-tab=drafts]"},
                 {"action":"wait","selector":".mkt-empty"}]
        results = server.browser.run_flow(f"http://127.0.0.1:{self.port}/", steps, self.control)
        self.assertTrue(all(r["ok"] for r in results), results)
        entry = scheduler.history.all_entries()[0]
        self.assertEqual(entry["status"], "approved")
        self.assertEqual(entry["content"], "Edited sample draft")

    @unittest.skipUnless(server.browser.CHROME and (server.browser.TOOLS / "node_modules/playwright-core").exists(),
                         "Install browser tools for UI tests")
    def test_article_media_in_chrome(self):
        from test_article_media import COVER, BODY
        sched = server.MarketingScheduler(self.engine, {"schedule": {"devto":{"times":["10:00"]}}})
        sched.has_credentials = lambda ch: False
        self.engine.marketing_scheduler = sched
        sched.history.add("devto", "demo", "Example", content=BODY)
        self.plan({"hermes":["say " + json.dumps(COVER)]})
        steps = [
            {"action":"click","selector":"#topbar-mkt-btn"},
            {"action":"click","selector":"[data-mkt-view=demo]"},
            {"action":"type","selector":"#article-focus","text":"Explain the stack"},
            {"action":"click","selector":"#article-generate"},
            {"action":"wait","selector":".article-media img"},
            {"action":"wait","selector":".article-actions a[download$='.png']"},
            {"action":"click","selector":"#mkt-approve-post"},
            {"action":"click","selector":"[data-mkt-tab=approved]"},
            {"action":"click","selector":"[data-mkt-view=demo]"},
            {"action":"wait","selector":".article-media figcaption:has-text('desktop computer')"},
        ]
        results = server.browser.run_flow(f"http://127.0.0.1:{self.port}/", steps, self.control)
        self.assertTrue(all(r["ok"] for r in results), results)
        entry = sched.history.get_entry("demo")
        self.assertEqual(entry["status"], "approved")
        self.assertEqual(entry["content"], BODY)
        self.assertEqual(entry["media"]["theme"], "paper")
        self.assertIn(COVER["excerpt"], entry["media"]["alt"])
        path = "/api/marketing/media?chat_id=demo&id="
        self.assertEqual(self.request("GET", path + "wrong")[0], 404)
        status, data = self.request("GET", path + entry["media"]["id"])
        self.assertEqual(status, 200)
        self.assertTrue(data.startswith(b"\x89PNG"))

    def test_media_ranges_and_matching_attachment(self):
        from marketing.media import asset_path
        sched = server.MarketingScheduler(self.engine, {"schedule":{}})
        self.engine.marketing_scheduler = sched
        asset = {"id":"f"*32, "format":"mp4"}
        path = asset_path(sched._workspace(), asset)
        path.parent.mkdir()
        path.write_bytes(b"abcdefghij")
        sched.history.add("indiehackers", "sample", "Demo", content="Sample", media=asset)
        url = "/api/marketing/media?chat_id=sample&id=" + asset["id"]
        for span, expected in [("0-1", b"ab"), ("4-6", b"efg"), ("7-", b"hij"), ("-2", b"ij")]:
            status, actual = self.request("GET", url, headers={"Range":"bytes=" + span})
            self.assertEqual(status, 206)
            self.assertEqual(actual, expected)
        self.assertEqual(self.request("GET", url, headers={"Range":"bytes=10-11"})[0], 416)
        self.assertEqual(self.request("GET", url.replace("sample","other"))[0], 404)

    def test_security(self):
        self.assertEqual(self.request("GET", "/api/state", host="evil.com")[0], 403)
        self.assertEqual(self.request("POST", "/api/chats", {"project": "applio", "text": "x"}, headers={"X-Agents": ""})[0], 403)
        self.assertEqual(self.request("POST", "/api/chats", {"project": "applio", "text": "x"},
                                      headers={"Origin": "https://evil.com"})[0], 403)
        self.assertEqual(self.store.chats("applio"), [])

    def test_state_lists_projects_and_chats(self):
        status, state = self.request("GET", "/api/state")
        self.assertEqual(status, 200)
        self.assertEqual([p["id"] for p in state["projects"]], ["applio", "stockbot"])
        self.assertEqual(state["orchestrator"], "hermes")
        self.assertFalse(state["auto_commit"])
        self.assertEqual(state["coders"], ["claude", "chatgpt"])

    def test_chat_flow(self):
        self.plan({"hermes": ["say It's a resume builder.", "delegate claude", "say Done."],
                   "claude": ["write a.js var a = 1;"]})
        status, body = self.post("/api/chats", {"project": "applio", "text": "What is this?"})
        self.assertEqual(status, 200)
        cid = body["chat"]
        self.wait()
        chat = self.get_chat("applio", cid)
        self.assertIn("resume builder", chat["messages"][1]["text"])
        self.assertEqual(self.post("/api/chats/send", {"project": "applio", "chat": cid, "text": "Add a.js"})[0], 200)
        self.wait()
        steps = [m.get("step") or m["role"] for m in self.get_chat("applio", cid)["messages"]]
        self.assertEqual(steps, ["user", "answer", "user", "delegate", "code", "result", "report"])
        state = self.request("GET", "/api/state")[1]
        self.assertEqual(state["projects"][0]["chats"][0]["status"], "idle")

    def test_direct_coder_and_unknown_agent(self):
        self.plan({"chatgpt": ["write a.js var a = 1;"]})
        status, body = self.post("/api/chats", {"project": "applio", "text": "Add a.js", "agent": "chatgpt"})
        self.assertEqual(status, 200)
        self.wait()
        self.assertEqual(self.get_chat("applio", body["chat"])["messages"][1]["agent"], "chatgpt")
        status, body = self.post("/api/chats", {"project": "applio", "text": "x", "agent": "gpt9"})
        self.assertEqual(status, 400)
        self.assertIn("Unknown agent", body["error"])

    def test_stop(self):
        self.plan({"hermes": ["delegate claude"], "claude": ["slow"]})
        cid = self.post("/api/chats", {"project": "applio", "text": "slow"})[1]["chat"]
        deadline = time.time() + 5
        while time.time() < deadline and not self.runs("claude"):
            time.sleep(0.05)
        time.sleep(0.2)
        self.assertEqual(self.post("/api/chats/stop", {"project": "applio", "chat": cid})[1]["result"], "stopping")
        self.wait()
        self.assertEqual(self.get_chat("applio", cid)["messages"][-1]["reason"], "stopped by you")
        self.assertEqual(self.post("/api/chats/stop", {"project": "applio", "chat": cid})[0], 400)

    def test_rename_pin_archive_delete(self):
        self.plan({"hermes": ["say hi"]})
        cid = self.post("/api/chats", {"project": "applio", "text": "hello"})[1]["chat"]
        self.wait()
        self.post("/api/chats/update", {"project": "applio", "chat": cid, "title": "Greeting", "pinned": True})
        chat = self.get_chat("applio", cid)
        self.assertEqual((chat["title"], chat["pinned"]), ("Greeting", True))
        self.post("/api/chats/update", {"project": "applio", "chat": cid, "archived": True})
        self.assertEqual(self.request("GET", "/api/state")[1]["projects"][0]["chats"], [])
        self.assertEqual(self.post("/api/chats/delete", {"project": "applio", "chat": cid})[0], 200)
        self.assertEqual(self.request("GET", f"/api/chat?project=applio&chat={cid}")[0], 400)

    def test_projects(self):
        other = Path(self.tmp.name) / "other"
        other.mkdir()
        status, body = self.post("/api/projects", {"path": str(other)})
        self.assertEqual((status, body["project"]), (200, "other"))
        self.assertEqual(self.post("/api/projects", {"path": "/nope/missing"})[0], 400)
        self.assertEqual(self.post("/api/projects/update", {"project": "other", "coders": ["chatgpt", "claude"]})[0], 200)
        self.assertEqual(self.store.project("other")["coders"], ["chatgpt", "claude"])
        self.assertEqual(self.post("/api/projects/update", {"project": "other", "coders": ["gpt9"]})[0], 400)
        self.assertEqual(self.post("/api/projects/update", {"project": "other", "coders": []})[0], 400)

    def upload(self, name, data, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"Host": f"localhost:{self.port}", "X-Agents": "1", "X-Filename": name,
             "Content-Type": "application/octet-stream"}
        h.update(headers or {})
        conn.request("POST", "/api/upload", data, h)
        res = conn.getresponse()
        body = json.loads(res.read() or b"{}")
        conn.close()
        return res.status, body

    def test_upload_then_send_with_the_file(self):
        status, up = self.upload("Screen%20Shot%201.png", b"\x89PNG data")
        self.assertEqual((status, up["name"], up["size"]), (200, "Screen Shot 1.png", 9))
        self.assertTrue(Path(up["path"]).exists())
        self.plan({"claude": ["say It's a login form."]})  # an image routes straight to a coder
        status, body = self.post("/api/chats", {"project": "applio", "text": "What's this?", "files": [up["path"]]})
        self.assertEqual(status, 200, body)
        self.wait()
        cid = body["chat"]
        saved = self.store.attachments_dir("applio", cid) / "Screen Shot 1.png"
        self.assertTrue(saved.exists())
        self.assertFalse(Path(up["path"]).exists())  # the upload is moved into the chat
        self.assertIn(str(saved), self.runs("claude")[0]["prompt"])
        self.assertEqual(self.get_chat("applio", cid)["messages"][0]["files"], [str(saved)])
        status, image = self.request("GET", f"/api/attachment?project=applio&chat={cid}&name=Screen%20Shot%201.png")
        self.assertEqual((status, image), (200, b"\x89PNG data"))

    def test_reply_with_a_file(self):
        self.plan({"hermes": ["say hi", "say got it"]})
        cid = self.post("/api/chats", {"project": "applio", "text": "hello"})[1]["chat"]
        self.wait()
        _, up = self.upload("notes.txt", b"some notes")
        self.assertEqual(self.post("/api/chats/send", {"project": "applio", "chat": cid, "text": "see file",
                                                       "files": [up["path"]]})[0], 200)
        self.wait()
        self.assertIn("notes.txt", self.runs("hermes")[1]["prompt"])

    def test_upload_names_are_cleaned_and_size_is_limited(self):
        status, up = self.upload("..%2F..%2Fevil%3Cname%3E.png", b"x")
        self.assertEqual(status, 200)
        self.assertEqual(up["name"], "evil_name_.png")
        self.assertIn("/uploads/", up["path"])
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.putrequest("POST", "/api/upload", skip_host=True)
        for k, v in {"Host": f"localhost:{self.port}", "X-Agents": "1", "X-Filename": "big.bin",
                     "Content-Length": str(server.MAX_UPLOAD + 1)}.items():
            conn.putheader(k, v)
        conn.endheaders()
        self.assertEqual(conn.getresponse().status, 413)
        conn.close()
        self.assertEqual(self.upload("a.png", b"x", headers={"X-Agents": ""})[0], 403)

    def test_only_uploaded_files_can_be_attached(self):
        status, body = self.post("/api/chats", {"project": "applio", "text": "x", "files": [str(self.applio / "index.js")]})
        self.assertEqual(status, 400)
        self.assertEqual(self.store.chats("applio"), [])

    def test_discard_and_attachment_limits(self):
        _, up = self.upload("drop.png", b"x")
        self.assertEqual(self.post("/api/uploads/discard", {"files": [up["path"]]})[0], 200)
        self.assertFalse(Path(up["path"]).exists())
        self.assertEqual(self.request("GET", "/api/attachment?project=applio&chat=x&name=..%2F..%2Fprojects.json")[0], 404)

    def test_project_file_serving_and_confinement(self):
        (self.applio / "mock.html").write_text("<h1>Mockup</h1>")
        (self.applio / "pic.png").write_bytes(b"\x89PNG img")
        (self.applio / ".env").write_text("SECRET=1")
        (self.applio.parent / "outside.txt").write_text("nope")
        status, body = self.request("GET", "/pf/applio/mock.html")
        self.assertEqual((status, body), (200, b"<h1>Mockup</h1>"))
        self.assertEqual(self.request("GET", "/pf/applio/pic.png")[1], b"\x89PNG img")
        # confinement: no escaping the project, no .env, no .git, unknown project
        self.assertEqual(self.request("GET", "/pf/applio/..%2Foutside.txt")[0], 404)
        self.assertEqual(self.request("GET", "/pf/applio/.env")[0], 404)
        self.assertEqual(self.request("GET", "/pf/applio/.git/config")[0], 404)
        self.assertEqual(self.request("GET", "/pf/nope/mock.html")[0], 404)
        self.assertEqual(self.request("GET", "/pf/applio/missing.html")[0], 404)
        self.assertEqual(self.request("GET", "/pf/applio/mock.html", host="evil.com")[0], 403)

    def test_diff_memory_search_doctor(self):
        self.plan({"hermes": ["delegate claude", "say ok"], "claude": ["decide Keep it simple"]})
        cid = self.post("/api/chats", {"project": "applio", "text": "Add d.js"})[1]["chat"]
        self.wait()
        self.assertIn("d.js", self.request("GET", "/api/diff?project=applio")[1]["status"])
        self.assertFalse(self.request("GET", "/api/diff?project=stockbot")[1]["git"])
        self.assertIn("Keep it simple", self.request("GET", "/api/memory?project=applio")[1]["text"])
        self.assertEqual(self.request("GET", "/api/search?q=d.js")[1]["results"][0]["chat"], cid)
        doctor = self.request("GET", "/api/doctor")[1]
        roles = {a["agent"]: a["role"] for a in doctor["agents"]}
        self.assertEqual((roles["hermes"], roles["claude"], roles["chatgpt"]), ("orchestrator", "coder", "coder"))
        self.assertEqual([p["name"] for p in doctor["projects"]], ["Applio", "Stockbot"])


    @unittest.skipUnless(server.browser.CHROME and (server.browser.TOOLS / "node_modules/playwright-core").exists(),
                         "Install browser tools for UI tests")
    def test_panel_race_models_survives_late_doctor_in_chrome(self):
        # Delay /api/doctor by 2s, open doctor panel, immediately switch to models.
        # Without the panelRequest guard the late doctor body would overwrite models.
        steps = [
            {"action": "wait", "selector": ".welcome"},
            {"action": "delay_route", "pattern": "**/api/doctor", "ms": 2000},
            {"action": "click", "selector": "[data-panel=doctor]"},
            {"action": "click", "selector": "[data-panel=models]"},
            {"action": "wait", "selector": "#panel-title:has-text('models')"},
            {"action": "wait", "seconds": 3},
            {"action": "evaluate", "script":
                "document.querySelector('#panel-title').textContent.includes('models')"
                " && !document.querySelector('#panel-body').textContent.includes('Role')"},
            {"action": "unroute", "pattern": "**/api/doctor"},
        ]
        results = server.browser.run_flow(f"http://127.0.0.1:{self.port}/", steps, self.control)
        self.assertTrue(all(r["ok"] for r in results), results)

    @unittest.skipUnless(server.browser.CHROME and (server.browser.TOOLS / "node_modules/playwright-core").exists(),
                         "Install browser tools for UI tests")
    def test_global_search_finds_content_in_chrome(self):
        cid = self.store.create_chat("applio", "Signup flow")
        self.store.add("applio", cid, {"role": "user", "text": "Fix the xyzzy123 bug"})
        steps = [
            {"action": "wait", "selector": ".welcome"},
            {"action": "press", "key": "Meta+Shift+f"},
            {"action": "wait", "selector": ".global-search-input"},
            {"action": "type", "selector": ".global-search-input", "text": "xyzzy123"},
            {"action": "wait", "selector": ".global-hit:has-text('Signup flow')"},
            {"action": "click", "selector": ".global-hit"},
            {"action": "wait", "selector": ".thread .msg.user:has-text('xyzzy123')"},
        ]
        results = server.browser.run_flow(f"http://127.0.0.1:{self.port}/", steps, self.control)
        self.assertTrue(all(r["ok"] for r in results), results)

    def test_search_finds_message_content_not_just_titles(self):
        cid = self.store.create_chat("applio", "Generic title")
        self.store.add("applio", cid, {"role": "user", "text": "Fix the signup zxqwk flow"})
        self.store.add("applio", cid, {"role": "agent", "agent": "claude", "text": "Updated the form"})
        status, data = self.request("GET", "/api/search?q=zxqwk")
        self.assertEqual(status, 200)
        self.assertEqual(len(data["results"]), 1)
        self.assertEqual(data["results"][0]["chat"], cid)
        self.assertIn("zxqwk", data["results"][0]["snippet"])
        _, empty = self.request("GET", "/api/search?q=nonexistent_xyz")
        self.assertEqual(empty["results"], [])

    def test_deploy_requires_committed_push(self):
        project = self.store.project("applio")
        self.store.update_project("applio", deploy="echo deployed")
        self.plan({"hermes": ["delegate claude"], "claude": ["write a.js var a = 1;"]})
        self.post("/api/chats", {"project": "applio", "text": "Deploy this"})
        self.wait()
        chats = self.store.chats("applio")
        chat = self.store.chat("applio", chats[0]["id"])
        result = next(m for m in chat["messages"] if m.get("role") == "result")
        self.assertFalse(result.get("deployed", False))


if __name__ == "__main__":
    unittest.main()
