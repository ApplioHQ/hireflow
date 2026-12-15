"""Marketing scheduler -- runs content generation on a daily schedule."""
import json
import logging
import threading
from datetime import datetime, timedelta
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

DELEGATE_AUTO = """After writing the content, delegate to {coder} to post it.
DELEGATE: {coder}
REVIEW: no
BRIEF:
## Goal
Post this exact content to {channel}.
## How
1. Save the content to a temp file (e.g. post.md or post.txt)
2. Run the posting script: python posters/{channel}.py --file post.md (add --title if needed)
3. The script reads credentials from credentials.json and posts via the API.
4. Report the result URL back.
## Content
(paste the content from above)
## Constraints
Post exactly as written. Do not edit or summarize."""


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
        self._ensure_brain(workspace)
        self._ensure_project()
        self._sync_memory()

    def has_credentials(self, channel):
        creds_path = Path(__file__).parent / "credentials.json"
        try:
            data = json.loads(creds_path.read_text())
            ch_creds = data.get(channel, {})
            return bool(ch_creds) and all(v and not v.startswith("your-") for v in ch_creds.values())
        except (OSError, ValueError):
            return False

    def _workspace(self):
        return self.engine.store.home / "marketing"

    def _ensure_brain(self, workspace):
        brain_name = self.config.get("brain", "MARKETING_BRAIN.md")
        brain_path = workspace / brain_name
        if not brain_path.exists():
            template = Path(__file__).parent / "brain_template.md"
            workspace.mkdir(parents=True, exist_ok=True)
            if template.exists():
                brain_path.write_text(template.read_text())
            else:
                brain_path.write_text("# Marketing Brain\n\nAdd your brand guidelines here.\n")
        return brain_path

    def _sync_memory(self):
        try:
            mem_path = self.engine.store.memory_path(MARKETING_PROJECT_ID)
            mem_path.parent.mkdir(parents=True, exist_ok=True)
            mem_path.write_text(self.brain())
        except Exception:
            pass

    def brain(self):
        if self._brain_cache is None:
            brain_name = self.config.get("brain", "MARKETING_BRAIN.md")
            brain_path = self._workspace() / brain_name
            try:
                self._brain_cache = brain_path.read_text()
            except OSError:
                self._brain_cache = "(no brain doc found)"
        return self._brain_cache

    def reload_brain(self):
        self._brain_cache = None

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
                self._execute(task["channel"], task.get("auto_post", False))

    def _execute(self, channel, auto_post=False, topic=None, on_chat_created=None):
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

            if auto_post and self.has_credentials(channel):
                delegate = DELEGATE_AUTO.format(coder=self.coder, channel=channel)
            else:
                delegate = DELEGATE_DRAFT

            topic_line = f"TOPIC OVERRIDE: Focus on this topic: {topic}" if topic else ""

            now = datetime.now(self.tz)
            recent_hooks = self.history.recent_hooks(channel, limit=3)
            hooks_text = "\n".join(f"- {h}" for h in recent_hooks) if recent_hooks else "(none tracked yet)"

            prompt = MARKETING_PROMPT.format(
                brain=self.brain(), channel=channel, channel_label=label,
                previous=prev_text, topic_line=topic_line, delegate_instructions=delegate,
                word_min=word_min, word_max=word_max,
                today=now.strftime("%B %d, %Y"), day_of_week=now.strftime("%A"),
                recent_hooks=hooks_text)

            summary = f"{label}: {topic or 'scheduled post'}"
            project = self.engine.store.project(MARKETING_PROJECT_ID)
            cid = self.engine.store.create_chat(project["id"], summary, auto_title=True)
            self.history.add(channel, cid, summary, status="posted" if auto_post else "drafted")
            if on_chat_created:
                on_chat_created(cid)
            self.engine.send(project["id"], cid, prompt, agent="hermes_only")
            log.info("Marketing post created: %s -> chat %s", channel, cid)
            return cid
        except Exception:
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
            mem_path = self.engine.store.memory_path(MARKETING_PROJECT_ID)
            mem_path.parent.mkdir(parents=True, exist_ok=True)
            mem_path.write_text(self.brain())

    def trigger_now(self, channel, topic=None):
        auto_post = False
        for task in self._schedules():
            if task["channel"] == channel:
                auto_post = task.get("auto_post", False)
                break
        result = {}
        ready = threading.Event()
        def on_created(cid):
            result["chat_id"] = cid
            ready.set()
        threading.Thread(target=self._execute, args=(channel, auto_post, topic, on_created), daemon=True).start()
        ready.wait(timeout=10)
        return result.get("chat_id")

    def stop(self):
        self.stopped.set()

    def status(self):
        return {
            "enabled": self.enabled,
            "timezone": str(self.tz),
            "next_tasks": self.next_tasks(),
            "recent_posts": self.history.recent(limit=10),
            "channels": list(self.config.get("schedule", {}).keys()),
        }
