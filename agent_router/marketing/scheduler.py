"""Marketing scheduler -- runs content generation on a daily schedule."""
import json
import logging
import os
from .brain import sync_brain
from . import media
from .publish import publish, describe, extract_post, clean_metadata
from storage import atomic_write, FileLock
from engine import ChatError
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from .history import PostHistory

log = logging.getLogger(__name__)

MARKETING_PROJECT_ID = "__marketing__"

MARKETING_PROMPT = """You are Hermes, running in marketing mode for Applio.

{brain}

---
TASK: Write a {channel_label} for Applio.
CHANNEL: {channel}
TARGET LENGTH: {word_min}-{word_max} words
TODAY: {today} ({day_of_week})

PREVIOUS POSTS ON THIS CHANNEL (you MUST write about a DIFFERENT topic and use a DIFFERENT hook style):
{previous}

HOOK TYPES USED RECENTLY (do NOT repeat the most recent one):
{recent_hooks}

{topic_line}

PROCESS:
1. Read the previous posts above carefully. Identify the topics and hook styles used.
2. Pick a topic from the content themes list that is DIFFERENT from the previous posts.
3. Pick a hook type that is DIFFERENT from the most recently used one listed above.
4. Consider today's date. If there's a timely angle (start of week motivation, end of week reflection, seasonal job market trends), use it naturally. Don't force it.
5. Write the post. Every sentence should earn its place. If a line doesn't teach, surprise, or move the reader forward, cut it.
6. Self-review checklist before outputting:
   - Does the hook make you want to read the rest?
   - Is the advice specific enough to act on?
   - Would a real person post this?
   - Does it sound different from the previous posts?
   - Is the word count within {word_min}-{word_max}?
   - Are there ZERO em dashes, en dashes, or AI slop phrases?
   - Does every factual claim hold up? Remove anything you're not sure about.
   - Read the first sentence again. Would YOU stop scrolling for it?
7. Output the final content between the markers below. Do NOT include the hook type label, word count, or any metadata. Just the post content.

QUALITY BAR:
- The first 2-3 lines must stop the scroll. If the hook is generic ("Here's a resume tip..."), rewrite it.
- Include at least one concrete example, number, or before/after comparison.
- Every piece of advice must be accurate and actionable, not just motivational fluff.
- The CTA should feel like a natural extension of the post, not a bolted-on ad.
- Vary your CTA style. Don't end every post with a link. Sometimes end with a question.
- If this is a Dev.to post, use markdown formatting. For LinkedIn, use plain text with line breaks.
- For LinkedIn and Facebook: the post MUST follow this structure: (1) hook that stops the scroll, (2) genuinely useful content the reader can act on today, (3) CTA that hints back to Applio or asks an engagement question. If you remove the CTA, the post should still be worth reading. If you remove the useful content, the hook and CTA have nothing to connect. All three parts are required.

HARD RULES (violating any of these means the post is rejected):
- ZERO em dashes or en dashes anywhere. Not a single one. No Unicode characters U+2013 or U+2014. Use commas, periods, colons, or just start a new sentence instead.
- ZERO AI slop phrases: "in today's fast-paced world", "game-changer", "unlock your potential", "here's the thing", "let that sink in", "without further ado", "it's no secret that", "at the end of the day", "the reality is", "needless to say"
- Use contractions always: don't, isn't, can't, it's, you're. Never "do not" or "is not".
- Write like a real person, not an AI. Read your draft out loud. If it sounds like a LinkedIn influencer template or a corporate blog, rewrite it.
- Do NOT include "Tags:", "[X tokens]", word counts, hook type labels, or any metadata in your output. Just the post content.
- ZERO unverifiable claims about Applio. No "#1", "top-rated", "thousands of users", "best", "leading", or any ranking/superlative. Only state what Applio actually does (AI resume writing, 31 templates, ATS optimization, cover letters, interview prep, salary data, job tracker, all free). Don't invent stats, awards, or testimonials.
- ZERO traffic, user, visit, or growth numbers. Never write "100k visits", "thousands of users", "growing community", or any metric you did not read from the brain document above. If a number isn't in the brain, you don't know it.
- For Dev.to: add 2-4 relevant hashtag words on the last line, each starting with #, no "Tags:" prefix.
- For LinkedIn: add 3-5 hashtags on the last line.
- For Facebook: no hashtags needed.

---POST---
(your content here)
---END---

{delegate_instructions}"""

