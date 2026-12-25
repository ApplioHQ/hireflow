# Applio Dashboard + Onboarding Redesign -- Handoff

## What changed and why

Users weren't engaging with Applio's features. Root cause analysis identified three problems:

1. **Dashboard** showed features as generic link cards with no inline previews -- users had no reason to click
2. **Onboarding** dropped users into a blank form instead of demonstrating value first
3. **Nudge engine** only worked for returning users, not new ones

All three are addressed in this change set. Nothing has been committed or pushed yet.

---

## Modified files

### js/dashboard.js
Complete rewrite of the dashboard rendering logic.

- `renderHeroes()` -- 3 hero cards with inline visual previews:
  - ATS Score: animated SVG ring showing 72/100
  - Interview Prep: sample question with 4-star rating UI
  - Cover Letter: snippet preview with "Generate one" CTA
- `wireTryIt()` -- inline "paste a job description" textarea on dashboard that stores JD to `localStorage('hf_pending_jd')` and redirects to autopilot
- `renderActions()` / `renderPresence()` -- reorganized tool grid (Resume Builder, Job Tracker, Skill Gap Coach, Letter Writer, Brag Doc, First 90 Days, Salary Insights, Career Coach, Personal Site, LinkedIn Optimizer)
- `renderWinRitual()` -- 8-week habit strip (GitHub contribution style) for win streaks
- `polishWin()` -- AI-polish logged wins into resume-ready bullets
- Full nudge engine with heuristics: follow-ups, interview prep, resume gaps, weekly goals, win streaks

### dashboard.html
Complete HTML restructure with new sections:
- `dash-tryit` -- inline Autopilot textarea
- `dash-heroes` -- 3 hero feature cards with previews
- `dash-nudges` -- contextual nudge cards
- `dash-actions` -- tool grid
- `dash-presence` -- online presence tools
- Sidebar: career profile form + win journal

### js/onboarding.js
Redesigned 4-screen full-screen overlay (was 3 screens):
- **Screen 0 (s0)**: "Where are you in your search?" -- status selector (exploring, actively applying, interviewing, negotiating)
- **Screen 1 (s1)**: Profile -- target role, seniority, location
- **Screen 2 (s2)**: "Paste a job description" -- value-first step that stores JD to `localStorage('hf_pending_jd')` so autopilot auto-fills it after onboarding
- **Screen 3 (s3)**: Template picker -- 31 resume templates

Background changed from CSS animated orbs to WebGL2 ASCII Fluid Field effect (canvas-based).

Key implementation details:
- `asciiFieldInstance` variable tracks the WebGL instance
- ASCII field initialized after overlay is appended to DOM
- Cleanup in `finish()`: destroys the WebGL instance
- Colors: `['#6d4dfc', '#8370ff', '#c4b5fd']` (purple palette matching Applio brand)
- Options: `cell: 10, wander: true, sweep: true`
- Reduced-motion: CSS animation references cleaned up

### js/ascii-field.js (NEW -- ~300 lines)
Vanilla JS port of `@reacthive/ascii-field` React component from 21st.dev.

- WebGL2 shaders preserved exactly from original (VERT, COPY, BLUR, PAINT, FRAG)
- React hooks replaced with plain DOM/event listeners
- Exposed as `window.AsciiField(canvas, opts)` returning `{destroy}` for cleanup
- Options: `colors` (3 hex), `characters` (density ramp), `cell` (size), `wander` (bool), `sweep` (bool), `font`
- Handles: ResizeObserver, IntersectionObserver (pause off-screen), pointer tracking, idle wandering cursor
- Falls back gracefully if WebGL2 or `EXT_color_buffer_float` unavailable
- Uses Lusion's ScreenPaint trail technique (quarter-size paint texture with blur feedback loop)

### editor.html
Added `<script src="js/ascii-field.js?v=20261224"></script>` before `onboarding.js` so the ASCII field is available when onboarding initializes.

### js/autopilot.js
Added auto-fill from localStorage at startup:
```javascript
var pendingJD = localStorage.getItem('hf_pending_jd');
if (pendingJD && els.jd && !els.jd.value.trim()) {
  els.jd.value = pendingJD;
  localStorage.removeItem('hf_pending_jd');
}
```
This connects the dashboard try-it and onboarding JD paste flows to autopilot.

### sw.js
`CACHE_VERSION` bumped from `'applio-v10'` to `'applio-v11'` to bust stale caches.

---

## Untracked files (not part of this change set)

- `accessibility-changes.md` -- notes from earlier accessibility audit
- `mockups/` -- mockup screenshots from earlier design work

---

## Data flow

```
Dashboard try-it textarea
        |
        v
localStorage('hf_pending_jd') <-- Onboarding screen s2 (paste JD)
        |
        v
Autopilot page auto-fills JD textarea on load
        |
        v
localStorage.removeItem('hf_pending_jd')
```

## User state management

All state is localStorage-based:
- `hf_token` -- auth token
- `hf_onboarded` -- set to `'1'` when onboarding completes
- `hf_onboard_new` -- forces re-onboarding when set
- `hf_pending_jd` -- temporary JD storage for cross-page handoff
- `hf_profile` -- JSON object with targetRole, seniority, location, weeklyGoal, achievements, searchStatus

---

## Testing commands

To trigger onboarding in browser console:
```javascript
localStorage.removeItem('hf_onboarded');
localStorage.setItem('hf_onboard_new', '1');
location.reload();
```

To reset all state:
```javascript
localStorage.clear();
location.reload();
```

To test dashboard directly (skip onboarding):
```javascript
localStorage.setItem('hf_onboarded', '1');
location.reload();
```

Dev server config is in `.claude/launch.json` as `"applio-static"` on port 4318.

---

## What has NOT been done

- [ ] Not committed or pushed -- all changes are local working tree only
- [ ] No production deploy
- [ ] No worker changes in this batch
- [ ] `accessibility-changes.md` and `mockups/` are unrelated to this change set

---

## Architecture notes

- Vanilla HTML/CSS/JS -- no build step, no frameworks
- Cloudflare Worker backend at `worker/worker.js` with KV storage
- Auto-deploys via GitHub Pages on push to main
- CORS errors on localhost are expected (Worker is origin-locked to appliohq.com)
- Service worker caching with `CACHE_VERSION`-based invalidation
- Cache-busting query strings on script tags (`?v=20261224`)

---

## Git status at handoff

```
 M dashboard.html
 M editor.html
 M js/autopilot.js
 M js/dashboard.js
 M js/onboarding.js
 M sw.js
?? accessibility-changes.md
?? js/ascii-field.js
?? mockups/
```

All 6 modified files and 1 new file (`js/ascii-field.js`) are part of this change set.
