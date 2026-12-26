"""Run each flow in one isolated headless Chrome session."""
import base64
import json
import os
import shutil
import subprocess
from pathlib import Path
from urllib.parse import urlparse

TOOLS = Path(__file__).resolve().parent / "browser_tools"
CHROME_PATHS = [
    os.environ.get("CHROME_BIN"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    shutil.which("google-chrome") or "",
    shutil.which("chromium") or "",
]
CHROME = next((p for p in CHROME_PATHS if p and Path(p).is_file()), None)


def _run(**request):
    if not (TOOLS / "node_modules" / "pngjs").is_dir():
        raise RuntimeError("Install browser tools with npm ci --prefix agent_router/browser_tools")
    try:
        p = subprocess.run(["node", str(TOOLS / "run.cjs")], input=json.dumps(request), text=True,
                           capture_output=True, timeout=120)
        result = json.loads(p.stdout)
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(f"Browser helper failed: {exc}") from exc
    if result.get("error"):
        raise RuntimeError(result["error"])
    return result


def screenshot(url, dest, width=1280, height=800, wait=2, full_page=False):
    dest = Path(dest).resolve()
    result = run_flow(url, [{"action": "screenshot", "wait": wait, "full_page": full_page}],
                      dest.parent, width, height, single=str(dest))[0]
    return result.get("screenshot"), result.get("error")


def run_flow(url, steps, dest_dir, width=1280, height=800, single=None):
    try:
        if not CHROME:
            raise RuntimeError("Set CHROME_BIN to a Chrome or Chromium executable")
        if not isinstance(steps, list) or not 1 <= len(steps) <= 30:
            raise RuntimeError("Supply between 1 and 30 steps")
        if not all(isinstance(n, int) and 1 <= n <= 4096 for n in (width, height)):
            raise RuntimeError("Invalid viewport")
        folder = Path(dest_dir).resolve()
        folder.mkdir(parents=True, exist_ok=True)
        return _run(chrome=CHROME, url=url, steps=steps, dir=str(folder), width=width,
                    height=height, single=single)["results"]
    except RuntimeError as exc:
        return [{"step": 0, "ok": False, "error": str(exc)}]


def visual_diff(img1_path, img2_path, out_path):
    try:
        Path(out_path).parent.mkdir(parents=True, exist_ok=True)
        result = _run(before=str(img1_path), after=str(img2_path), output=str(out_path))
        return result["percent"], str(out_path)
    except RuntimeError as exc:
        return None, str(exc)


def diff_side_by_side(img1_path, img2_path, out_html):
    """Create a side-by-side comparison HTML page from two screenshot paths."""
    out_html = Path(out_html)
    out_html.parent.mkdir(parents=True, exist_ok=True)

    def to_data_url(img_path):
        with open(img_path, "rb") as f:
            return "data:image/png;base64," + base64.b64encode(f.read()).decode()

    url1 = to_data_url(img1_path) if Path(img1_path).is_file() else ""
    url2 = to_data_url(img2_path) if Path(img2_path).is_file() else ""

    percent, result = visual_diff(img1_path, img2_path, out_html.with_suffix(".png"))
    if percent is None:
        raise RuntimeError(result)
    pixels = to_data_url(result)
    html = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Visual Diff</title>
<style>
body {{ margin: 0; padding: 16px; background: #111; color: #fff; font-family: system-ui; }}
h2 {{ font-size: 14px; margin: 0 0 8px; color: #888; }}
.container {{ display: flex; gap: 16px; }}
.panel {{ flex: 1; overflow: auto; }}
.panel img {{ width: 100%; border: 1px solid #333; border-radius: 4px; }}
.slider {{ position: relative; overflow: hidden; cursor: ew-resize; border: 1px solid #333; border-radius: 4px; }}
.slider img {{ display: block; width: 100%; }}
.slider .overlay {{ position: absolute; top: 0; left: 0; height: 100%; overflow: hidden; border-right: 2px solid #f00; }}
.slider .overlay img {{ display: block; min-width: 100%; width: 100%; }}
.tabs {{ display: flex; gap: 8px; margin-bottom: 16px; }}
.tabs button {{ padding: 6px 16px; border: 1px solid #333; background: #222; color: #ccc; border-radius: 4px; cursor: pointer; }}
.tabs button.active {{ background: #444; color: #fff; }}
.view {{ display: none; }} .view.active {{ display: block; }}
</style></head><body>
<div class="tabs">
  <button class="active" onclick="show('side')">Side by Side</button>
  <button onclick="show('pixels')">Changed pixels ({percent:.3f}%)</button>
  <button onclick="show('slider')">Slider</button>
  <button onclick="show('before')">Before Only</button>
  <button onclick="show('after')">After Only</button>
</div>
<div id="side" class="view active">
  <div class="container">
    <div class="panel"><h2>BEFORE</h2><img src="{url1}"></div>
    <div class="panel"><h2>AFTER</h2><img src="{url2}"></div>
  </div>
</div>
<div id="pixels" class="view"><img src="{pixels}" style="max-width:100%"></div>
<div id="slider" class="view">
  <div class="slider" onmousemove="slide(event)" ontouchmove="slide(event)">
    <img src="{url2}">
    <div class="overlay" style="width:50%"><img src="{url1}"></div>
  </div>
</div>
<div id="before" class="view"><img src="{url1}" style="max-width:100%"></div>
<div id="after" class="view"><img src="{url2}" style="max-width:100%"></div>
<script>
function show(id) {{
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.querySelectorAll('.tabs button').forEach(b => b.classList.remove('active'));
  document.getElementById(id).classList.add('active');
  event.target.classList.add('active');
}}
function slide(e) {{
  const r = e.currentTarget.getBoundingClientRect();
  const x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
  e.currentTarget.querySelector('.overlay').style.width = Math.max(0, Math.min(100, x/r.width*100)) + '%';
}}
</script></body></html>"""
    out_html.write_text(html)
    return str(out_html)


# ---- Auto-screenshot helpers ----

def screenshot_project_pages(project_path, urls, dest_dir, width=1280, height=800):
    """Screenshot multiple URLs for a project. Returns list of {url, path, ok, error}."""
    dest_dir = Path(dest_dir)
    dest_dir.mkdir(parents=True, exist_ok=True)
    results = []
    for i, url in enumerate(urls):
        slug = urlparse(url).path.strip("/").replace("/", "-") or "home"
        dest = dest_dir / f"{slug}.png"
        path, err = screenshot(url, dest, width, height)
        results.append({"url": url, "path": path, "ok": path is not None, "error": err})
    return results


# ---- Multi-page screenshot for auto-screenshot ----

def auto_screenshots(project_url, dest_dir, pages=None):
    """Take screenshots of key pages after a coder finishes.

    If pages is None, screenshots the root page. Otherwise screenshots each path.
    Returns list of screenshot results.
    """
    if not project_url:
        return []
    base = project_url.rstrip("/")
    if pages is None:
        pages = ["/"]
    urls = [base + p for p in pages]
    return screenshot_project_pages("", urls, dest_dir)