DELEGATE_DRAFT = "This is a DRAFT for manual posting. Just write the content -- no delegation needed."

class MarketingScheduler(threading.Thread):
    def __init__(self, engine, config):
        super().__init__(daemon=True, name="marketing-scheduler")
        self.engine = engine
        self.config = config
        self.tz = ZoneInfo(config.get("timezone", "America/Chicago"))
        self.coder = config.get("coder", "chatgpt")
        self.stopped = threading.Event()
        self.enabled = config.get("enabled", True)
        self._brain_cache = None

        workspace = self._workspace()
        self.history = PostHistory(workspace / "post_history.json")
        self._ensure_project()
        self._sync_memory()
        for entry in self.history.all_entries():
            status = entry["status"]
            if status in ("drafting", "publishing") and entry.get("pid"):
                try:
                    os.kill(entry["pid"], 0)
                except ProcessLookupError:
                    if status == "publishing":
                        self.history.transition(entry["chat_id"], {status}, "unconfirmed",
                            reason="Interrupted. Check the channel before retrying.")
                    else:
                        self.history.transition(entry["chat_id"], {status}, "failed",
                            reason="Draft interrupted. Regenerate to try again.")
                except PermissionError:
                    pass

    def has_credentials(self, channel):
        creds_path = Path(__file__).parent / "credentials.json"
        try:
            data = json.loads(creds_path.read_text())
            ch_creds = data.get(channel, {})
            required = {"linkedin": ["access_token", "person_urn"], "facebook": ["page_token", "page_id"],
                        "devto": ["api_key"], "substack": ["email", "password", "publication_url"]}.get(channel)
            return bool(required) and all(isinstance(ch_creds.get(k), str) and ch_creds[k].strip()
                   and "your-" not in ch_creds[k].lower() and "YOUR_ID" not in ch_creds[k] for k in required)
        except (OSError, ValueError):
            return False

    def _workspace(self):
        return self.engine.store.home / "marketing"

    def _sync_memory(self):
        with self.engine.store.lock:
            path = self.engine.store.memory_path(MARKETING_PROJECT_ID)
            previous = path.read_text() if path.exists() else ""
            brain = self.brain()
            if previous == brain:
                return
            if previous:
                atomic_write(path.with_suffix(".previous.md"), previous)
            atomic_write(path, brain)

    def brain(self):
        if self._brain_cache is None:
            path = self._workspace() / self.config.get("brain", "MARKETING_BRAIN.md")
            self._brain_cache = sync_brain(path)
        return self._brain_cache

    def reload_brain(self):
        self._brain_cache = None
        self._sync_memory()

    def _schedules(self):
        sched = self.config.get("schedule", {})
        tasks = []
        for channel, cfg in sched.items():
            for time_str in cfg.get("times", []):
                h, m = map(int, time_str.split(":"))
                tasks.append({"channel": channel, "hour": h, "minute": m,
                              "auto_post": cfg.get("auto_post", False)})
        return tasks

    def _next_task(self):
        now = datetime.now(self.tz)
        best = None
        best_dt = None
        for task in self._schedules():
            candidate = now.replace(hour=task["hour"], minute=task["minute"], second=0, microsecond=0)
            if candidate <= now:
                candidate += timedelta(days=1)
            if best_dt is None or candidate < best_dt:
                best_dt = candidate
                best = task
        if best:
            best["time"] = best_dt
        return best

    def next_tasks(self, limit=5):
        now = datetime.now(self.tz)
        upcoming = []
        for task in self._schedules():
            candidate = now.replace(hour=task["hour"], minute=task["minute"], second=0, microsecond=0)
            if candidate <= now:
                candidate += timedelta(days=1)
            upcoming.append({**task, "time": candidate.isoformat()})
        upcoming.sort(key=lambda t: t["time"])
        return upcoming[:limit]

    def run(self):
        log.info("Marketing scheduler started (tz=%s)", self.tz)
        while not self.stopped.is_set():
            if not self.enabled:
                self.stopped.wait(60)
                continue
            task = self._next_task()
            if not task:
                self.stopped.wait(300)
                continue
            wait = (task["time"] - datetime.now(self.tz)).total_seconds()
            if wait > 0:
                log.info("Next marketing task: %s at %s (in %.0fs)", task["channel"], task["time"], wait)
                self.stopped.wait(min(wait, 300))
                if self.stopped.is_set():
                    break
                if wait > 300:
                    continue
            if not self.stopped.is_set() and self.enabled:
                # Several channels may share a slot. Dispatch all before recalculating tomorrow.
                for due in self._schedules():
                    if self.stopped.is_set() or not self.enabled:
                        break
                    if (due["hour"], due["minute"]) == (task["hour"], task["minute"]):
                        self._execute(due["channel"], due["auto_post"])

    def _execute(self, channel, auto_post=False, topic=None):
        cid = None
        try:
            self._ensure_project()
            self.reload_brain()
            previous = self.history.recent(channel, limit=5)
            prev_text = "\n".join(f"- {p['summary']}" for p in previous) or "(none yet)"

            channel_labels = {"linkedin": "LinkedIn post", "substack": "Substack blog article",
                              "indiehackers": "Indie Hackers post", "devto": "Dev.to article",
                              "facebook": "Facebook post"}
            label = channel_labels.get(channel, f"{channel} post")

            word_targets = {"linkedin": (150, 300), "substack": (500, 1000),
                            "indiehackers": (200, 500), "devto": (400, 800),
                            "facebook": (50, 150)}
            word_min, word_max = word_targets.get(channel, (100, 500))

            delegate = DELEGATE_DRAFT

            topic_line = f"TOPIC OVERRIDE: Focus on this topic: {topic}" if topic else ""

            now = datetime.now(self.tz)
            recent_hooks = self.history.recent_hooks(channel, limit=3)
            hooks_text = "\n".join(f"- {h}" for h in recent_hooks) if recent_hooks else "(none tracked yet)"

            prompt = MARKETING_PROMPT.format(
                brain="Use the current brand guide in project memory.", channel=channel, channel_label=label,
                previous=prev_text, topic_line=topic_line, delegate_instructions=delegate,
                word_min=word_min, word_max=word_max,
                today=now.strftime("%B %d, %Y"), day_of_week=now.strftime("%A"),
                recent_hooks=hooks_text)

            summary = f"{label}: {topic or 'scheduled post'}"
            project = self.engine.store.project(MARKETING_PROJECT_ID)
            cid = self.engine.store.create_chat(project["id"], summary, auto_title=True)
            self.history.add(channel, cid, summary, status="drafting", auto=auto_post,
                             topic=topic or "", pid=os.getpid())
            self.engine.send(project["id"], cid, prompt, agent="hermes_only")
            log.info("Marketing post created: %s -> chat %s", channel, cid)
            return cid
        except Exception:
            if cid and self.history.get_entry(cid):
                self.history.transition(cid, {"drafting"}, "failed", reason="Could not start draft")
            log.exception("Marketing scheduler failed for %s", channel)
            return None

    def _ensure_project(self):
        try:
            self.engine.store.project(MARKETING_PROJECT_ID)
        except Exception:
            workspace = self._workspace()
            workspace.mkdir(parents=True, exist_ok=True)
            self.engine.store.add_project(str(workspace), project_name="Marketing",
                                          coders=[self.coder], check="",
                                          notes="This is the marketing project. Your job is to draft content for Applio's social channels (LinkedIn, Substack, Indie Hackers). Read the MARKETING_BRAIN.md file for brand voice and rules. When asked to post, write the full content ready to publish.")
            with self.engine.store.lock:
                projects = self.engine.store.projects()
                for p in projects:
                    if p["path"] == str(workspace):
                        p["id"] = MARKETING_PROJECT_ID
                        break
                self.engine.store.save_projects(projects)


    def trigger_now(self, channel, topic=None, *, draft_only=False):
        auto_post = False
        for task in self._schedules():
            if task["channel"] == channel:
                auto_post = task.get("auto_post", False)
                break
        if channel not in self.config.get("schedule", {}):
            raise ValueError("Unknown channel")
        return self._execute(channel, auto_post and self.enabled and not draft_only, topic)

    def complete(self, cid, success):
        entry = self.history.get_entry(cid)
        if not entry or entry["status"] != "drafting":
            return
        chat = self.engine.store.chat(MARKETING_PROJECT_ID, cid)
        marked = extract_post(chat, strict=True) if success else ""
        # An otherwise successful plain answer is reviewable, never eligible for auto-posting.
        # Even on failure, try to recover any usable content the agent wrote.
        content = clean_metadata(marked or extract_post(chat))
        if not content:
            self.history.transition(cid, {"drafting"}, "failed",
                                    reason="Hermes returned no complete draft. Regenerate to try again.")
            return
        duplicate = any(old.get("content") == content for old in self.history.all_entries()
                        if old["status"] not in ("failed", "rejected"))
        self.history.transition(cid, {"drafting"}, "drafted", content=content, **describe(content))
        if marked and entry.get("auto") and self.enabled and not duplicate and self.has_credentials(entry["channel"]):
            self.approve(cid)

    def resolve_post(self, entry):
        """Resolve legacy chat-backed posts without replaying generation or publication."""
        status = entry["status"]
        cid = entry["chat_id"]
        if entry.get("content") and status != "drafting":
            return entry
        if status == "failed" and entry.get("reason") not in (
                "Incomplete or failed draft", "Interrupted. Check the channel before retrying."):
            return entry
        try:
            chat = self.engine.store.chat(MARKETING_PROJECT_ID, cid)
        except (ChatError, OSError, ValueError):
            chat = {}
        if status in ("drafting", "drafted") and (
                self.engine.busy(MARKETING_PROJECT_ID, cid) or chat.get("worker_pid")):
            partial = next((m.get("text", "") for m in reversed(chat.get("messages", []))
                            if m.get("role") == "agent" and m.get("live")), "")
            return dict(entry, status="drafting", preview=partial)
        text = entry.get("content") or extract_post(chat)
        if text:
            resolved = dict(entry, content=text, **describe(text))
            if status in ("drafting", "failed"):
                resolved.update(status="drafted", reason="Recovered from the saved answer. Review before approving.")
            return resolved
        if status in ("drafting", "drafted"):
            last = next((m for m in reversed(chat.get("messages", []))
                         if m.get("role") in ("agent", "user")), {})
            output = last.get("text", "") if last.get("role") == "agent" else ""
            if "---POST---" in output and "---END---" not in output.rsplit("---POST---", 1)[1]:
                partial = output.rsplit("---POST---", 1)[1].strip()
                if partial and "(your content here)" not in partial:
                    return dict(entry, status="failed", preview=partial,
                                reason="Incomplete answer. Only the saved portion is shown. Regenerate for review.")
            return dict(entry, status="failed", reason="No complete answer was saved. Regenerate to try again.")
        return dict(entry, reason=entry.get("reason") or "No saved text is available for this post.")

    def article(self, entry):
        post = self.resolve_post(entry)
        if post.get("content"):
            post = dict(post, content=clean_metadata(post["content"]))
        if post["channel"] in media.CHANNELS:
            post = dict(post, media_host=bool(post["channel"] == "devto" and media.hosting()))
        return post

    def change_media(self, cid, previous, fmt, theme, focus, subject="auto"):
        entry = self.history.get_entry(cid)
        if not entry or entry["channel"] not in media.CHANNELS:
            raise ValueError("Media is available only for Dev.to and Indie Hackers articles.")
        post = self.resolve_post(entry)
        if post["status"] not in ("drafted", "approved") or not post.get("content"):
            raise ValueError("Open a finished, unpublished article first.")
        old = entry.get("media")
        if (old or {}).get("id") != previous:
            raise ValueError("Media changed. Reopen the article before editing it.")
        workspace = self._workspace()
        if fmt == "remove" and not old:
            raise ValueError("There is no visual to remove.")
        try:
            # Bound Chrome/encoder usage without locking the scheduler during a model call.
            with FileLock(workspace / "media.lock", blocking=False):
                new = None if fmt == "remove" else media.render(
                    workspace, self.engine, post["content"], fmt, theme, focus, subject)
                try:
                    updated = self.history.transition(cid, {entry["status"]}, "drafted",
                        expected=entry, content=post["content"], media=new, reason="", approved_at=None,
                        **describe(post["content"]))
                except Exception:
                    if new:
                        media.asset_path(workspace, new).unlink(missing_ok=True)
                    raise
                if old:
                    media.asset_path(workspace, old).unlink(missing_ok=True)
                return self.article(updated)
        except BlockingIOError as exc:
            raise ValueError("Another visual is rendering. Try again when it finishes.") from exc
        except OSError as exc:
            raise ValueError("Could not save the visual. Check your local marketing folder.") from exc

    def attachment(self, cid, asset_id):
        entry = self.history.get_entry(cid)
        attached = (entry or {}).get("media")
        if not attached or entry["channel"] not in media.CHANNELS or attached["id"] != asset_id:
            raise ValueError("Media unavailable.")
        return media.asset_path(self._workspace(), attached)

    def reject(self, cid):
        entry = self.history.get_entry(cid)
        if not entry or self.resolve_post(entry)["status"] not in ("drafted", "approved"):
            raise ValueError("This post is unavailable for rejection")
        self.history.transition(cid, {entry["status"]}, "rejected", expected=entry)

    def approve(self, cid, edited="", *, publish_if_connected=True, media_id=None, upload_media=False):
        entry = self.history.get_entry(cid)
        if not entry:
            raise ValueError("Post not found")
        if entry["status"] == "posted":
            return {"ok": True, "posted": True, **entry}
        resolved = self.resolve_post(entry)
        if resolved["status"] not in ("drafted", "approved") or not resolved.get("content"):
            raise ValueError("No finished draft is available for approval")
        content = edited.strip() or resolved["content"]
        channel = entry["channel"]
        attached = entry.get("media")
        if (attached or {}).get("id") != media_id:
            raise ValueError("The attachment changed. Reopen this post and review it before approving.")
        connected = publish_if_connected and self.has_credentials(channel)
        if attached:
            if not self.attachment(cid, media_id).is_file():
                raise ValueError("The attachment is missing. Replace or remove it before approval.")
            if connected and not (channel == "devto" and upload_media and media.hosting()):
                raise ValueError("Approve for manual posting or explicitly connect and authorize media upload.")
        state = "publishing" if connected else "approved"
        reason = "" if connected else "Approved for manual posting."
        updated = self.history.transition(cid, {entry["status"]}, state, expected=entry, content=content,
                                          approved_at=datetime.now(timezone.utc).isoformat(),
                                          pid=os.getpid(), reason=reason, **describe(content))
        if connected:
            attachment = ""
            if attached:
                try:
                    attachment = media.embed(attached, media.upload(self._workspace(), attached))
                except Exception as exc:
                    self.history.transition(cid, {"publishing"}, "approved",
                        reason="Media upload failed. The article was not sent. Check the host before retrying.")
                    raise ValueError("Media upload failed. Article saved in Approved without publishing.") from exc
            try:
                response = publish(channel, content, attachment=attachment) if attachment else publish(channel, content)
            except Exception:
                response = {"error": "No confirmation received"}
            posted = bool(response.get("ok") and (response.get("id") or response.get("url")))
            reason = "" if posted else response.get("error") or "Posting was not confirmed. Check the channel."
            updated = self.history.transition(cid, {"publishing"}, "posted" if posted else "unconfirmed",
                url=response.get("url", "") if posted else "", reason=reason)
        return {"ok": True, "posted": updated["status"] == "posted", **updated}

    def stop(self):
        self.stopped.set()

    def status(self, *, dashboard=False):
        # The chat polling endpoint only needs a recent snapshot. The dashboard
        # needs every approval, including records older than the last 20 drafts.
        entries = self.history.all_entries() if dashboard else self.history.recent(limit=20)
        if dashboard:
            entries = [self.resolve_post(e) for e in entries]
        fields = ("channel", "chat_id", "summary", "status", "hook_type", "time", "url", "approved_at")
        return {
            "enabled": self.enabled,
            "timezone": str(self.tz),
            "next_tasks": self.next_tasks(limit=None),
            "recent_posts": [dict({k: row[k] for k in fields if k in row},
                                  media_format=(row.get("media") or {}).get("format")) for row in entries],
            "channels": list(self.config.get("schedule", {}).keys()),
        }
