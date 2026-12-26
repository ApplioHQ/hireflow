import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import browser


class Demo(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"""<input id="input"><button id="submit" onclick="
        if (document.querySelector('input').value==='sample') {
        document.body.style.background='navy'; this.id='done';}">Check</button>""")


@unittest.skipUnless(browser.CHROME and (browser.TOOLS / "node_modules/playwright-core").exists(),
                     "Install browser tools and Chrome for browser integration")
class BrowserTests(unittest.TestCase):
    def test_real_click_type_and_diff(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), Demo)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            steps = [{"action":"screenshot"}, {"action":"type", "selector":"#input", "text":"sample"},
                     {"action":"click", "selector":"#submit"}, {"action":"wait", "selector":"#done"}]
            results = browser.run_flow(f"http://127.0.0.1:{server.server_port}/", steps, path, 500, 320)
            self.assertTrue(all(r["ok"] for r in results), results)
            self.assertEqual(len(results), 4)
            a, b = results[0]["screenshot"], results[-1]["screenshot"]
            self.assertEqual(browser.visual_diff(a, a, path / "same.png")[0], 0)
            self.assertGreater(browser.visual_diff(a, b, path / "diff.png")[0], 80)
            browser.diff_side_by_side(a, b, path / "view.html")
            self.assertIn("Changed pixels", (path / "view.html").read_text())
