# Agent Router

Run the terminal with `npm run agents` or start the web app with `npm run app` at http://localhost:4747. The Python entry points are `agent_router/cli.py` and `agent_router/app/server.py`. Use Python 3.11+ on macOS. The core CLI and server use the standard library.

## Agent setup

The router looks for `hermes`, `claude` and `codex` on PATH. It also checks the macOS ChatGPT and Codex bundles for Codex. Set `APPLIO_HERMES_BIN`, `APPLIO_CLAUDE_BIN`, or `APPLIO_CHATGPT_BIN` to override individual executables. Authenticate the CLIs locally and run `/doctor` to check availability.

Claude retains unrestricted access through `bypassPermissions`. The controls below govern the router's own Git operations. An unrestricted agent or an interactive shell can run commands independently. Use trusted projects and prompts.

## Work and review

- Add a project with `/project add <folder>` or the web sidebar. Set a check command in project settings. The built-in JavaScript check parses JavaScript files with Node and retries ambiguous .js files as modules. Set a project-specific check for stronger validation.
- Hermes normally answers questions and routes edits to a coder. The web app also offers Hermes only, Auto and direct coder modes. An image can go directly to a coder. Project edits are serialized. A failed check gets one repair attempt.
- Hermes routes and writes optional reports in a refreshed working copy. This limits accidental changes and does not provide operating-system isolation. Reports are off by default.
- Claude and Codex edit the project directly. If review was requested, the other coder must end with a standalone `APPROVED` and leave the checked files unchanged. A failed review, missing reviewer or reviewer edit stops publication.
- Agents receive project notes and saved decisions. Follow-ups resume their sessions when possible.

## Activity and replies

Open **Activity** in the web sidebar or press Cmd/Ctrl+Shift+A. Filter by project and search titles, agent names or short previews. Active includes running and queued tasks. Needs attention shows failures from the latest turn. Stopped tasks stay in Recent.

- Bookmark or pin an agent reply to find it in Saved. Open a saved reply or a copied message link to jump to the original text. Bookmarks, pins and read counts live in this browser.
- Archive hides a conversation from the sidebar. Restore it from Archived or reply to bring it back. Running tasks cannot be archived.
- In a runnable code block, **Edit** opens a temporary copy. **Run edit** runs that copy in the selected project. **Discard** restores the original. Switching chats or reloading clears temporary edits and command output.
- **Ask about error** appends the command and output to your local draft. Review it for private information before sending. Agent permissions and automatic Git checks are independent of these controls.

## Automatic Git updates

`auto_commit = true` is enabled. The router asks the coder for a final line such as `FILES: ["src/example.js"]`. Automatic updates require a passing configured check, matching files and any requested approval. Agent paths must have been clean when the job began. The router blocks common credential paths, symlinks, unexpected edits, active merges and rebases, detached HEAD, and missing or out-of-sync origin branches.

The router builds a candidate tree in a temporary index, commits only the named paths, then verifies the commit parent and tree. It pushes that commit to the same branch without force and checks the remote result. Unrelated staged work stays staged. Git hooks still run. Concurrent changes to the same files can be indistinguishable from agent edits, so avoid editing those files during a task.

A blocked update leaves edits for inspection. A rejected push can leave a local commit. Use `git status` and inspect the commit before deciding how to proceed. Deployment commands require a confirmed push and a clean, unchanged project. A push alone does not confirm deployment.

## Terminal and web app

- Use Ctrl+P for projects, Shift+Tab to change agents, `@claude` or `@chatgpt` for a single request and `@path` for an attachment.
- Drag files into the terminal, use Ctrl+V for clipboard images or type `/attach <path>`.
- Use `!command` for shell commands and `#note` to add a project note. Press Escape to stop, Ctrl+R for history or `?` for shortcuts.
- Use `/cost` for totals by project and agent or `/cost chat` for the current chat. Totals include reported usage for naming and retries. Missing cost and token fields are unavailable. Older chats may have no structured usage data.
- The web app includes project settings, chat search, a terminal, a changes panel, memory and a marketing dashboard. It listens on loopback.

## Browser tools

Use Node 20+ and Chrome or Chromium. From the repository root run `npm ci --prefix agent_router/browser_tools --ignore-scripts`. Set `CHROME_BIN` for custom browser locations. Browser actions run against the supplied URLs in a fresh headless session. Use test environments for interactions.

The web composer supports `/screenshot URL`, `/diff BEFORE_URL AFTER_URL` and flows such as

```text
/test-flow http://localhost:3000 [{"action":"type","selector":"#search","text":"sample"},{"action":"click","selector":"#submit"},{"action":"wait","selector":"#results"}]
```

Flows share one tab, capture each step, and stop on the first failure. They also support navigate, screenshot, and timed waits. The diff shows side-by-side, slider and changed-pixel views for equal-sized PNGs.

## Marketing

The web server starts the scheduler when enabled in config.toml. All supplied channels default to drafts. Approval can publish to a connected channel. Leave `auto_post` off for manual review. Publishing uses local `marketing/credentials.json` and optional platform dependencies such as python-substack. Indie Hackers uses manual posting.

The **Drafts** tab lists work in progress and finished drafts. **Approved** includes manual approvals, confirmed publications and pending or unconfirmed publication attempts. **Failed** shows empty or interrupted attempts. Its retry button creates a fresh draft with automatic publishing disabled. **Rejected** keeps discarded posts separate. Older post text is read from saved chat replies when available. Unmarked replies require manual review.

The scheduler records the draft opening, a short excerpt, a heuristic hook category, and approval edits. It only records a post as published after receiving a success response with an ID or URL. Check the destination for unconfirmed posts before attempting any manual retry.

At startup and before drafting, the scheduler merges new guide sections into the workspace and refreshes unchanged sections from its saved template baseline. It preserves custom sections and backs up the previous guide before replacing it.

### Article media

Open a finished **Dev.to** or **Indie Hackers** article in Marketing. Under **Create media with Hermes**, choose a PNG, an eight-second looping GIF or an eight-second silent MP4. Select Paper or Midnight, optionally pick the illustration and enter a focus, then click **Generate**. Hermes suggests a headline and an illustration for the saved article. The local renderer draws the artwork and typesets the text. A PNG may include a short sentence verified against the article. Motion formats show three successive captions. Use **Replace media** to apply the new design to an existing attachment. This runs a separate model turn on demand. Scheduled generation and other channels are unchanged.

Every article export uses [Applio’s logo](marketing/applio-mark.png), a copy of the homepage’s transparent `logo-mark.png`. The renderer draws it after the paper texture on each frame. It keeps the white mark on Midnight and uses the same silhouette in dark ink on Paper. When the homepage logo changes, update this bundled copy too.

- Install the browser tools with `npm ci --prefix agent_router/browser_tools --ignore-scripts` from the repository root. Rendering uses local Chrome and Node. Motion formats also require FFmpeg on PATH with GIF and libx264 support.
- One visual is stored per article under the agent workspace's `marketing/media/` folder. Review the claims in the graphic. Download the file and copy its alt text from the viewer. Replacing or removing media on a previously approved article returns it to Drafts for review. Download the old visual first if you want to keep it.
- Indie Hackers uses manual posting. Dev.to articles with media also default to manual posting when no host is connected. Approval keeps the article and file together in Approved. Copy the article and attach the downloaded file in the destination editor.
- For optional direct Dev.to publication, configure the `cloudinary` fields shown in `marketing/credentials.example.json` in the local ignored credentials file alongside the Dev.to API key. After explicit confirmation, the app [uploads the file to Cloudinary](https://cloudinary.com/documentation/upload_images) where it is publicly accessible. It adds a [Markdown image or video link](https://dev.to/p/editor_guide) to the article body. An upload may remain public even if posting fails. Removing a local file does not delete hosted copies.

## Data and recovery

The default workspace is `~/.applio-agents/`. Set `APPLIO_AGENTS_HOME` to a separate directory outside project folders to change it. Writes use local file locks and atomic replacement. Each stream retains the latest 128,000 characters, with periodic checkpoints. Reopening a chat after the worker exits marks unfinished work interrupted. Review any local edits before retrying. Interrupted tasks and uncertain publishing requests are never replayed automatically.

## Tests

Run `python3 -B -m unittest discover -s agent_router` from the repository root. Tests use temporary projects, fake agents, local Git remotes, mocked publishers and loopback servers. Browser tests require the optional dependencies and Chrome.

The Hermes portraits in `app/static/nous-girl*.png` come from the [Hermes Agent desktop assets](https://github.com/NousResearch/hermes-agent/tree/bf0203a794/apps/desktop/public) by Nous Research. See the [MIT license](app/static/nous-girl.LICENSE).
