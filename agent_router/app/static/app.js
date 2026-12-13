"use strict";

const $ = (sel) => document.querySelector(sel);
const NAMES = { claude: "Claude", hermes: "Hermes", chatgpt: "ChatGPT", auto: "Auto" };
const BADGES = {
  claude: `<svg viewBox="0 0 16 16" width="14" height="14" fill="#fff"><path fill-rule="evenodd" d="M9.218 2h2.402L16 12.987h-2.402zM4.379 2h2.512l4.38 10.987H8.82l-.895-2.308h-4.58l-.896 2.307H0L4.38 2.001zm2.755 6.64L5.635 4.777 4.137 8.64z"/></svg>`,
  hermes: `<img src="https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/hermesagent.png" width="18" height="18" alt="" style="display:block;border-radius:3px">`,
  chatgpt: `<svg viewBox="0 0 16 16" width="14" height="14" fill="#fff"><path d="M14.949 6.547a3.94 3.94 0 0 0-.348-3.273 4.11 4.11 0 0 0-4.4-1.934A4.1 4.1 0 0 0 8.423.2 4.15 4.15 0 0 0 6.305.086a4.1 4.1 0 0 0-1.891.948 4.04 4.04 0 0 0-1.158 1.753 4.1 4.1 0 0 0-1.563.679A4 4 0 0 0 .554 4.72a3.99 3.99 0 0 0 .502 4.731 3.94 3.94 0 0 0 .346 3.274 4.11 4.11 0 0 0 4.402 1.933c.382.425.852.764 1.377.995.526.231 1.095.35 1.67.346 1.78.002 3.358-1.132 3.901-2.804a4.1 4.1 0 0 0 1.563-.68 4 4 0 0 0 1.14-1.253 3.99 3.99 0 0 0-.506-4.716m-6.097 8.406a3.05 3.05 0 0 1-1.945-.694l.096-.054 3.23-1.838a.53.53 0 0 0 .265-.455v-4.49l1.366.778q.02.011.025.035v3.722c-.003 1.653-1.361 2.992-3.037 2.996m-6.53-2.75a2.95 2.95 0 0 1-.36-2.01l.095.057L5.29 12.09a.53.53 0 0 0 .527 0l3.949-2.246v1.555a.05.05 0 0 1-.022.041L6.473 13.3c-1.454.826-3.311.335-4.15-1.098m-.85-6.94A3.02 3.02 0 0 1 3.07 3.949v3.785a.51.51 0 0 0 .262.451l3.93 2.237-1.366.779a.05.05 0 0 1-.048 0L2.585 9.342a2.98 2.98 0 0 1-1.113-4.094zm11.216 2.571L8.747 5.576l1.362-.776a.05.05 0 0 1 .048 0l3.265 1.86a3 3 0 0 1 1.173 1.207 2.96 2.96 0 0 1-.27 3.2 3.05 3.05 0 0 1-1.36.997V8.279a.52.52 0 0 0-.276-.445m1.36-2.015-.097-.057-3.226-1.855a.53.53 0 0 0-.53 0L6.249 6.153V4.598a.04.04 0 0 1 .019-.04L9.533 2.7a3.07 3.07 0 0 1 3.257.139c.474.325.843.778 1.066 1.303.223.526.289 1.103.191 1.664zM5.503 8.575 4.139 7.8a.05.05 0 0 1-.026-.037V4.049c0-.57.166-1.127.476-1.607s.752-.864 1.275-1.105a3.08 3.08 0 0 1 3.234.41l-.096.054-3.23 1.838a.53.53 0 0 0-.265.455zm.742-1.577 1.758-1 1.762 1v2l-1.755 1-1.762-1z"/></svg>`,
};
const AVATARS = {
  claude: `<svg viewBox="0 0 16 16" width="16" height="16" fill="#fff"><path fill-rule="evenodd" d="M9.218 2h2.402L16 12.987h-2.402zM4.379 2h2.512l4.38 10.987H8.82l-.895-2.308h-4.58l-.896 2.307H0L4.38 2.001zm2.755 6.64L5.635 4.777 4.137 8.64z"/></svg>`,
  hermes: `<img src="https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/hermesagent.png" width="28" height="28" alt="" style="display:block;border-radius:50%">`,
  chatgpt: `<svg viewBox="0 0 16 16" width="16" height="16" fill="#fff"><path d="M14.949 6.547a3.94 3.94 0 0 0-.348-3.273 4.11 4.11 0 0 0-4.4-1.934A4.1 4.1 0 0 0 8.423.2 4.15 4.15 0 0 0 6.305.086a4.1 4.1 0 0 0-1.891.948 4.04 4.04 0 0 0-1.158 1.753 4.1 4.1 0 0 0-1.563.679A4 4 0 0 0 .554 4.72a3.99 3.99 0 0 0 .502 4.731 3.94 3.94 0 0 0 .346 3.274 4.11 4.11 0 0 0 4.402 1.933c.382.425.852.764 1.377.995.526.231 1.095.35 1.67.346 1.78.002 3.358-1.132 3.901-2.804a4.1 4.1 0 0 0 1.563-.68 4 4 0 0 0 1.14-1.253 3.99 3.99 0 0 0-.506-4.716m-6.097 8.406a3.05 3.05 0 0 1-1.945-.694l.096-.054 3.23-1.838a.53.53 0 0 0 .265-.455v-4.49l1.366.778q.02.011.025.035v3.722c-.003 1.653-1.361 2.992-3.037 2.996m-6.53-2.75a2.95 2.95 0 0 1-.36-2.01l.095.057L5.29 12.09a.53.53 0 0 0 .527 0l3.949-2.246v1.555a.05.05 0 0 1-.022.041L6.473 13.3c-1.454.826-3.311.335-4.15-1.098m-.85-6.94A3.02 3.02 0 0 1 3.07 3.949v3.785a.51.51 0 0 0 .262.451l3.93 2.237-1.366.779a.05.05 0 0 1-.048 0L2.585 9.342a2.98 2.98 0 0 1-1.113-4.094zm11.216 2.571L8.747 5.576l1.362-.776a.05.05 0 0 1 .048 0l3.265 1.86a3 3 0 0 1 1.173 1.207 2.96 2.96 0 0 1-.27 3.2 3.05 3.05 0 0 1-1.36.997V8.279a.52.52 0 0 0-.276-.445m1.36-2.015-.097-.057-3.226-1.855a.53.53 0 0 0-.53 0L6.249 6.153V4.598a.04.04 0 0 1 .019-.04L9.533 2.7a3.07 3.07 0 0 1 3.257.139c.474.325.843.778 1.066 1.303.223.526.289 1.103.191 1.664zM5.503 8.575 4.139 7.8a.05.05 0 0 1-.026-.037V4.049c0-.57.166-1.127.476-1.607s.752-.864 1.275-1.105a3.08 3.08 0 0 1 3.234.41l-.096.054-3.23 1.838a.53.53 0 0 0-.265.455zm.742-1.577 1.758-1 1.762 1v2l-1.755 1-1.762-1z"/></svg>`,
};
const nameOf = (agent) => String(agent).split("+").map((a) => NAMES[a] || a).join(" + ");

let state = { projects: [], agents: [], coders: [], orchestrator: "hermes", running: [], unavailable: {} };
let chat = null;
let pickedAgent = "";
let lastStateKey = "";
let lastChatKey = "";
let pollTimer = null;
let installPrompt = null;
let collapsed = {};
let searchResults = null;
let attachments = [];  // {id, name, size, path, url, uploading, error}
const MAX_FILE = 25 * 1024 * 1024;
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
try { collapsed = JSON.parse(localStorage.getItem("collapsed") || "{}"); } catch { collapsed = {}; }
let appMode = "agents";
try { appMode = localStorage.getItem("appMode") || "agents"; } catch {}
let marketingStatus = null;

// ---- helpers ----

function esc(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function api(path, body) {
  const opts = body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Agents": "1" },
    body: JSON.stringify(body),
  };
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new Error("Can't reach the app server. Start it with: npm run app");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}

function route() {
  const [, pid = "", cid = ""] = location.hash.split("/").map(decodeURIComponent);
  return { pid, cid };
}

function go(pid, cid) {
  location.hash = cid ? `#/${encodeURIComponent(pid)}/${encodeURIComponent(cid)}` : pid ? `#/${encodeURIComponent(pid)}` : "";
  $(".app").classList.remove("nav-open");
}

function project(pid) {
  return state.projects.find((p) => p.id === pid);
}

function currentProject() {
  const { pid } = route();
  if (!pid && appMode === "marketing") return project("__marketing__") || null;
  return project(pid) || state.projects[0] || null;
}

function chatSummary(pid, cid) {
  const p = project(pid);
  return p && p.chats.find((c) => c.id === cid);
}

function chatStatus(pid, cid) {
  const c = chatSummary(pid, cid);
  return c ? c.status : "idle";
}

function isBusy(pid, cid) {
  return ["running", "queued"].includes(chatStatus(pid, cid));
}

function defaultCoder(p) {
  const coders = ((p && p.coders) || state.coders).filter((c) => state.coders.includes(c));
  return coders.find((c) => !state.unavailable[c]) || coders[0] || "claude";
}

function ago(iso) {
  const secs = (Date.now() - new Date(iso).getTime()) / 1000;
  if (secs < 60) return "now";
  if (secs < 3600) return `${Math.floor(secs / 60)}m`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h`;
  return `${Math.floor(secs / 86400)}d`;
}

function dateGroup(iso) {
  const d = new Date(iso);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today - 86400000);
  const weekAgo = new Date(today - 6 * 86400000);
  if (d >= today) return "Today";
  if (d >= yesterday) return "Yesterday";
  if (d >= weekAgo) return "This week";
  if (d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear()) return "This month";
  return d.toLocaleDateString(undefined, { month: "short", year: "numeric" });
}

// ---- agent text ----

function inline(text) {
  return esc(text)
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "<em>$1</em>")
    .replace(/~~([^~\n]+)~~/g, "<del>$1</del>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}

function hideCodexDiagnostics(text, agent) {
  if (agent !== "chatgpt") return text;
  return text.split("\n").filter((line) =>
    !/^\d{4}-\d\d-\d\dT\S+\s+WARN\s+codex_(?:skills|app_server_protocol)::/.test(line)
  ).join("\n").trim();
}

// syntax highlighting keywords by language
const KEYWORDS = {
  js: /\b(const|let|var|function|return|if|else|for|while|class|import|export|from|default|new|this|async|await|try|catch|throw|typeof|instanceof|of|in|switch|case|break|continue|null|undefined|true|false)\b/g,
  py: /\b(def|class|return|if|elif|else|for|while|import|from|as|with|try|except|raise|yield|async|await|lambda|not|and|or|is|in|None|True|False|self|print)\b/g,
  sh: /\b(if|then|else|fi|for|do|done|while|case|esac|function|return|exit|echo|cd|ls|grep|sed|awk|cat|mkdir|rm|cp|mv|export|source)\b/g,
  css: /\b(color|background|display|flex|grid|margin|padding|border|width|height|font|position|top|left|right|bottom|z-index|overflow|opacity|transition|transform|animation)\b/g,
  html: /(&lt;\/?)([\w-]+)/g,
};

function detectLang(code, hint) {
  if (hint && ["js","javascript","jsx","ts","tsx"].some(l => hint.includes(l))) return "js";
  if (hint && ["py","python"].some(l => hint.includes(l))) return "py";
  if (hint && ["sh","bash","zsh","shell"].some(l => hint.includes(l))) return "sh";
  if (hint && ["css","scss","sass"].some(l => hint.includes(l))) return "css";
  if (hint && ["html","htm","xml","svg"].some(l => hint.includes(l))) return "html";
  if (/\b(const|let|var|=>|function\s)\b/.test(code)) return "js";
  if (/\b(def |import |class .*:)/.test(code)) return "py";
  if (/^\s*(#!\/|if \[|echo |cd |export )/.test(code)) return "sh";
  return "";
}

function stripHtmlTags(text) {
  return text
    .replace(/<span\s+class="[^"]*">/g, "")
    .replace(/<\/span>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/"hl-\w+">/g, "")
    .replace(/"hl-\w+"/g, "")
    .replace(/\bhl-\w+/g, "");
}

function highlightCode(text, lang) {
  let html = esc(text);
  if (lang === "html") {
    return html.replace(KEYWORDS.html, '$1<span class="hl-tag">$2</span>');
  }
  const parts = [];
  const tokenRe = /(["'`])(?:(?!\1).)*?\1|\/\/.*|#(?!!).*$/gm;
  let last = 0;
  for (const m of html.matchAll(tokenRe)) {
    if (m.index > last) parts.push({ type: "code", text: html.slice(last, m.index) });
    parts.push({ type: /^["'`]/.test(m[0]) ? "str" : "cmt", text: m[0] });
    last = m.index + m[0].length;
  }
  if (last < html.length) parts.push({ type: "code", text: html.slice(last) });
  const kwRe = KEYWORDS[lang];
  return parts.map((p) => {
    if (p.type === "str") return `<span class="hl-str">${p.text}</span>`;
    if (p.type === "cmt") return `<span class="hl-cmt">${p.text}</span>`;
    return kwRe ? p.text.replace(kwRe, '<span class="hl-kw">$&</span>') : p.text;
  }).join("");
}

let codeBlockId = 0;

function renderAgentText(text) {
  const out = [];
  let para = [];
  let code = null;
  let codeLang = "";
  let tools = [];
  const flush = () => {
    const joined = para.join("\n").trim();
    if (joined) out.push(`<p>${inline(joined)}</p>`);
    para = [];
  };
  const flushTools = () => {
    if (!tools.length) return;
    const id = `tools-${++codeBlockId}`;
    const count = tools.length;
    out.push(`<details class="tool-group"><summary class="tool-summary">${count} tool call${count > 1 ? "s" : ""}</summary><div class="tool-list">${tools.join("")}</div></details>`);
    tools = [];
  };
  const allLines = text.split("\n");
  for (let lineIdx = 0; lineIdx < allLines.length; lineIdx++) {
    const line = allLines[lineIdx];
    // ---- markdown table detection ----
    if (code === null && line.match(/^\|.+\|$/) && allLines[lineIdx + 1]?.match(/^\|[\s:|-]+\|$/)) {
      flush(); flushTools();
      const tableLines = [];
      while (lineIdx < allLines.length && allLines[lineIdx].match(/^\|.+\|$/)) {
        tableLines.push(allLines[lineIdx]);
        lineIdx++;
      }
      lineIdx--;
      if (tableLines.length >= 2) {
        const headerCells = tableLines[0].split("|").slice(1, -1).map((c) => `<th>${inline(c.trim())}</th>`).join("");
        const rows = tableLines.slice(2).map((r) => {
          const cells = r.split("|").slice(1, -1).map((c) => `<td>${inline(c.trim())}</td>`).join("");
          return `<tr>${cells}</tr>`;
        }).join("");
        out.push(`<div class="table-wrap"><table class="agent-table"><thead><tr>${headerCells}</tr></thead><tbody>${rows}</tbody></table></div>`);
      }
      continue;
    }
    if (code !== null) {
      if (line.trim().startsWith("```")) {
        const id = `code-${++codeBlockId}`;
        const raw = stripHtmlTags(code.join("\n"));
        const lang = detectLang(raw, codeLang);
        const highlighted = highlightCode(raw, lang);
        const runnable = ["python", "py", "sh", "bash", "shell", "zsh"].includes((codeLang || lang).toLowerCase());
        const runBtn = runnable ? `<button type="button" class="run-btn" data-run="${id}" data-lang="${esc(codeLang || lang)}">Run</button>` : "";
        const lines = highlighted.split("\n");
        const numbered = lines.length > 3 ? lines.map((l, i) => `<span class="code-line"><span class="line-num">${i + 1}</span>${l}</span>`).join("\n") : highlighted;
        out.push(`<div class="code-block"><div class="code-head"><span class="code-lang">${esc(codeLang || lang)}</span>${runBtn}<button type="button" class="copy-btn" data-copy="${id}">Copy</button></div><pre id="${id}"><code>${numbered}</code></pre></div>`);
        code = null;
        continue;
      }
      code.push(line);
      continue;
    }
    const fenceMatch = line.trim().match(/^```(\w*)/);
    if (fenceMatch) { flush(); flushTools(); code = []; codeLang = fenceMatch[1] || ""; continue; }
    if (/^\W*(DELEGATE|REVIEW|TITLE|BLOCKED):/.test(line)) continue;
    const tool = line.match(/^> ([A-Z]\w+|[a-z]+_[a-z_]+)\s*(.*)$/);
    if (tool) {
      flush();
      tools.push(`<div class="tool"><span class="tool-name">${esc(tool[1])}</span><span class="tool-arg" title="${esc(tool[2])}">${esc(tool[2])}</span></div>`);
      continue;
    }
    if (!line.trim()) {
      if (!tools.length) { flush(); }
      continue;
    }
    if (tools.length) flushTools();
    const meta = line.match(/^\[(cost \$[\d.]+|\d+ tokens|stopped by user)\]$/);
    if (meta) { flush(); out.push(`<div class="meta-line">${esc(meta[1])}</div>`); continue; }
    if (/^-{3,}$|^\*{3,}$|^_{3,}$/.test(line.trim())) { flush(); out.push(`<hr class="agent-hr">`); continue; }
    if (line.match(/^>\s+/)) { flush(); out.push(`<blockquote class="agent-quote">${inline(line.replace(/^>\s+/, ""))}</blockquote>`); continue; }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) { flush(); const tag = `h${heading[1].length + 2}`; out.push(`<${tag} class="agent-heading">${inline(heading[2])}</${tag}>`); continue; }
    if (line.match(/^\s*[-*]\s+/)) {
      flush();
      out.push(`<p class="list-item">${inline(line.replace(/^\s*[-*]\s+/, ""))}</p>`);
      continue;
    }
    if (line.match(/^\s*\d+[.)]\s+/)) {
      flush();
      out.push(`<p class="list-item numbered">${inline(line.replace(/^\s*\d+[.)]\s+/, ""))}</p>`);
      continue;
    }
    para.push(line);
  }
  if (code !== null) out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
  flush();
  flushTools();
  return out.join("");
}

// ---- sidebar ----

function renderSidebar() {
  const { pid, cid } = route();
  const nav = $("#projects");
  if (searchResults) {
    const q = $("#search").value.trim().toLowerCase();
    const hl = (text) => {
      if (!q) return esc(text);
      const escaped = esc(text);
      const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi");
      return escaped.replace(re, `<mark>$1</mark>`);
    };
    nav.innerHTML = searchResults.length ? searchResults.map((r) => `
      <button type="button" class="task" data-open="${esc(r.project)}|${esc(r.chat)}">
        <span class="task-text"><span class="task-title">${hl(r.title)}</span>
        <span class="task-meta">${esc(project(r.project)?.name || r.project)} - ${hl(r.snippet)}</span></span>
      </button>`).join("") : `<div class="list-label">No matches</div>`;
    return;
  }
  const strip = "";
  const pinned = [];
  for (const p of state.projects) {
    for (const c of p.chats) {
      if (c.pinned) pinned.push({ ...c, projectId: p.id, projectName: p.name });
    }
  }
  let pinnedOrder = [];
  try { pinnedOrder = JSON.parse(localStorage.getItem("pinnedOrder") || "[]"); } catch {}
  if (pinnedOrder.length) {
    pinned.sort((a, b) => {
      const ai = pinnedOrder.indexOf(`${a.projectId}|${a.id}`);
      const bi = pinnedOrder.indexOf(`${b.projectId}|${b.id}`);
      if (ai === -1 && bi === -1) return 0;
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });
  }
  const pinnedHtml = pinned.length ? `<div class="pinned-section"><div class="list-label">Pinned</div>${pinned.map((c) => `
    <div class="task-row" draggable="true">
      <button type="button" class="task${c.projectId === pid && c.id === cid ? " active" : ""}" data-open="${esc(c.projectId)}|${esc(c.id)}">
        <span class="dot ${esc(c.status === "idle" ? (c.failed ? "blocked" : "done") : c.status)}"></span>
        <span class="task-text"><span class="task-title">&#9733; ${esc(c.title)}</span>
        <span class="task-meta">${esc(c.projectName)} - ${esc(ago(c.updated))}</span></span>
      </button>
    </div>`).join("")}</div>` : "";
  const active = pid || state.projects[0]?.id;
  const multiBar = multiSelectMode ? `<div class="multi-bar"><button type="button" class="btn small bad-text" id="delete-selected">Delete selected (${selectedChats.size})</button><button type="button" class="btn small" id="cancel-multi">Cancel</button></div>` : "";
  const filteredProjects = state.projects.filter((p) => p.id !== "__marketing__");
  nav.innerHTML = strip + pinnedHtml + multiBar + filteredProjects.map((p) => {
    const open = !collapsed[p.id];
    let lastGroup = "";
    const chats = open ? p.chats.slice(0, 40).map((c) => {
      const group = dateGroup(c.updated);
      const groupHtml = group !== lastGroup ? `<div class="list-label date-group">${esc(group)}</div>` : "";
      lastGroup = group;
      return groupHtml + `
      <div class="task-row">
        <button type="button" class="task${p.id === pid && c.id === cid ? " active" : ""}${multiSelectMode && selectedChats.has(`${p.id}|${c.id}`) ? " selected" : ""}" data-open="${esc(p.id)}|${esc(c.id)}">
          ${multiSelectMode ? `<span class="multi-check">${selectedChats.has(`${p.id}|${c.id}`) ? "&#9745;" : "&#9744;"}</span>` : `<span class="dot ${esc(c.status === "idle" ? (c.failed ? "blocked" : "done") : c.status)}"></span>`}
          <span class="task-text"><span class="task-title">${c.pinned ? "&#9733; " : ""}${esc(c.title)}</span>
          <span class="task-meta">${esc(ago(c.updated))}${c.msg_count ? ` - ${c.msg_count} msg` : ""}${c.status !== "idle" ? " - " + esc(c.status) : ""}</span></span>
        </button>
        <button type="button" class="row-delete" data-delete="${esc(p.id)}|${esc(c.id)}" title="Delete chat" aria-label="Delete ${esc(c.title)}">&times;</button>
      </div>`;}).join("") : "";
    return `<div class="project${p.id === active ? " current" : ""}">
      <div class="project-row">
        <button type="button" class="project-name" data-toggle="${esc(p.id)}" title="${esc(p.path)}">
          <span class="chev">${open ? "&#9662;" : "&#9656;"}</span>${esc(p.name)}${p.exists ? "" : " (missing)"}
        </button>
        <button type="button" class="icon-btn small project-action" data-new="${esc(p.id)}" aria-label="New chat in ${esc(p.name)}" title="New chat">+</button>
      </div>
      ${open ? (chats || `<div class="empty-chats">No chats yet</div>`) : ""}
    </div>`;
  }).join("") || `<div class="list-label">Add a project folder to start.</div>`;
  requestAnimationFrame(() => {
    const active = nav.querySelector(".task.active");
    if (active) active.scrollIntoView({ block: "nearest" });
  });
}

// ---- header ----

function renderHead() {
  const { pid, cid } = route();
  const p = project(pid);
  const menu = `<button type="button" class="icon-btn menu-btn" id="menu-btn" aria-label="Chats">
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>`;
  const navBtns = `<div class="topbar-left">${menu}<button type="button" class="icon-btn topbar-nav" id="nav-back" title="Back" onclick="history.back()"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg></button><button type="button" class="icon-btn topbar-nav" id="nav-fwd" title="Forward" onclick="history.forward()"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg></button></div>`;
  const mktBtn = `<button type="button" class="icon-btn" id="topbar-mkt-btn" title="Marketing"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 20V10M6 20V4M18 20v-4"/></svg></button>`;
  const envToggle = `<button type="button" class="icon-btn" id="env-toggle" title="Toggle environment panel"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/></svg></button>`;

  if (!chat || !p) {
    const cp = currentProject();
    const title = cp ? `New chat in ${esc(cp.name)}` : "New chat";
    $("#head").innerHTML = `${navBtns}<div class="topbar-center"><span class="topbar-title">${title}</span></div>
      <div class="topbar-right">${mktBtn}${envToggle}</div>`;
    return;
  }
  const status = chatStatus(pid, cid);
  const stopBtn = isBusy(pid, cid) ? `<button type="button" class="icon-btn" data-action="stop" title="${status === "queued" ? "Cancel" : "Stop"}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="var(--bad)" stroke-width="2" stroke-linecap="round"><rect x="6" y="6" width="12" height="12" rx="2"/></svg></button>` : "";
  const statusPill = status !== "idle" ? `<span class="pill running">${esc(status)}</span>` : "";
  $("#head").innerHTML = `${navBtns}<div class="topbar-center"><span class="topbar-title">${esc(chat.title)}</span>${statusPill}<button type="button" class="icon-btn topbar-chevron" id="head-more" title="More actions"><svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M7 10l5 5 5-5z"/></svg></button></div>
    <div class="topbar-right">${stopBtn}<button type="button" class="icon-btn" data-panel="diff" title="Changes"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg></button>${mktBtn}${envToggle}</div>
    <div class="head-menu" id="head-menu" hidden>
      <button type="button" data-action="pin">${chat.pinned ? "Unpin" : "Pin"}</button>
      <button type="button" data-action="rename">Rename</button>
      <button type="button" data-action="archive">${chat.archived ? "Unarchive" : "Archive"}</button>
      <button type="button" data-action="export">Export as Markdown</button>
      <button type="button" data-action="density">Density: ${densityMode}</button>
      <button type="button" data-action="sound">${notifSoundEnabled ? "Sound: on" : "Sound: off"}</button>
      <button type="button" data-action="stats">Chat stats</button>
      <button type="button" data-action="screenshot">Screenshot</button>
      <button type="button" data-action="mute">${mutedChats.has(`${pid}|${cid}`) ? "Unmute" : "Mute"}</button>
      <button type="button" data-action="compare">Compare agents</button>
      <button type="button" data-action="save-template">Save as template</button>
      <button type="button" data-action="templates">Templates</button>
      <button type="button" data-action="multi-delete">Delete multiple chats</button>
      <button type="button" class="bad-text" data-action="delete">Delete</button>
    </div>`;
}

// #1 Word count targets per channel
const CHANNEL_WORD_TARGETS = { linkedin: [150, 300], substack: [500, 1000], indiehackers: [200, 500], devto: [400, 800], facebook: [50, 150] };
// #2 Channel labels + icons shared across dashboard
const CHANNEL_LABELS = { linkedin: "LinkedIn", substack: "Substack", indiehackers: "Indie Hackers", devto: "Dev.to", facebook: "Facebook" };
const CHANNEL_ICONS = {
  linkedin: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>',
  substack: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M22.539 8.242H1.46V5.406h21.08v2.836zM1.46 10.812V24L12 18.11 22.54 24V10.812H1.46zM22.54 0H1.46v2.836h21.08V0z"/></svg>',
  indiehackers: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect width="24" height="24" rx="4"/><text x="12" y="17" text-anchor="middle" font-size="14" font-weight="bold" fill="var(--bg)">IH</text></svg>',
  devto: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M7.42 10.05c-.18-.16-.46-.23-.84-.23H6v4.36h.58c.37 0 .67-.08.84-.23.2-.18.3-.5.3-1.95s-.1-1.77-.3-1.95zM0 4.94v14.12h24V4.94H0zM8.56 15.3c-.44.58-1.06.77-2.53.77H4.71V8.53h1.4c1.67 0 2.16.18 2.6.9.27.43.29.6.29 2.72 0 2.54-.04 2.72-.44 3.15zm4.84-5.5H11.6v2.17h1.47v1.52H11.6v2.18h1.8v1.52H10.3V7h3.1v1.8zm7.38 6.17c-.6 1.29-1.56 1.4-2.3.42-.36-.48-.45-.72-.45-2.52 0-1.84.08-2.03.45-2.52.72-1 1.69-.87 2.3.42l.14.4v3.4l-.14.4z"/></svg>',
  facebook: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>'
};
// #3 Active channel filter for recent posts
let mktChannelFilter = "all";
// #4 Track viewer channel for approve flow
let mktViewerChannel = "";
// #5 Editable draft state
let mktEditMode = false;

// #6 Word count with target indicator
function mktWordCount(text, channel) {
  const words = text.split(/\s+/).filter(Boolean).length;
  const target = CHANNEL_WORD_TARGETS[channel];
  if (!target) return `<span class="mkt-wc">${words} words</span>`;
  const [min, max] = target;
  const cls = words < min ? "mkt-wc under" : words > max ? "mkt-wc over" : "mkt-wc good";
  return `<span class="${cls}">${words}/${min}-${max} words</span>`;
}

// #7 Quality checks on draft content
function mktQualityChecks(text) {
  const issues = [];
  if (/–|—/.test(text)) issues.push("Contains em/en dashes");
  if (/in today's fast-paced|game-changer|unlock your potential|here's the thing|let that sink in/i.test(text)) issues.push("Contains AI slop phrases");
  if (/do not |is not |can not |will not /i.test(text) && !/do not /i.test(text.substring(0, 20))) issues.push("Missing contractions (don't, isn't, can't)");
  if (text.split("\n").filter((l) => l.trim()).length < 3) issues.push("Very short, may need more substance");
  const sentences = text.split(/[.!?]+/).filter((s) => s.trim());
  if (sentences.length > 3 && sentences.every((s) => s.split(/\s+/).length > 15)) issues.push("All sentences are long, vary the length");
  return issues;
}

// #8 Relative time for posts ("2h ago", "3d ago")
function mktRelativeTime(isoTime) {
  const secs = (Date.now() - new Date(isoTime).getTime()) / 1000;
  if (secs < 60) return "just now";
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  if (secs < 604800) return `${Math.floor(secs / 86400)}d ago`;
  return new Date(isoTime).toLocaleDateString([], { month: "short", day: "numeric" });
}

function renderMarketingDashboard() {
  const ms = marketingStatus;
  const body = $("#marketing-body");
  if (!body) return;
  if (!ms) {
    // #9 Loading skeleton instead of plain text
    body.innerHTML = `<div class="mkt-dashboard">
      <div class="mkt-skeleton-bar shimmer-wrap"></div>
      <div class="mkt-skeleton-grid"><div class="mkt-skeleton-card shimmer-wrap"></div><div class="mkt-skeleton-card shimmer-wrap"></div><div class="mkt-skeleton-card shimmer-wrap"></div></div>
      <div class="mkt-skeleton-bar shimmer-wrap" style="margin-top:20px"></div>
      <div class="mkt-skeleton-row shimmer-wrap"></div><div class="mkt-skeleton-row shimmer-wrap"></div>
    </div>`;
    fetchMarketingStatus();
    return;
  }
  const creds = ms.credentials || {};
  // #10 Total posts count in header
  const totalPosts = (ms.recent_posts || []).length;
  const postedCount = (ms.recent_posts || []).filter((p) => p.status === "posted").length;
  const cards = (ms.channels || []).map((ch) => {
    const next = ms.next_tasks.find((t) => t.channel === ch);
    const nextTime = next ? new Date(next.time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "--";
    const connected = creds[ch];
    const statusLabel = connected ? "Connected" : "Draft only";
    const statusClass = connected ? "available" : "unavailable";
    const icon = CHANNEL_ICONS[ch] || "";
    // #11 Show word count target on channel cards
    const target = CHANNEL_WORD_TARGETS[ch];
    const targetLabel = target ? `${target[0]}-${target[1]} words` : "";
    // #12 Show posted count per channel
    const channelPosts = (ms.recent_posts || []).filter((p) => p.channel === ch);
    const channelPosted = channelPosts.filter((p) => p.status === "posted").length;
    // #13 Setup hint for unconnected channels
    const setupHint = !connected ? `<span class="mkt-setup-hint">Add credentials to auto-post</span>` : "";
    return `<div class="mkt-card${connected ? "" : " mkt-card-draft"}">
      <div class="mkt-card-head"><span class="mkt-icon">${icon}</span><span class="mkt-card-name">${esc(CHANNEL_LABELS[ch] || ch)}</span></div>
      <div class="mkt-card-status"><span class="status-dot ${statusClass}"></span>${statusLabel}</div>
      <div class="mkt-card-meta">
        ${targetLabel ? `<span class="mkt-card-target">${targetLabel}</span>` : ""}
        <span class="mkt-card-count">${channelPosted} posted</span>
      </div>
      <div class="mkt-card-next">Next: ${esc(nextTime)}</div>
      ${setupHint}
      <div class="mkt-card-actions">
        <button type="button" class="btn small mkt-post-btn" data-mkt-trigger="${esc(ch)}">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
          Post now</button>
        <button type="button" class="btn small mkt-topic-btn" data-mkt-topic="${esc(ch)}" title="Post with a specific topic">Topic</button>
      </div></div>`;
  }).join("");
  // #14 Channel filter tabs for recent posts
  const allChannels = ms.channels || [];
  const filterTabs = `<div class="mkt-filter-tabs">
    <button type="button" class="mkt-filter-tab${mktChannelFilter === "all" ? " active" : ""}" data-mkt-filter="all">All</button>
    ${allChannels.map((ch) => `<button type="button" class="mkt-filter-tab${mktChannelFilter === ch ? " active" : ""}" data-mkt-filter="${esc(ch)}">${CHANNEL_ICONS[ch] || ""} ${esc(CHANNEL_LABELS[ch] || ch)}</button>`).join("")}
  </div>`;
  // #15 Filter recent posts by channel
  const filteredPosts = (ms.recent_posts || []).filter((p) => mktChannelFilter === "all" || p.channel === mktChannelFilter);
  const recent = filteredPosts.slice(0, 20).reverse().map((p) => {
    const icon = CHANNEL_ICONS[p.channel] || "";
    const statusClass = p.status === "posted" ? "posted" : p.status === "approved" ? "approved" : p.status === "rejected" ? "rejected" : "drafted";
    // #16 Use relative time
    const timeLabel = mktRelativeTime(p.time);
    // #17 Show published URL if available
    const urlLink = p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener" class="mkt-post-link" title="View published post"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6M15 3h6v6M10 14L21 3"/></svg></a>` : "";
    return `<div class="mkt-post-row" data-mkt-view="${esc(p.chat_id || "")}" data-mkt-channel="${esc(p.channel)}">
      <span class="mkt-post-icon">${icon}</span>
      <span class="mkt-post-summary">${esc(p.summary)}</span>
      <span class="mkt-post-status ${statusClass}">${esc(p.status)}</span>
      ${urlLink}
      <span class="mkt-post-date" title="${new Date(p.time).toLocaleString()}">${timeLabel}</span>
      <svg class="mkt-post-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 18l6-6-6-6"/></svg>
    </div>`;
  }).join("") || `<div class="mkt-empty">${mktChannelFilter === "all" ? "No posts yet. Trigger one from a channel above." : `No ${CHANNEL_LABELS[mktChannelFilter] || mktChannelFilter} posts yet.`}</div>`;
  const statusDot = ms.enabled ? "available" : "unavailable";
  const statusText = ms.enabled ? "Running" : "Paused";
  body.innerHTML = `<div class="mkt-dashboard">
    <div class="mkt-status-bar">
      <div class="mkt-status-left"><span class="status-dot ${statusDot}"></span><span>Scheduler ${statusText}</span></div>
      <div class="mkt-status-right">
        <span class="mkt-stats-pill">${postedCount} posted / ${totalPosts} total</span>
        <button type="button" class="btn small" id="mkt-toggle-btn">${ms.enabled ? "Pause" : "Resume"}</button>
        <button type="button" class="icon-btn" id="mkt-refresh-btn" title="Refresh"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 4v6h6"/><path d="M3.51 15a9 9 0 105.64-12.6L1 10"/></svg></button>
      </div>
    </div>
    <div class="mkt-section-label">Channels</div>
    <div class="mkt-channels">${cards}</div>
    <div class="mkt-section-header">
      <div class="mkt-section-label">Recent posts</div>
      ${filterTabs}
    </div>
    <div class="mkt-posts-list">${recent}</div>
  </div>
  <div class="mkt-post-viewer" id="mkt-post-viewer" hidden>
    <div class="mkt-viewer-head">
      <button type="button" class="icon-btn" id="mkt-viewer-back"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg></button>
      <span class="mkt-viewer-title">Draft</span>
      <span class="mkt-viewer-channel" id="mkt-viewer-channel"></span>
      <span class="mkt-viewer-wc" id="mkt-viewer-wc"></span>
      <div class="mkt-viewer-actions">
        <button type="button" class="icon-btn" id="mkt-edit-post" title="Edit draft"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg></button>
        <button type="button" class="icon-btn" id="mkt-copy-post" title="Copy to clipboard"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg></button>
        <button type="button" class="btn small mkt-regen-btn" id="mkt-regen-post" title="Regenerate draft">Regenerate</button>
        <button type="button" class="btn small mkt-reject-btn" id="mkt-reject-post">Reject</button>
        <button type="button" class="btn small mkt-approve-btn" id="mkt-approve-post">Approve to post</button>
      </div>
    </div>
    <div class="mkt-viewer-quality" id="mkt-viewer-quality" hidden></div>
    <div class="mkt-viewer-content" id="mkt-viewer-content"></div>
  </div>`;
}

let _fetchingMkt = false;
async function fetchMarketingStatus() {
  if (_fetchingMkt) return;
  _fetchingMkt = true;
  try {
    const [status, creds] = await Promise.all([
      api("/api/marketing/status", {}),
      api("/api/marketing/credentials", {})
    ]);
    marketingStatus = { ...status, credentials: creds.connected || {} };
  } catch (err) {
    marketingStatus = { enabled: false, channels: [], next_tasks: [], recent_posts: [], credentials: {}, error: err.message };
  }
  _fetchingMkt = false;
  renderMarketingDashboard();
}

function toggleMarketingOverlay(show) {
  const overlay = $("#marketing-overlay");
  if (!overlay) return;
  const shouldShow = show !== undefined ? show : overlay.hidden;
  overlay.hidden = !shouldShow;
  if (shouldShow) {
    if (!marketingStatus) fetchMarketingStatus();
    else renderMarketingDashboard();
  }
}

// marketing dashboard actions
let _mktPollTimer = null;

function openMktViewer(chatId, live = false, channel = "") {
  const viewer = $("#mkt-post-viewer");
  const content = $("#mkt-viewer-content");
  const title = viewer?.querySelector(".mkt-viewer-title");
  const approveBtn = $("#mkt-approve-post");
  const rejectBtn = $("#mkt-reject-post");
  const regenBtn = $("#mkt-regen-post");
  if (!viewer || !content) return;
  viewer.dataset.chatId = chatId;
  viewer.hidden = false;
  mktEditMode = false;
  // #34 Store channel for viewer context
  if (channel) mktViewerChannel = channel;
  const channelEl = $("#mkt-viewer-channel");
  if (channelEl && mktViewerChannel) {
    channelEl.innerHTML = `${CHANNEL_ICONS[mktViewerChannel] || ""} ${esc(CHANNEL_LABELS[mktViewerChannel] || mktViewerChannel)}`;
  }
  if (approveBtn) { approveBtn.hidden = live; approveBtn.disabled = false; approveBtn.textContent = "Approve to post"; approveBtn.classList.remove("approved"); }
  if (rejectBtn) rejectBtn.hidden = live;
  if (regenBtn) regenBtn.hidden = live;
  // #35 Hide quality panel on new open
  const qualityEl = $("#mkt-viewer-quality");
  if (qualityEl) qualityEl.hidden = true;
  if (live) {
    if (title) title.textContent = "Hermes is writing...";
    content.innerHTML = `<div class="mkt-live-wrap"><div class="working shimmer-wrap"><span class="typing-dots"><span></span><span></span><span></span></span>Hermes is drafting...</div></div>`;
    pollMktChat(chatId);
  } else {
    if (title) title.textContent = "Draft";
    loadMktPost(chatId);
  }
}

// #36 Keyboard shortcut: Cmd/Ctrl+Enter to approve
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    const approveBtn = $("#mkt-approve-post");
    const viewer = $("#mkt-post-viewer");
    if (approveBtn && viewer && !viewer.hidden && !approveBtn.hidden && !approveBtn.disabled) {
      e.preventDefault();
      approveBtn.click();
    }
  }
  // #37 Escape to close viewer
  if (e.key === "Escape") {
    const viewer = $("#mkt-post-viewer");
    if (viewer && !viewer.hidden) {
      e.preventDefault();
      stopMktPoll();
      viewer.hidden = true;
    }
  }
});

async function loadMktPost(chatId) {
  const content = $("#mkt-viewer-content");
  if (!content) return;
  try {
    const r = await api("/api/marketing/post", { chat_id: chatId });
    // #18 Store channel on viewer for approve flow
    mktViewerChannel = r.channel || "";
    const channelEl = $("#mkt-viewer-channel");
    if (channelEl && mktViewerChannel) {
      channelEl.innerHTML = `${CHANNEL_ICONS[mktViewerChannel] || ""} ${esc(CHANNEL_LABELS[mktViewerChannel] || mktViewerChannel)}`;
    }
    // #19 Show posted URL if already published
    const approveBtn = $("#mkt-approve-post");
    if (r.status === "posted" && approveBtn) {
      approveBtn.textContent = "Posted";
      approveBtn.classList.add("approved");
      approveBtn.disabled = true;
    }
    if (r.status === "rejected" && approveBtn) {
      approveBtn.textContent = "Rejected";
      approveBtn.disabled = true;
    }
    if (r.content) {
      mktEditMode = false;
      // #20 Word count indicator
      const wcEl = $("#mkt-viewer-wc");
      if (wcEl) wcEl.innerHTML = mktWordCount(r.content, mktViewerChannel);
      // #21 Quality checks panel
      const qualityEl = $("#mkt-viewer-quality");
      const issues = mktQualityChecks(r.content);
      if (qualityEl) {
        if (issues.length) {
          qualityEl.hidden = false;
          qualityEl.innerHTML = `<div class="mkt-quality-header"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="var(--warn)" stroke-width="2" stroke-linecap="round"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><path d="M12 9v4M12 17h.01"/></svg> Quality issues</div>
            <ul class="mkt-quality-list">${issues.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`;
        } else {
          qualityEl.hidden = false;
          qualityEl.innerHTML = `<div class="mkt-quality-header mkt-quality-ok"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="var(--ok)" stroke-width="2" stroke-linecap="round"><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><path d="M22 4L12 14.01l-3-3"/></svg> Looks good</div>`;
        }
      }
      // #22 Render draft with markdown formatting
      content.innerHTML = `<div class="mkt-draft-text">${renderMktDraft(r.content)}</div>`;
      // #23 Show published URL bar if posted
      if (r.url) {
        content.innerHTML += `<div class="mkt-published-bar"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="var(--ok)" stroke-width="2" stroke-linecap="round"><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><path d="M22 4L12 14.01l-3-3"/></svg> Published: <a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a></div>`;
      }
    } else {
      content.innerHTML = `<p class="muted">No content found. The agent may not have finished writing.</p>`;
    }
  } catch (err) {
    content.innerHTML = `<p class="muted">Could not load post: ${esc(err.message)}</p>`;
  }
}

// #24 Render marketing draft with basic formatting
function cleanMktMeta(text) {
  return text.replace(/\[[\d,]+\s*tokens?\]/gi, "").replace(/^---(?:POST|END)---\s*$/gm, "").replace(/^\s*\S+\.\w{2,}\s*$/gm, "").trim();
}
function renderMktDraft(text) {
  return esc(text).split("\n").map((line) => {
    if (/^#{1,3}\s/.test(line)) return `<strong>${line}</strong>`;
    if (!line.trim()) return "<br>";
    return line;
  }).join("\n");
}

function stopMktPoll() {
  clearTimeout(_mktPollTimer);
  _mktPollTimer = null;
}

async function pollMktChat(chatId) {
  stopMktPoll();
  const viewer = $("#mkt-post-viewer");
  const content = $("#mkt-viewer-content");
  const title = viewer?.querySelector(".mkt-viewer-title");
  const approveBtn = $("#mkt-approve-post");
  if (!viewer || viewer.hidden || viewer.dataset.chatId !== chatId) return;
  try {
    const chat = await api(`/api/chat?project=__marketing__&chat=${encodeURIComponent(chatId)}`);
    const msgs = chat.messages || [];
    const agentMsgs = msgs.filter((m) => m.role === "agent");
    const lastAgent = agentMsgs[agentMsgs.length - 1];
    const isLive = lastAgent?.live || chat.status === "running";
    let text = "";
    let postBlock = "";
    let fallback = "";
    for (const m of msgs) {
      const t = m.text || "";
      if (t.includes("---POST---")) {
        const start = t.indexOf("---POST---") + 10;
        const end = t.includes("---END---") ? t.indexOf("---END---") : t.length;
        const extracted = t.substring(start, end).trim();
        if (extracted && extracted !== "(your content here)") postBlock = extracted;
      } else if (m.role === "agent" && t.trim()) {
        if (m.step !== "orchestrate") fallback = t.trim();
        else if (t.trim().length > 100) fallback = t.trim();
      }
    }
    text = cleanMktMeta(postBlock || fallback);
    if (text) {
      // #25 Show live word count during drafting
      const wcEl = $("#mkt-viewer-wc");
      if (wcEl) wcEl.innerHTML = mktWordCount(text, mktViewerChannel);
      const rendered = isLive
        ? `<div class="mkt-draft-text">${renderMktDraft(text)}</div><div class="working shimmer-wrap"><span class="typing-dots"><span></span><span></span><span></span></span>Writing...</div>`
        : `<div class="mkt-draft-text">${renderMktDraft(text)}</div>`;
      content.innerHTML = rendered;
    }
    if (isLive) {
      if (title) title.textContent = "Hermes is writing...";
      if (approveBtn) approveBtn.hidden = true;
      _mktPollTimer = setTimeout(() => pollMktChat(chatId), 800);
    } else {
      if (title) title.textContent = "Draft ready";
      if (approveBtn) { approveBtn.hidden = false; approveBtn.disabled = false; }
      // #26 Show quality checks when draft is done
      if (text) {
        const qualityEl = $("#mkt-viewer-quality");
        const issues = mktQualityChecks(text);
        if (qualityEl) {
          if (issues.length) {
            qualityEl.hidden = false;
            qualityEl.innerHTML = `<div class="mkt-quality-header"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="var(--warn)" stroke-width="2" stroke-linecap="round"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><path d="M12 9v4M12 17h.01"/></svg> Quality issues</div>
              <ul class="mkt-quality-list">${issues.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`;
          } else {
            qualityEl.hidden = false;
            qualityEl.innerHTML = `<div class="mkt-quality-header mkt-quality-ok"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="var(--ok)" stroke-width="2" stroke-linecap="round"><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><path d="M22 4L12 14.01l-3-3"/></svg> Looks good</div>`;
          }
        }
      }
      fetchMarketingStatus();
    }
  } catch {
    _mktPollTimer = setTimeout(() => pollMktChat(chatId), 1500);
  }
}

document.addEventListener("click", async (e) => {
  const trigger = e.target.closest("[data-mkt-trigger]");
  if (trigger) {
    const channel = trigger.dataset.mktTrigger;
    trigger.disabled = true;
    trigger.textContent = "Starting...";
    try {
      const r = await api("/api/marketing/trigger", { channel });
      if (r.chat_id) {
        // #38 Pass channel to viewer
        openMktViewer(r.chat_id, true, channel);
      } else {
        toast(`${channel} post triggered`);
      }
    } catch (err) { toast(err.message); }
    setTimeout(fetchMarketingStatus, 2000);
    return;
  }
  if (e.target.id === "mkt-toggle-btn") {
    e.target.disabled = true;
    try { const r = await api("/api/marketing/toggle", {}); marketingStatus.enabled = r.enabled; renderMarketingDashboard(); }
    catch (err) { toast(err.message); }
    return;
  }
  const viewPost = e.target.closest("[data-mkt-view]");
  if (viewPost) {
    const chatId = viewPost.dataset.mktView;
    if (!chatId) { toast("No chat ID for this post"); return; }
    // #39 Pass channel from data attribute
    const channel = viewPost.dataset.mktChannel || "";
    openMktViewer(chatId, false, channel);
    return;
  }
  if (e.target.closest("#mkt-viewer-back")) {
    stopMktPoll();
    const viewer = $("#mkt-post-viewer");
    if (viewer) viewer.hidden = true;
    return;
  }
  if (e.target.closest("#mkt-copy-post")) {
    const content = $("#mkt-viewer-content");
    if (!content) return;
    const text = content.textContent || "";
    navigator.clipboard.writeText(text).then(() => toast("Copied to clipboard")).catch(() => toast("Copy failed"));
    return;
  }
  if (e.target.closest("#mkt-approve-post")) {
    const viewer = $("#mkt-post-viewer");
    const chatId = viewer?.dataset.chatId;
    if (!chatId) { toast("No post to approve"); return; }
    const btn = e.target.closest("#mkt-approve-post");
    // #27 Get edited content if in edit mode
    const editArea = viewer.querySelector(".mkt-edit-area");
    const editedContent = editArea ? editArea.value.trim() : "";
    btn.disabled = true;
    btn.textContent = "Publishing...";
    try {
      const payload = { chat_id: chatId };
      if (editedContent) payload.edited_content = editedContent;
      const r = await api("/api/marketing/approve", payload);
      if (r.posted) {
        btn.textContent = "Posted";
        btn.classList.add("approved");
        toast(`Posted to ${r.channel}!` + (r.url ? ` ${r.url}` : ""));
      } else if (r.reason) {
        btn.textContent = "Approved";
        btn.classList.add("approved");
        toast(r.reason);
      } else {
        btn.textContent = "Approved";
        btn.classList.add("approved");
        toast("Post approved");
      }
      setTimeout(() => { viewer.hidden = true; fetchMarketingStatus(); }, 2000);
    } catch (err) {
      toast(err.message);
      btn.disabled = false;
      btn.textContent = "Approve to post";
    }
    return;
  }
  // #28 Reject button
  if (e.target.closest("#mkt-reject-post")) {
    const viewer = $("#mkt-post-viewer");
    const chatId = viewer?.dataset.chatId;
    if (!chatId) return;
    const btn = e.target.closest("#mkt-reject-post");
    btn.disabled = true;
    try {
      await api("/api/marketing/reject", { chat_id: chatId });
      toast("Draft rejected");
      viewer.hidden = true;
      fetchMarketingStatus();
    } catch (err) { toast(err.message); btn.disabled = false; }
    return;
  }
  // #29 Regenerate button
  if (e.target.closest("#mkt-regen-post")) {
    const viewer = $("#mkt-post-viewer");
    const chatId = viewer?.dataset.chatId;
    if (!chatId || !mktViewerChannel) { toast("No channel to regenerate for"); return; }
    const btn = e.target.closest("#mkt-regen-post");
    btn.disabled = true;
    btn.textContent = "Regenerating...";
    try {
      const r = await api("/api/marketing/trigger", { channel: mktViewerChannel });
      if (r.chat_id) {
        openMktViewer(r.chat_id, true);
      }
    } catch (err) { toast(err.message); }
    btn.disabled = false;
    btn.textContent = "Regenerate";
    return;
  }
  // #30 Edit draft toggle
  if (e.target.closest("#mkt-edit-post")) {
    const content = $("#mkt-viewer-content");
    if (!content) return;
    if (mktEditMode) {
      mktEditMode = false;
      const viewer = $("#mkt-post-viewer");
      loadMktPost(viewer?.dataset.chatId);
    } else {
      mktEditMode = true;
      const text = content.textContent || "";
      content.innerHTML = `<textarea class="mkt-edit-area">${esc(text)}</textarea>`;
      const area = content.querySelector(".mkt-edit-area");
      if (area) { area.focus(); area.selectionStart = area.value.length; }
    }
    return;
  }
  // #31 Topic-specific post trigger
  const topicBtn = e.target.closest("[data-mkt-topic]");
  if (topicBtn) {
    const channel = topicBtn.dataset.mktTopic;
    const topic = prompt(`What topic for the ${CHANNEL_LABELS[channel] || channel} post?`);
    if (!topic) return;
    topicBtn.disabled = true;
    try {
      const r = await api("/api/marketing/trigger", { channel, topic });
      if (r.chat_id) {
        mktViewerChannel = channel;
        openMktViewer(r.chat_id, true);
      }
    } catch (err) { toast(err.message); }
    topicBtn.disabled = false;
    return;
  }
  // #32 Channel filter tabs
  const filterTab = e.target.closest("[data-mkt-filter]");
  if (filterTab) {
    mktChannelFilter = filterTab.dataset.mktFilter;
    renderMarketingDashboard();
    return;
  }
  // #33 Refresh button
  if (e.target.closest("#mkt-refresh-btn")) {
    marketingStatus = null;
    fetchMarketingStatus();
    return;
  }
});

// ---- messages ----

function renderWelcome() {
  const p = currentProject();
  if (!p) return `<div class="welcome"><h2>Add a project folder</h2><p>Use "Add project folder" in the sidebar, then start a chat.</p></div>`;
  return `<div class="welcome">
    <h2>What should we do in ${esc(p.name)}?</h2>
    <p>Hermes reads your message. Questions it answers itself; changes it hands to ${esc(nameOf(defaultCoder(p)))}, then reports back.</p>
    <div class="welcome-tips">
      <button type="button" class="tip" data-tip="What does this project do, and where are the main entry points?">Explain this project</button>
      <button type="button" class="tip" data-tip="Find any leftover debug logging and remove it">Remove leftover debug logging</button>
      <button type="button" class="tip" data-tip="Review the uncommitted changes and list anything risky. Do not change files.">Review uncommitted changes</button>
    </div></div>`;
}

function badge(agent) {
  const icon = BADGES[agent];
  return icon
    ? `<span class="badge ${esc(agent)}">${icon}</span>`
    : `<span class="badge">${esc(nameOf(agent).charAt(0))}</span>`;
}

function fileUrl(pid, f) {
  return `/pf/${encodeURIComponent(pid)}/${f.split("/").map(encodeURIComponent).join("/")}`;
}

function previewFor(pid, f) {
  const url = fileUrl(pid, f);
  if (/\.(png|jpe?g|gif|webp|svg)$/i.test(f)) {
    return `<a class="preview-img" href="${esc(url)}" target="_blank" rel="noopener" title="${esc(f)}"><img src="${esc(url)}" alt="${esc(f)}" loading="lazy"></a>`;
  }
  if (/\.html?$/i.test(f)) {
    return `<div class="preview-html"><div class="preview-bar"><span title="${esc(f)}">${esc(f.split("/").pop())}</span>
      <a href="${esc(url)}" target="_blank" rel="noopener">Open full</a></div></div>`;
  }
  return "";
}

function previews(files) {
  const { pid } = route();
  const made = files.map((f) => previewFor(pid, f)).filter(Boolean).slice(0, 6);
  return made.length ? `<div class="previews">${made.join("")}</div>` : "";
}

function avatar(agent) {
  const key = String(agent).split("+")[0];
  const icon = AVATARS[key];
  const model = state.models?.[key]?.selected;
  const tip = model ? `${nameOf(agent)} (${shortModel(model)})` : nameOf(agent);
  return icon
    ? `<div class="msg-avatar ${esc(key)}" title="${esc(tip)}">${icon}</div>`
    : `<div class="msg-avatar" title="${esc(tip)}" style="background:var(--faint);color:#fff;font-size:12px;font-weight:600">${esc(nameOf(agent).charAt(0))}</div>`;
}

// ---- agent plan view ----

const PLAN_ICONS = {
  completed: `<svg viewBox="0 0 24 24" width="SIZE" height="SIZE" fill="none"><circle cx="12" cy="12" r="10" fill="currentColor" opacity=".12"/><path d="M9 12l2 2 4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="1.5" fill="none"/></svg>`,
  "in-progress": `<svg viewBox="0 0 24 24" width="SIZE" height="SIZE" fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 3"/><circle cx="12" cy="12" r="4" fill="currentColor" opacity=".3"/></svg>`,
  "need-help": `<svg viewBox="0 0 24 24" width="SIZE" height="SIZE" fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="1.5"/><path d="M12 8v4M12 16h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  failed: `<svg viewBox="0 0 24 24" width="SIZE" height="SIZE" fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="1.5"/><path d="M15 9l-6 6M9 9l6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  pending: `<svg viewBox="0 0 24 24" width="SIZE" height="SIZE" fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="1.5"/></svg>`,
};

function planIcon(status, size) {
  const tpl = PLAN_ICONS[status] || PLAN_ICONS.pending;
  return tpl.replace(/SIZE/g, size || "18");
}

function planStatusClass(status) {
  return status === "completed" ? "completed"
    : status === "in-progress" ? "in-progress"
    : status === "need-help" ? "need-help"
    : status === "failed" ? "failed"
    : "pending";
}

function buildPlanTasks(messages) {
  if (!messages || !messages.length) return [];
  const tasks = [];
  let current = null;

  for (const m of messages) {
    if (m.role === "user") {
      current = {
        id: String(tasks.length + 1),
        title: (m.text || "").split("\n")[0].slice(0, 80) || "User request",
        description: (m.text || "").slice(0, 200),
        status: "pending",
        priority: "high",
        level: 0,
        dependencies: [],
        subtasks: [],
      };
      tasks.push(current);
    } else if (current && m.role === "agent" && m.step === "orchestrate") {
      current.status = m.live ? "in-progress" : "completed";
      current.subtasks.push({
        id: `${current.id}.1`,
        title: "Hermes analyzing request",
        description: "Reading files and deciding who handles this",
        status: m.live ? "in-progress" : "completed",
        priority: "high",
        tools: ["file-system"],
      });
    } else if (current && m.role === "agent" && m.step === "delegate") {
      const coderName = nameOf(m.coder || "coder");
      current.subtasks.push({
        id: `${current.id}.${current.subtasks.length + 1}`,
        title: `Delegated to ${coderName}`,
        description: (m.brief || m.text || "").split("\n")[0].slice(0, 200),
        status: "completed",
        priority: "high",
        tools: [m.coder || "coder"],
      });
    } else if (current && m.role === "agent" && m.step === "code") {
      const coderName = nameOf(m.agent || "coder");
      const sub = {
        id: `${current.id}.${current.subtasks.length + 1}`,
        title: `${coderName} implementing changes`,
        description: "Writing and editing project files",
        status: m.live ? "in-progress" : "completed",
        priority: "high",
        tools: [m.agent || "coder", "file-system", "shell"],
      };
      current.subtasks.push(sub);
      current.status = m.live ? "in-progress" : current.status;
    } else if (current && m.role === "agent" && m.step === "fix") {
      current.subtasks.push({
        id: `${current.id}.${current.subtasks.length + 1}`,
        title: `${nameOf(m.agent || "coder")} fixing check failures`,
        description: "Fixing issues found by the project check",
        status: m.live ? "in-progress" : "completed",
        priority: "high",
        tools: [m.agent || "coder"],
      });
      current.status = m.live ? "in-progress" : current.status;
    } else if (current && m.role === "agent" && m.step === "review") {
      current.subtasks.push({
        id: `${current.id}.${current.subtasks.length + 1}`,
        title: "Hermes reviewing changes",
        description: "Checking the coder's work for quality",
        status: m.live ? "in-progress" : "completed",
        priority: "medium",
        tools: ["file-system"],
      });
    } else if (current && m.role === "agent" && m.step === "consult") {
      const who = m.agent ? m.agent.charAt(0).toUpperCase() + m.agent.slice(1) : "Agent";
      current.subtasks.push({
        id: `${current.id}.${current.subtasks.length + 1}`,
        title: `Consulting ${who}`,
        description: "Asking another agent for help",
        status: m.live ? "in-progress" : "completed",
        priority: "medium",
        tools: ["file-system"],
      });
    } else if (current && m.role === "agent" && m.step === "report") {
      current.subtasks.push({
        id: `${current.id}.${current.subtasks.length + 1}`,
        title: "Hermes writing update",
        description: "Summarizing what was done",
        status: m.live ? "in-progress" : "completed",
        priority: "low",
      });
    } else if (current && m.role === "agent" && m.step === "answer") {
      current.status = "completed";
      if (!current.subtasks.length) {
        current.subtasks.push({
          id: `${current.id}.1`,
          title: "Hermes answered directly",
          description: "No file changes needed",
          status: "completed",
          priority: "medium",
          tools: ["file-system"],
        });
      }
    } else if (current && m.role === "result") {
      const sub = {
        id: `${current.id}.${current.subtasks.length + 1}`,
        title: m.ok ? `Done -- ${(m.files || []).length} file${(m.files || []).length !== 1 ? "s" : ""} changed` : `Failed: ${m.reason || "unknown"}`,
        description: m.summary || "",
        status: m.ok ? "completed" : "failed",
        priority: "high",
        tools: (m.files || []).slice(0, 4),
      };
      current.subtasks.push(sub);
      current.status = m.ok ? "completed" : "failed";
    }
  }
  // Set any task with live subtasks to in-progress
  for (const t of tasks) {
    if (t.subtasks.some((s) => s.status === "in-progress")) t.status = "in-progress";
    // If all subtasks completed, mark task completed
    if (t.subtasks.length && t.subtasks.every((s) => s.status === "completed")) t.status = "completed";
  }
  // Add dependencies: each task after the first depends on the previous
  for (let i = 1; i < tasks.length; i++) {
    tasks[i].dependencies.push(String(i));
    tasks[i].level = 1;
  }
  return tasks;
}

let planExpanded = {};
let planSubExpanded = {};

function renderPlan(messages) {
  const tasks = buildPlanTasks(messages);
  if (!tasks.length) return "";

  // Default: expand the last task, auto-collapse completed
  const lastId = tasks[tasks.length - 1].id;
  if (!(lastId in planExpanded)) planExpanded[lastId] = true;
  for (const t of tasks) {
    if (!(t.id in planExpanded) && t.status === "completed") planExpanded[t.id] = false;
  }

  const items = tasks.map((task, idx) => {
    const sc = planStatusClass(task.status);
    const expanded = planExpanded[task.id];
    const isCompleted = task.status === "completed";

    const deps = task.dependencies.map((d) =>
      `<span class="plan-dep">${esc(d)}</span>`
    ).join("");

    const subtasksHtml = task.subtasks.map((sub, si) => {
      const ssc = planStatusClass(sub.status);
      const subKey = `${task.id}-${sub.id}`;
      const subExpanded = planSubExpanded[subKey];

      const toolPills = (sub.tools || []).map((t, ti) =>
        `<span class="plan-tool-pill" style="animation-delay:${ti * 50}ms">${esc(t)}</span>`
      ).join("");

      return `<li style="animation-delay:${si * 50}ms">
        <div class="plan-sub-row" data-plan-sub="${esc(task.id)}" data-sub-id="${esc(sub.id)}">
          <span class="plan-sub-icon plan-icon-${ssc}" data-plan-sub-toggle="${esc(task.id)}" data-sub-toggle-id="${esc(sub.id)}">${planIcon(ssc, "14")}</span>
          <span class="plan-sub-title ${isCompleted || sub.status === "completed" ? "completed" : ""}">${esc(sub.title)}</span>
        </div>
        <div class="plan-sub-details ${subExpanded ? "open" : ""}" data-plan-sub-details="${esc(subKey)}">
          <p>${esc(sub.description)}</p>
          ${toolPills ? `<div class="plan-tools"><span class="plan-tools-label">MCP Servers:</span>${toolPills}</div>` : ""}
        </div>
      </li>`;
    }).join("");

    return `<li style="animation-delay:${idx * 50}ms">
      <div class="plan-task-row" data-plan-task="${esc(task.id)}">
        <span class="plan-status-icon plan-icon-${sc}" data-plan-task-icon="${esc(task.id)}">${planIcon(sc, "18")}</span>
        <span class="plan-task-title ${isCompleted ? "completed" : ""}">${esc(task.title)}</span>
        <div class="plan-task-right">
          ${deps ? `<div style="display:flex;gap:4px">${deps}</div>` : ""}
          <span class="plan-status-badge ${sc}">${task.status}</span>
        </div>
      </div>
      <div class="plan-subtasks-wrap ${expanded ? "open" : ""}" data-plan-subtasks="${esc(task.id)}">
        <div class="plan-connector"></div>
        <ul class="plan-subtasks">${subtasksHtml}</ul>
      </div>
    </li>`;
  }).join("");

  const done = tasks.filter((t) => t.status === "completed").length;
  const total = tasks.length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const planOpen = !planCollapsed;
  const chevron = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="transition:transform .2s;transform:rotate(${planOpen ? 0 : -90}deg)"><path d="M6 9l6 6 6-6"/></svg>`;
  const header = `<div class="plan-header" id="plan-header">
    <span class="plan-header-left">${chevron}<strong>Plan</strong><span class="plan-progress-text">${done}/${total} done</span></span>
    <div class="plan-progress-bar"><div class="plan-progress-fill" style="width:${pct}%"></div></div>
  </div>`;
  return `<div class="plan-card">${header}<div class="plan-body" style="${planOpen ? "" : "display:none"}" id="plan-body-wrap"><ul class="plan-list">${items}</ul></div></div>`;
}

let planCollapsed = false;

// Plan interactivity (delegated click handler)
document.addEventListener("click", (e) => {
  if (e.target.closest("#plan-header")) {
    planCollapsed = !planCollapsed;
    const body = document.getElementById("plan-body-wrap");
    if (body) body.style.display = planCollapsed ? "none" : "";
    const svg = e.target.closest("#plan-header")?.querySelector("svg");
    if (svg) svg.style.transform = `rotate(${planCollapsed ? -90 : 0}deg)`;
    return;
  }
  // Toggle task expansion
  const taskRow = e.target.closest("[data-plan-task]");
  if (taskRow && !e.target.closest("[data-plan-task-icon]")) {
    const id = taskRow.dataset.planTask;
    planExpanded[id] = !planExpanded[id];
    const wrap = document.querySelector(`[data-plan-subtasks="${id}"]`);
    if (wrap) wrap.classList.toggle("open");
    return;
  }
  // Toggle subtask details
  const subRow = e.target.closest("[data-plan-sub]");
  if (subRow && !e.target.closest("[data-plan-sub-toggle]")) {
    const key = `${subRow.dataset.planSub}-${subRow.dataset.subId}`;
    planSubExpanded[key] = !planSubExpanded[key];
    const details = document.querySelector(`[data-plan-sub-details="${key}"]`);
    if (details) details.classList.toggle("open");
    return;
  }
});

function renderResult(m) {
  const files = (m.files || []).filter(Boolean);
  if (m.answer) {
    const showFiles = files.slice(0, 12);
    const moreCount = files.length - 12;
    return files.length ? `<div class="result bad"><div class="result-title">Changed files while answering</div>
      <ul class="result-files">${showFiles.map((f) => `<li>${esc(f)}</li>`).join("")}${moreCount > 0 ? `<li>+${moreCount} more</li>` : ""}</ul>${previews(showFiles)}</div>` : "";
  }
  const ok = m.ok;
  const maxPills = 12;
  const shown = files.slice(0, maxPills);
  const extra = files.length - maxPills;
  const filePills = files.length ? `<div class="result-pills">${shown.map((f) =>
    `<span class="file-pill" title="${esc(f)}">${esc(f.split("/").pop())}</span>`
  ).join("")}${extra > 0 ? `<span class="file-pill more">+${extra} more</span>` : ""}</div>` : "";
  const check = !ok && m.check ? `<pre class="result-check">${esc(m.check)}</pre>` : "";
  const statusClass = ok ? "ok" : "bad";
  const statusText = ok
    ? `${files.length} file${files.length !== 1 ? "s" : ""} changed`
    : `Not finished: ${esc(m.reason || "see the log")}`;
  const strip = `<div class="status-strip">
    <span class="live-dot ${statusClass}"></span>
    <span>${statusText}</span>
    <span class="status-right ${statusClass}">${ok ? (m.checked === false ? "Done" : "Done, check passed") : "Failed"}</span>
  </div>`;
  return `${filePills}${previews(files)}${check}${strip}
    ${files.length ? `<div class="result-actions"><button type="button" class="btn" data-panel="diff">View changes</button></div>` : ""}`;
}

function renderMessage(m) {
  if (m.text) m = Object.assign({}, m, { text: stripHtmlTags(m.text) });
  if (m.role === "user") {
    const { pid, cid } = route();
    const files = (m.files || []).map((f) => {
      const fileName = f.split("/").pop();
      if (IMAGE.test(fileName)) {
        const src = `/api/attachment?project=${encodeURIComponent(pid)}&chat=${encodeURIComponent(cid)}&name=${encodeURIComponent(fileName)}`;
        return `<a class="attachment-image" href="${esc(src)}" data-lightbox title="${esc(fileName)}"><img src="${esc(src)}" alt="${esc(fileName)}" loading="lazy"></a>`;
      }
      return `<span class="attachment" title="${esc(f)}">${esc(fileName)}</span>`;
    }).join("");
    const ts = m.ts ? `<time class="msg-time" title="${esc(new Date(m.ts).toLocaleString())}" datetime="${esc(m.ts)}">${ago(m.ts)}</time>` : "";
    const retryBtn = !isBusy(pid, cid) ? `<button type="button" class="msg-action retry-msg" data-retry="${esc(m.text)}" title="Resend">
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 4v6h6"/><path d="M3.51 15a9 9 0 105.64-12.6L1 10"/></svg></button>` : "";
    const linkedText = esc(m.text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener" class="auto-link">$1</a>');
    const msgIdx = chat ? chat.messages.indexOf(m) : -1;
    const editBtn = `<button type="button" class="msg-action edit-msg-btn" title="Edit">&#9998;</button>`;
    const branchBtn = msgIdx >= 0 ? `<button type="button" class="msg-action branch-btn" data-branch-idx="${msgIdx}" title="Branch from here">&#9095;</button>` : "";
    return `<div class="msg user msg-fadein"><div class="bubble">${linkedText}</div>${files ? `<div class="attachments">${files}</div>` : ""}${ts}${retryBtn}${editBtn}${branchBtn}</div>`;
  }
  if (m.role === "note") {
    const shots = (m.screenshots || []).map((s) => {
      const name = s.split("/").pop();
      return `<a class="preview-img" href="${esc(s)}" target="_blank" rel="noopener"><img src="${esc(s)}" alt="${esc(name)}" loading="lazy"></a>`;
    }).join("");
    return `<div class="note">${esc(m.text)}${shots ? `<div class="previews">${shots}</div>` : ""}</div>`;
  }
  if (m.role === "result") {
    const agent = m.agent || "";
    const key = String(agent).split("+")[0];
    return `<div class="msg agent">${avatar(agent)}<div class="msg-body">
      <div class="msg-name">${esc(nameOf(agent))}</div>
      <div class="body">${renderResult(m)}</div></div></div>`;
  }
  const agent = m.agent || "agent";
  if (m.step === "delegate") {
    const coder = m.coder || "";
    const coderClass = coder.split("+")[0];
    const arrowSvg = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg>`;
    return `<div class="route-card">
      <span class="route-icon"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg></span>
      <span class="route-from">Auto</span>
      <span class="route-arrow">${arrowSvg}</span>
      ${badge(coderClass)}
      <span class="route-to ${esc(coderClass)}">${esc(nameOf(coder))}</span>
      ${m.review ? `<span class="route-reason">with review</span>` : ""}
      ${m.brief ? `<span class="route-reason">${esc(m.brief.split("\n")[0].slice(0, 80))}</span>` : ""}
    </div>`;
  }
  const labels = { orchestrate: "deciding", code: "coding", fix: "fixing the check", review: "reviewing", report: "update" };
  const doing = { orchestrate: "thinking", code: "working", fix: "fixing", review: "reviewing", report: "writing an update" }[m.step] || "working";
  const visibleText = hideCodexDiagnostics(m.text, agent);
  const rendered = visibleText ? renderAgentText(visibleText) : (m.live ? "" : `<div class="empty-agent">No response recorded.</div>`);
  const wordCount = visibleText ? visibleText.split(/\s+/).filter(Boolean).length : 0;
  const wcTitle = wordCount > 0 ? ` title="${wordCount} words"` : "";
  const body = !m.live && visibleText && visibleText.length > 2000
    ? `<div class="collapsible-msg collapsed"${wcTitle}>${rendered}</div><button type="button" class="show-more-btn">Show more</button>`
    : `<span${wcTitle}>${rendered}</span>`;
  const working = m.live ? `<div class="working shimmer-wrap"><span class="typing-dots"><span></span><span></span><span></span></span>${esc(nameOf(agent))} is ${doing}</div>` : "";
  const label = labels[m.step] ? `<span class="step">${esc(labels[m.step])}</span>` : "";
  const agentKey = String(agent).split("+")[0];
  const modelName = state.models?.[agentKey]?.selected;
  const modelBadge = modelName ? `<span class="model-badge">${esc(shortModel(modelName))}</span>` : "";
  const msgIdx = chat ? chat.messages.indexOf(m) : -1;
  const agentTs = m.ts ? `<time class="msg-time" title="${esc(new Date(m.ts).toLocaleString())}" datetime="${esc(m.ts)}">${ago(m.ts)}</time>` : "";
  let respTime = "";
  if (m.ts && !m.live && chat && msgIdx > 0) {
    const prev = chat.messages[msgIdx - 1];
    if (prev?.ts) {
      const dur = (new Date(m.ts) - new Date(prev.ts)) / 1000;
      if (dur > 0 && dur < 3600) respTime = `<span class="resp-time">${dur < 60 ? dur.toFixed(1) + "s" : Math.round(dur / 60) + "m"}</span>`;
    }
  }
  const copyMsg = visibleText && !m.live ? `<button type="button" class="msg-action copy-msg" title="Copy message">
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg></button>` : "";
  const bmKey = chat ? `${route().pid}|${route().cid}|${msgIdx}` : "";
  const isBookmarked = bookmarks.has(bmKey);
  const bookmarkBtn = !m.live && msgIdx >= 0 ? `<button type="button" class="msg-action bookmark-btn${isBookmarked ? " active" : ""}" data-bookmark="${esc(bmKey)}" title="${isBookmarked ? "Remove bookmark" : "Bookmark"}">
    <svg viewBox="0 0 24 24" width="14" height="14" fill="${isBookmarked ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/></svg></button>` : "";
  return `<div class="msg agent${m.step === "report" ? " report" : ""} msg-fadein">${avatar(agent)}<div class="msg-body">
    <div class="msg-name">${esc(nameOf(agent))} ${modelBadge} ${label} ${agentTs} ${respTime}${wordCount > 200 ? `<span class="read-time">${Math.ceil(wordCount / 200)} min read</span>` : ""}${msgIdx >= 0 ? `<button type="button" class="msg-action anchor-btn" data-anchor="${msgIdx}" title="Copy link to message">#</button>` : ""}</div>
    <div class="body">${body}</div>${working}
    <div class="msg-actions">${bookmarkBtn}${copyMsg}${!m.live && visibleText ? `<button type="button" class="msg-action react-btn" data-react="${esc(bmKey)}" title="React"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M14 9V5a3 3 0 0 0-6 0v1.5"/><path d="M4 14h2a2 2 0 0 1 2 2v0a2 2 0 0 1-2 2H4a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1z"/><path d="M8 14v4l1.5 2h5a2 2 0 0 0 2-1.6l1-5A2 2 0 0 0 15.5 11H12"/></svg></button>` : ""}${!m.live && msgIdx >= 0 ? `<button type="button" class="msg-action pin-msg-btn${pinnedMsgs.has(bmKey) ? " active" : ""}" data-pinmsg="${esc(bmKey)}" title="${pinnedMsgs.has(bmKey) ? "Unpin" : "Pin to top"}"><svg viewBox="0 0 24 24" width="14" height="14" fill="${pinnedMsgs.has(bmKey) ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 17v5M9 11V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v7l3 3H6z"/></svg></button>` : ""}</div>
    ${!m.live && msgIdx >= 0 ? `<div class="msg-reactions" data-rkey="${esc(bmKey)}">${(reactions[bmKey] || []).map((r) => `<span class="reaction">${r}</span>`).join("")}</div>` : ""}
    </div></div>`;
}

function renderMessages(force) {
  const box = $("#messages");
  const { pid, cid } = route();
  const key = JSON.stringify([pid, cid, chat, chatStatus(pid, cid)]);
  if (!force && key === lastChatKey) return;
  lastChatKey = key;
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  if (!chat) box.innerHTML = renderWelcome();
  else {
    const plan = renderPlan(chat.messages);
    let lastDate = "";
    const parts = chat.messages.map((m) => {
      let sep = "";
      if (m.ts) {
        const d = new Date(m.ts).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
        if (d !== lastDate) { lastDate = d; sep = `<div class="date-sep"><span>${esc(d)}</span></div>`; }
      }
      return sep + renderMessage(m);
    });
    if (chatStatus(pid, cid) === "queued") parts.push(`<div class="working"><span class="spinner"></span>Queued behind other work in ${esc(project(pid)?.name || "")}.</div>`);
    box.innerHTML = `${plan}<div class="thread">${parts.join("")}</div>`;
  }
  ensureScrollFab();
  if ((nearBottom && !userScrolledUp) || force) box.scrollTop = box.scrollHeight;
  const fab = document.getElementById("scroll-fab");
  if (fab) fab.classList.toggle("visible", userScrolledUp);
  renderComposer();
}

// ---- attachments ----

function renderChips() {
  const box = $("#chips");
  box.hidden = attachments.length === 0;
  box.innerHTML = attachments.map((a) => `
    <div class="chip${a.error ? " chip-error" : ""}" title="${esc(a.error || a.name)}">
      ${a.url ? `<img src="${esc(a.url)}" alt="">` : `<span class="chip-icon">${esc((a.name.split(".").pop() || "file").slice(0, 4))}</span>`}
      <span class="chip-name">${esc(a.name)}</span>
      <span class="chip-meta">${a.uploading ? "uploading..." : a.error ? "failed" : esc(sizeLabel(a.size))}</span>
      <button type="button" class="chip-remove" data-remove="${esc(a.id)}" aria-label="Remove ${esc(a.name)}">&times;</button>
    </div>`).join("");
  renderComposer();
}

function sizeLabel(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function attach(file, pasted = false) {
  let name = file.name || "attachment";
  if (pasted && /^image\.(png|jpe?g)$/i.test(name)) {
    const t = new Date();
    name = `screenshot-${t.getHours()}${String(t.getMinutes()).padStart(2, "0")}${String(t.getSeconds()).padStart(2, "0")}.png`;
  }
  const item = { id: Math.random().toString(36).slice(2), name, size: file.size, path: "", uploading: true, error: "",
    url: IMAGE.test(name) || (file.type || "").startsWith("image/") ? URL.createObjectURL(file) : "" };
  attachments.push(item);
  if (file.size > MAX_FILE) {
    item.uploading = false;
    item.error = "Files can be up to 25 MB.";
    renderChips();
    return;
  }
  renderChips();
  try {
    const res = await fetch("/api/upload", {
      method: "POST",
      headers: { "X-Agents": "1", "X-Filename": encodeURIComponent(name), "Content-Type": "application/octet-stream" },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
    item.path = data.path;
    item.size = data.size;
  } catch (e) {
    item.error = e.message.includes("fetch") ? "Can't reach the app server." : e.message;
  } finally {
    item.uploading = false;
    renderChips();
  }
}

function removeAttachment(id) {
  const item = attachments.find((a) => a.id === id);
  attachments = attachments.filter((a) => a.id !== id);
  if (item) {
    if (item.url) URL.revokeObjectURL(item.url);
    if (item.path) api("/api/uploads/discard", { files: [item.path] }).catch(() => {});
  }
  renderChips();
}

function clearAttachments() {
  attachments.forEach((a) => a.url && URL.revokeObjectURL(a.url));
  attachments = [];
  renderChips();
}

// ---- composer ----

function renderComposer() {
  const { pid, cid } = route();
  const p = chat ? project(pid) : currentProject();
  const options = [["", "Hermes"], ["hermes_only", "Hermes only"], ["auto", "Auto"], ...state.coders.map((c) => [c, nameOf(c)])];
  if (!options.some(([v]) => v === pickedAgent)) pickedAgent = "";
  const AGENT_COLORS = { "": "#5b7fd6", hermes_only: "#7b5ea7", auto: "#c96442", claude: "#d97757", chatgpt: "#10a37f" };
  const agentPick = $("#agent-pick");
  agentPick.hidden = false;
  const currentLabel = options.find(([v]) => v === pickedAgent)?.[1] || "Hermes";
  const currentColor = AGENT_COLORS[pickedAgent] || "#5b7fd6";
  agentPick.innerHTML = `<button type="button" class="agent-dropdown-trigger" id="agent-dropdown-trigger">
    <span class="seg-dot" style="background:${currentColor}"></span>${esc(currentLabel)}<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M6 9l6 6 6-6"/></svg>
  </button>
  <div class="agent-dropdown-menu" id="agent-dropdown-menu" hidden>
    ${options.map(([value, label]) => {
      const dot = `<span class="seg-dot" style="background:${AGENT_COLORS[value] || "var(--faint)"}"></span>`;
      const desc = value === "auto" ? "Auto-routes to best coder" : value === "hermes_only" ? "Answers directly, no delegation" : value ? `Send straight to ${esc(label)}` : "Answers or delegates to a coder";
      return `<button type="button" class="agent-dropdown-item${value === pickedAgent ? " selected" : ""}" data-agent="${esc(value)}">${dot}<span class="agent-dropdown-label"><span class="agent-dropdown-name">${esc(label)}</span><span class="agent-dropdown-desc">${desc}</span></span></button>`;
    }).join("")}
  </div>`;
  const projectPick = $("#project-pick");
  projectPick.hidden = true;
  if (!chat) {
    projectPick.innerHTML = state.projects.filter((x) => x.id !== "__marketing__").map((x) => `<option value="${esc(x.id)}"${p && x.id === p.id ? " selected" : ""}>${esc(x.name)}</option>`).join("");
  }
  const input = $("#input");
  const busy = chat && isBusy(pid, cid);
  input.disabled = !p;
  input.placeholder = busy ? "Working..." : chat ? "Reply..." : "Ask anything or describe a change...";
  $("#attach-btn").disabled = !p;
  $("#composer-note").textContent = "";
  const uploading = attachments.some((a) => a.uploading);
  $("#send-btn").disabled = Boolean(busy) || !p || uploading;
  if (uploading) $("#composer-note").textContent = "Uploading attachments...";
  renderStatusbar();
}

function renderStatusbar() {
  const bar = $("#statusbar");
  if (!bar) return;
  const { pid, cid } = route();
  const p = chat ? project(pid) : currentProject();
  const AGENT_COLORS = { "": "#5b7fd6", hermes_only: "#7b5ea7", auto: "#c96442", claude: "#d97757", chatgpt: "#10a37f" };
  const agentName = pickedAgent ? nameOf(pickedAgent) : "Hermes";
  const agentColor = AGENT_COLORS[pickedAgent] || "#5b7fd6";
  const agentDot = `<span class="statusbar-agent"><span class="agent-dot" style="background:${agentColor}"></span>${esc(agentName)}</span>`;
  const model = p ? `<span class="statusbar-model">sonnet</span>` : "";
  const effort = `<span class="statusbar-effort">Normal</span>`;
  const busy = chat && isBusy(pid, cid);
  const mode = busy ? `<span class="statusbar-mode">Working</span>` : "";
  bar.innerHTML = `${agentDot}${model}${effort}${mode}`;
}

function renderEnvPanel() {
  const body = $("#env-body");
  if (!body) return;
  const { pid, cid } = route();
  const p = chat ? project(pid) : currentProject();
  if (!p) { body.innerHTML = `<p class="muted" style="padding:12px">No project selected</p>`; return; }
  const AGENT_COLORS = { claude: "#d97757", hermes: "#5b7fd6", chatgpt: "#10a37f" };
  const agentDots = state.agents.map((a) => {
    const avail = !state.unavailable[a];
    return `<div class="env-row"><span class="env-agent-dot" style="background:${AGENT_COLORS[a] || "var(--faint)"}"></span><span>${esc(nameOf(a))}</span><span class="status-dot ${avail ? "available" : "unavailable"}"></span></div>`;
  }).join("");
  const busy = chat && isBusy(pid, cid);
  const contextPct = busy ? Math.min(95, 20 + Math.random() * 60) : 0;
  body.innerHTML = `
    <div class="env-section"><div class="env-label">Project</div><div class="env-value">${esc(p.path)}</div></div>
    <div class="env-section"><div class="env-label">Default coder</div><div class="env-value">${esc(nameOf(defaultCoder(p)))}</div></div>
    <div class="env-section"><div class="env-label">Agents</div>${agentDots}</div>
    <div class="env-section"><div class="env-row"><a href="#" data-panel="memory" class="env-link">Instructions / Memory</a></div></div>
    <div class="env-section"><div class="env-label">Auto-commit</div><div class="env-row"><span class="env-toggle-label">Enabled</span></div></div>
    ${busy ? `<div class="env-section"><div class="env-label">Context</div><div class="env-context-bar"><div class="env-context-fill" style="width:${contextPct.toFixed(0)}%"></div></div><div class="env-value">${contextPct.toFixed(0)}%</div></div>` : ""}
    <div class="env-section"><div class="env-row"><a href="#" data-panel="diff" class="env-link">View changes</a></div></div>`;
}

function autosize() {
  const input = $("#input");
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 240) + "px";
}

async function send() {
  const input = $("#input");
  if (attachments.some((a) => a.uploading)) { toast("Still uploading. Send again in a moment."); return; }
  const failed = attachments.filter((a) => a.error);
  if (failed.length) { toast(`Remove the attachment that failed: ${failed[0].name}`); return; }
  const files = attachments.map((a) => a.path);
  let text = input.value.trim();
  if (!text && files.length) text = files.length === 1 ? "Take a look at the attached file." : "Take a look at the attached files.";
  if (!text || input.disabled) return;
  // Slash commands
  if (text.startsWith("/screenshot")) {
    const url = text.replace("/screenshot", "").trim() || $("#preview-url").value.trim();
    if (!url) { toast("Usage: /screenshot <url>"); input.value = ""; autosize(); return; }
    input.value = ""; autosize();
    toast("Taking screenshot...");
    try {
      const res = await api("/api/screenshot", { url });
      if (res.url) {
        const resp = await fetch(res.url);
        const blob = await resp.blob();
        addFiles([new File([blob], `screenshot-${Date.now()}.png`, { type: "image/png" })]);
        toast("Screenshot attached. Send a message to include it.");
      }
    } catch (err) { toast("Screenshot failed: " + err.message); }
    return;
  }
  if (text.startsWith("/preview")) {
    const url = text.replace("/preview", "").trim();
    if (url) $("#preview-url").value = url;
    input.value = ""; autosize();
    openPreview();
    return;
  }
  if (text.startsWith("/diff")) {
    const parts = text.replace("/diff", "").trim().split(/\s+/);
    if (parts.length < 2) { toast("Usage: /diff <before-url> <after-url>"); input.value = ""; autosize(); return; }
    input.value = ""; autosize();
    toast("Creating visual diff...");
    try {
      const res = await api("/api/visual-diff", { before: parts[0], after: parts[1] });
      if (res.diff_url) {
        loadPreview(res.diff_url);
        openPreview();
      }
    } catch (err) { toast("Diff failed: " + err.message); }
    return;
  }
  if (text.startsWith("/test-flow")) {
    toast("Test flows coming soon. Define them in project settings.");
    input.value = ""; autosize();
    return;
  }
  const { pid, cid } = route();
  $("#send-btn").disabled = true;
  try {
    if (chat) {
      await api("/api/chats/send", { project: pid, chat: cid, text, agent: pickedAgent, files });
    } else {
      const target = $("#project-pick").value || currentProject()?.id;
      const res = await api("/api/chats", { project: target, text, agent: pickedAgent, files });
      go(target, res.chat);
    }
    inputHistory.push(text);
    if (inputHistory.length > 50) inputHistory.shift();
    historyIndex = -1;
    historyDraft = "";
    input.value = "";
    clearAttachments();
    autosize();
    requestNotifPermission();
    await refresh(true);
  } catch (e) {
    toast(e.message);
  } finally {
    renderComposer();
  }
}

// ---- panels ----

function renderDiff(data) {
  if (!data.git) return `<p class="muted">This project isn't a git repository, so there's no diff. Each result card lists the files the coder changed.</p>`;
  const status = data.status.trim() ? `<pre class="status-list">${esc(data.status.trimEnd())}</pre>` : `<p class="muted">No uncommitted changes.</p>`;
  if (!data.diff.trim()) return status;
  const lines = data.diff.split("\n").map((line) => {
    let cls = "";
    if (line.startsWith("diff --git")) cls = "diff-file";
    else if (line.startsWith("+") && !line.startsWith("+++")) cls = "diff-add";
    else if (line.startsWith("-") && !line.startsWith("---")) cls = "diff-del";
    else if (line.startsWith("@@")) cls = "diff-hunk";
    return `<span class="diff-line ${cls}">${esc(line) || " "}</span>`;
  }).join("");
  return `${status}<pre class="diff">${lines}</pre>`;
}

function renderDoctor(data) {
  const agents = data.agents.map((a) => `<tr><td>${badge(a.agent)} ${esc(a.name)}</td><td>${esc(a.role)}</td>
    <td>${a.installed ? "installed" : '<span class="bad-text">not installed</span>'}</td>
    <td>${esc(a.login)}${a.limited ? `<div class="bad-text">${esc(a.limited)}</div>` : ""}</td></tr>`).join("");
  const projects = data.projects.map((p) => `<tr><td>${esc(p.name)}</td><td class="muted">${esc(p.path)}</td>
    <td>${p.exists ? (p.git ? "git" : "no git") : '<span class="bad-text">missing</span>'}</td><td>${esc(p.coders.map(nameOf).join(", "))}</td></tr>`).join("");
  return `<h3>Agents</h3><table class="table">${agents}</table><h3>Projects</h3><table class="table">${projects}</table>`;
}

function renderSettings(p) {
  const order = (c) => (p.coders.includes(c) ? p.coders.indexOf(c) : 99);
  const coders = state.coders.slice().sort((a, b) => order(a) - order(b));
  return `<form class="settings" data-project="${esc(p.id)}">
    <label>Name<input name="name" value="${esc(p.name)}"></label>
    <label>Folder<input value="${esc(p.path)}" disabled></label>
    <label>Default coder<select name="coder">${coders.map((c) => `<option value="${esc(c)}"${c === p.coders[0] ? " selected" : ""}>${esc(nameOf(c))}</option>`).join("")}</select></label>
    <p class="muted">If the default coder hits a usage limit, the other one takes over.</p>
    <label>Check command <span class="muted">(runs after every coding turn; leave empty for none)</span><input name="check" value="${esc(p.check || "")}"></label>
    <label>Deploy command <span class="muted">(runs after successful changes to go live; leave empty for none)</span><input name="deploy" value="${esc(p.deploy || "")}"></label>
    <label>Preview URL <span class="muted">(for live preview and auto-screenshots after changes)</span><input name="preview_url" value="${esc(p.preview_url || "")}" placeholder="http://localhost:3000"></label>
    <label>Preview pages <span class="muted">(comma-separated paths to screenshot, e.g. /,/login,/dashboard)</span><input name="preview_pages" value="${esc((p.preview_pages || []).join(", "))}" placeholder="/"></label>
    ${p.notes ? `<p class="muted">Project rules: ${esc(p.notes)}</p>` : ""}
    <button type="submit" class="btn primary">Save</button></form>`;
}

function shortModel(m) {
  const slash = m.lastIndexOf("/");
  const name = slash >= 0 ? m.slice(slash + 1) : m;
  return name.replace(/:free$/, "");
}

function renderModels(data) {
  const agents = Object.entries(data);
  if (!agents.length) return `<p class="muted">No agents have model options configured.</p>`;
  return agents.map(([agent, info]) => {
    const options = info.models.map((m) => {
      const label = shortModel(m);
      const active = info.selected === m;
      return `<button type="button" class="model-btn${active ? " active" : ""}" data-set-model="${esc(agent)}|${esc(m)}">${badge(agent)} ${esc(label)}</button>`;
    }).join("");
    const current = info.selected ? shortModel(info.selected) : "default";
    return `<div class="model-group">
      <div class="model-agent">${badge(agent)} ${esc(nameOf(agent))} <span class="muted">- ${esc(current)}</span></div>
      <div class="model-options">${options}</div>
      ${info.selected ? `<button type="button" class="btn small" data-set-model="${esc(agent)}|">Reset to default</button>` : ""}
    </div>`;
  }).join("");
}

async function setModel(agent, model) {
  try {
    const res = await api("/api/models/set", { agent, model: model || null });
    state.models = res.models;
    if ($("#panel").dataset.kind === "models") {
      $("#panel-body").innerHTML = renderModels(res.models);
    }
    toast(`${nameOf(agent)} model ${model ? "set to " + shortModel(model) : "reset to default"}`);
  } catch (e) {
    toast(e.message);
  }
}

async function openPanel(kind, pid) {
  const p = project(pid) || (chat ? project(route().pid) : currentProject());
  const titles = { diff: `Changes${p ? " in " + p.name : ""}`, memory: `Memory${p ? " for " + p.name : ""}`, doctor: "Agents and projects", settings: `${p ? p.name : ""} settings`, models: "Agent models" };
  $("#panel-title").textContent = titles[kind];
  $("#panel-body").innerHTML = `<p class="muted">Loading...</p>`;
  $("#panel").hidden = false;
  $("#panel").dataset.kind = kind;
  try {
    if (kind === "diff") $("#panel-body").innerHTML = p ? renderDiff(await api(`/api/diff?project=${encodeURIComponent(p.id)}`)) : "";
    else if (kind === "memory") $("#panel-body").innerHTML = p ? `<pre>${esc((await api(`/api/memory?project=${encodeURIComponent(p.id)}`)).text)}</pre>` : "";
    else if (kind === "doctor") $("#panel-body").innerHTML = renderDoctor(await api("/api/doctor"));
    else if (kind === "settings") $("#panel-body").innerHTML = p ? renderSettings(p) : "";
    else if (kind === "models") $("#panel-body").innerHTML = renderModels(state.models || {});
  } catch (e) {
    $("#panel-body").innerHTML = `<p class="muted">${esc(e.message)}</p>`;
  }
}

// ---- data loop ----

async function refresh(force = false) {
  try {
    const next = await api("/api/state");
    const { pid, cid } = route();
    let nextChat = null;
    if (pid && cid) {
      try { nextChat = await api(`/api/chat?project=${encodeURIComponent(pid)}&chat=${encodeURIComponent(cid)}`); }
      catch { nextChat = null; }
    }
    const key = JSON.stringify(next);
    const prevModels = state.models;
    state = next;
    if (!state.models) state.models = prevModels;
    if (!state.models) {
      try { state.models = await api("/api/models"); } catch {}
    }
    chat = nextChat;
    if (key !== lastStateKey || force) {
      lastStateKey = key;
      renderSidebar();
      renderHead();
      renderEnvPanel();
    }
    renderMessages(force);
    renderStatusbar();
    checkNotifications();
    updateTitle();
    updateActiveBadge();
  } catch (e) {
    toast(e.message);
  }
  clearTimeout(pollTimer);
  pollTimer = setTimeout(refresh, state.running.length ? 800 : 4000);
}

async function deleteChat(pid, cid) {
  const summary = chatSummary(pid, cid);
  const title = summary ? summary.title : "this chat";
  if (isBusy(pid, cid)) { toast("Stop the chat before deleting it."); return; }
  if (!confirm(`Delete "${title}"? This can't be undone.`)) return;
  try {
    await api("/api/chats/delete", { project: pid, chat: cid });
    if (route().cid === cid) go(pid);
    toast("Chat deleted.");
    await refresh(true);
  } catch (err) { toast(err.message); }
}

// ---- events ----

// ---- copy & run button handlers ----
document.addEventListener("click", async (e) => {
  const copyBtn = e.target.closest(".copy-btn");
  if (copyBtn) {
    const pre = document.getElementById(copyBtn.dataset.copy);
    if (pre) {
      navigator.clipboard.writeText(pre.textContent).then(() => {
        copyBtn.textContent = "Copied";
        copyBtn.classList.add("copied");
        setTimeout(() => { copyBtn.textContent = "Copy"; copyBtn.classList.remove("copied"); }, 1500);
      });
    }
    return;
  }
  const copyMsgBtn = e.target.closest(".copy-msg");
  if (copyMsgBtn) {
    const body = copyMsgBtn.closest(".msg-body")?.querySelector(".body");
    if (body) {
      navigator.clipboard.writeText(body.innerText).then(() => {
        copyMsgBtn.classList.add("copied");
        setTimeout(() => copyMsgBtn.classList.remove("copied"), 1500);
      });
    }
    return;
  }
  const showMore = e.target.closest(".show-more-btn");
  if (showMore) {
    const wrap = showMore.previousElementSibling;
    if (wrap?.classList.contains("collapsible-msg")) {
      wrap.classList.toggle("collapsed");
      showMore.textContent = wrap.classList.contains("collapsed") ? "Show more" : "Show less";
    }
    return;
  }
  const retryBtn = e.target.closest(".retry-msg");
  if (retryBtn) {
    const text = retryBtn.dataset.retry;
    if (text) { $("#input").value = text; autosize(); $("#input").focus(); }
    return;
  }
  const runBtn = e.target.closest(".run-btn");
  if (runBtn) {
    const pre = document.getElementById(runBtn.dataset.run);
    if (!pre) return;
    const code = pre.textContent;
    const lang = runBtn.dataset.lang || "";
    const pid = currentProject()?.id;
    runBtn.textContent = "Running...";
    runBtn.disabled = true;
    try {
      const res = await api("/api/exec", { code, lang, project: pid });
      const block = pre.closest(".code-block");
      let output = block.querySelector(".run-output");
      if (!output) { output = document.createElement("pre"); output.className = "run-output"; block.appendChild(output); }
      const stdout = (res.stdout || "").trim();
      const stderr = (res.stderr || "").trim();
      const combined = [stdout, stderr].filter(Boolean).join("\n");
      if (res.ok) {
        output.textContent = combined || "(completed, no output)";
      } else {
        output.textContent = combined ? `${combined}\n\nexit code ${res.code}` : `exit code ${res.code}`;
      }
      output.classList.toggle("run-error", !res.ok);
      output.classList.toggle("run-ok", res.ok && !!combined);
      runBtn.textContent = res.ok ? "Done" : "Failed";
    } catch (err) {
      const block = pre.closest(".code-block");
      let output = block.querySelector(".run-output");
      if (!output) { output = document.createElement("pre"); output.className = "run-output"; block.appendChild(output); }
      output.textContent = err.message || "Failed to run";
      output.classList.add("run-error");
      runBtn.textContent = "Error";
    }
    setTimeout(() => { runBtn.textContent = "Run"; runBtn.disabled = false; }, 3000);
    return;
  }
});

// ---- scroll-to-bottom FAB ----
let userScrolledUp = false;
const msgBox = $("#messages");

function ensureScrollFab() {
  if (document.getElementById("scroll-fab")) return;
  const wrapper = msgBox.parentElement;
  wrapper.style.position = "relative";
  const fab = document.createElement("button");
  fab.id = "scroll-fab";
  fab.className = "scroll-fab";
  fab.type = "button";
  fab.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 16l-6-6h12z" fill="currentColor"/></svg><span class="fab-badge" id="fab-badge" hidden></span>';
  fab.addEventListener("click", () => { msgBox.scrollTop = msgBox.scrollHeight; userScrolledUp = false; fab.classList.remove("visible"); });
  wrapper.appendChild(fab);
}

msgBox.addEventListener("scroll", () => {
  const gap = msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight;
  userScrolledUp = gap > 200;
  const fab = document.getElementById("scroll-fab");
  if (fab) {
    fab.classList.toggle("visible", userScrolledUp);
    const badge = document.getElementById("fab-badge");
    if (badge && userScrolledUp) {
      const msgs = msgBox.querySelectorAll(".msg");
      const bottom = msgBox.scrollTop + msgBox.clientHeight;
      let below = 0;
      msgs.forEach((m) => { if (m.offsetTop > bottom) below++; });
      badge.textContent = below;
      badge.hidden = below === 0;
    } else if (badge) { badge.hidden = true; }
  }
});

// ---- browser notifications ----
let lastBusy = {};
function checkNotifications() {
  if (document.hidden && "Notification" in window && Notification.permission === "granted") {
    for (const p of state.projects) {
      for (const c of p.chats) {
        const key = `${p.id}/${c.id}`;
        if (lastBusy[key] && c.status === "idle") {
          new Notification(`${c.title}`, { body: `${nameOf(c.last_agent || "Agent")} finished in ${p.name}`, tag: key });
        }
        lastBusy[key] = ["running", "queued"].includes(c.status);
      }
    }
  } else {
    for (const p of state.projects) {
      for (const c of p.chats) {
        lastBusy[`${p.id}/${c.id}`] = ["running", "queued"].includes(c.status);
      }
    }
  }
}

function updateTitle() {
  const running = state.running.length;
  const base = chat ? chat.title : "Agents";
  document.title = running > 0 ? `(${running}) ${base}` : base;
}

// request notification permission on first send
function requestNotifPermission() {
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
}

document.addEventListener("click", async (e) => {
  const el = e.target.closest("button, .tip");
  if (!el || (el.type === "submit" && el.closest("form"))) return;
  if (el.id === "new-chat") {
    const pid = appMode === "marketing" ? "__marketing__" : (currentProject()?.id || "");
    go(pid);
    $("#input").focus();
    return;
  }
  if (el.id === "menu-btn") { $(".app").classList.add("nav-open"); return; }
  if (el.id === "topbar-mkt-btn") { toggleMarketingOverlay(); return; }
  if (el.id === "marketing-close") { toggleMarketingOverlay(false); return; }
  if (el.id === "env-toggle") { const ep = $("#env-panel"); ep.classList.toggle("open"); return; }
  if (el.id === "env-close") { $("#env-panel").classList.remove("open"); return; }
  if (el.id === "nav-search") { $("#search").focus(); return; }
  if (el.id === "head-more") { const m = $("#head-menu"); if (m) m.hidden = !m.hidden; return; }
  if (el.id === "panel-close") { $("#panel").hidden = true; return; }
  if (el.id === "term-toggle") { $("#term-drawer").hidden ? openTerminal() : closeTerminal(); return; }
  if (el.id === "term-close") { closeTerminal(); return; }
  if (el.id === "theme-toggle") {
    const themes = ["system", "light", "dark"];
    const cur = getTheme();
    const next = themes[(themes.indexOf(cur) + 1) % themes.length];
    setTheme(next);
    el.querySelector(".theme-label").textContent = next === "system" ? "System" : next === "light" ? "Light" : "Dark";
    return;
  }
  if (el.id === "install" && installPrompt) { installPrompt.prompt(); installPrompt = null; el.hidden = true; return; }
  if (el.id === "add-project") {
    const path = prompt("Full path of the project folder (for example /Users/you/stockbot):");
    if (!path) return;
    try {
      const res = await api("/api/projects", { path: path.trim() });
      await refresh(true);
      go(res.project);
      openPanel("settings", res.project);
    } catch (err) { toast(err.message); }
    return;
  }
  if (el.id === "delete-selected") { deleteSelectedChats(); return; }
  if (el.id === "cancel-multi") { multiSelectMode = false; selectedChats.clear(); renderSidebar(); return; }
  if (el.dataset.open) {
    if (multiSelectMode) {
      const key = el.dataset.open;
      if (selectedChats.has(key)) selectedChats.delete(key); else selectedChats.add(key);
      renderSidebar();
      return;
    }
    const [p, c] = el.dataset.open.split("|"); searchResults = null; $("#search").value = ""; go(p, c); return;
  }
  if (el.dataset.toggle) {
    collapsed[el.dataset.toggle] = !collapsed[el.dataset.toggle];
    try { localStorage.setItem("collapsed", JSON.stringify(collapsed)); } catch { /* private mode */ }
    renderSidebar();
    return;
  }
  if (el.dataset.new) { go(el.dataset.new); $("#input").focus(); return; }
  if (el.id === "attach-btn") { $("#file-input").click(); return; }
  if (el.dataset.remove) { removeAttachment(el.dataset.remove); return; }
  if (el.dataset.delete) { const [p, c] = el.dataset.delete.split("|"); deleteChat(p, c); return; }
  if (el.dataset.setModel) { const [a, m] = el.dataset.setModel.split("|"); setModel(a, m); return; }
  if (el.dataset.settings) { openPanel("settings", el.dataset.settings); return; }
  if (el.dataset.panel) { openPanel(el.dataset.panel); return; }
  if (el.id === "agent-dropdown-trigger" || el.closest("#agent-dropdown-trigger")) {
    const menu = $("#agent-dropdown-menu");
    if (menu) { menu.hidden = !menu.hidden; }
    return;
  }
  if (el.dataset.agent !== undefined && el.closest("#agent-pick")) {
    pickedAgent = el.dataset.agent;
    const menu = $("#agent-dropdown-menu");
    if (menu) menu.hidden = true;
    renderComposer(); $("#input").focus(); return;
  }
  if (el.dataset.tip) { $("#input").value = el.dataset.tip; autosize(); $("#input").focus(); return; }
  const action = el.dataset.action;
  const { pid, cid } = route();
  if (!action || !chat) return;
  const hm = $("#head-menu"); if (hm) hm.hidden = true;
  try {
    if (action === "stop") {
      const res = await api("/api/chats/stop", { project: pid, chat: cid });
      toast(res.result === "cancelled" ? "Removed from the queue." : "Stopping...");
    } else if (action === "pin") {
      await api("/api/chats/update", { project: pid, chat: cid, pinned: !chat.pinned });
    } else if (action === "archive") {
      await api("/api/chats/update", { project: pid, chat: cid, archived: !chat.archived });
      if (!chat.archived) go(pid);
    } else if (action === "delete") {
      return deleteChat(pid, cid);
    } else if (action === "rename") {
      const title = prompt("Chat name:", chat.title);
      if (title && title.trim()) await api("/api/chats/update", { project: pid, chat: cid, title: title.trim() });
    } else if (action === "export") {
      exportChat();
    } else if (action === "density") {
      setDensity(densityMode === "comfortable" ? "compact" : "comfortable");
      renderHead();
    } else if (action === "sound") {
      toggleNotifSound();
    } else if (action === "multi-delete") {
      toggleMultiSelect();
    } else if (action === "screenshot") {
      const url = prompt("URL to screenshot:", "http://localhost:3000");
      if (url) {
        toast("Taking screenshot...");
        try {
          const res = await api("/api/screenshot", { url: url.trim() });
          if (res.url) toast("Screenshot saved");
        } catch (err) { toast("Screenshot failed: " + err.message); }
      }
      return;
    }
    await refresh(true);
  } catch (err) { toast(err.message); }
});

document.addEventListener("submit", async (e) => {
  if (e.target.id === "composer") { e.preventDefault(); send(); return; }
  if (!e.target.matches("form.settings")) return;
  e.preventDefault();
  const form = e.target;
  const pid = form.dataset.project;
  const p = project(pid);
  const first = form.coder.value;
  const coders = [first, ...state.coders.filter((c) => c !== first)];
  try {
    const previewPages = (form.preview_pages?.value || "").split(",").map((s) => s.trim()).filter(Boolean);
    await api("/api/projects/update", {
      project: pid, name: form.elements.name.value.trim() || p.name, coders, check: form.check.value,
      deploy: form.deploy?.value || "",
      preview_url: form.preview_url?.value?.trim() || "",
      preview_pages: previewPages.length ? previewPages : undefined,
    });
    toast("Saved.");
    await refresh(true);
  } catch (err) { toast(err.message); }
});

let searchTimer;
$("#search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  searchTimer = setTimeout(async () => {
    if (!q) { searchResults = null; renderSidebar(); return; }
    try { searchResults = (await api(`/api/search?q=${encodeURIComponent(q)}`)).results; renderSidebar(); }
    catch (err) { toast(err.message); }
  }, 200);
});
$("#project-pick").addEventListener("change", (e) => go(e.target.value));
$("#scrim").addEventListener("click", () => $(".app").classList.remove("nav-open"));
$("#input").addEventListener("input", autosize);
$("#file-input").addEventListener("change", (e) => {
  [...e.target.files].forEach((f) => attach(f));
  e.target.value = "";
  $("#input").focus();
});
$("#input").addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length) return;
  e.preventDefault();  // a pasted screenshot becomes an attachment, not text
  files.forEach((f) => attach(f, true));
});
let dragDepth = 0;
const mainEl = document.querySelector(".main");
mainEl.addEventListener("dragenter", (e) => {
  if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
  e.preventDefault();
  dragDepth += 1;
  $("#composer-box").classList.add("dragging");
});
mainEl.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types || [])].includes("Files")) e.preventDefault(); });
mainEl.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $("#composer-box").classList.remove("dragging");
});
mainEl.addEventListener("drop", (e) => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  dragDepth = 0;
  $("#composer-box").classList.remove("dragging");
  if ($("#input").disabled) { toast("Wait for this chat to finish, then attach."); return; }
  [...e.dataTransfer.files].forEach((f) => attach(f));
  $("#input").focus();
});
const inputHistory = [];
let historyIndex = -1;
let historyDraft = "";
$("#input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); return; }
  if (e.key === "ArrowUp" && !e.shiftKey && $("#input").value === "") {
    if (inputHistory.length && historyIndex < inputHistory.length - 1) {
      if (historyIndex === -1) historyDraft = $("#input").value;
      historyIndex++;
      $("#input").value = inputHistory[inputHistory.length - 1 - historyIndex];
      autosize();
    }
    e.preventDefault(); return;
  }
  if (e.key === "ArrowDown" && !e.shiftKey && historyIndex >= 0) {
    historyIndex--;
    $("#input").value = historyIndex >= 0 ? inputHistory[inputHistory.length - 1 - historyIndex] : historyDraft;
    autosize();
    e.preventDefault(); return;
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    const modal = document.getElementById("shortcut-modal");
    if (modal) { modal.remove(); return; }
    const ctx = document.getElementById("ctx-menu");
    if (ctx) { ctx.remove(); return; }
    $("#panel").hidden = true; $(".app").classList.remove("nav-open");
  }
  if ((e.metaKey || e.ctrlKey) && e.key === "/") { e.preventDefault(); toggleShortcutModal(); }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && chat) { e.preventDefault(); toggleChatSearch(); }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e") { e.preventDefault(); showChatSwitcher(); }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#search").focus(); }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") { e.preventDefault(); go(currentProject()?.id || ""); $("#input").focus(); }
  if (e.ctrlKey && e.key === "`") { e.preventDefault(); $("#term-drawer").hidden ? openTerminal() : closeTerminal(); }
  if ((e.metaKey || e.ctrlKey) && e.key === "\\") { e.preventDefault(); toggleFocusMode(); }
});
window.addEventListener("hashchange", () => {
  chat = null;
  lastChatKey = "";
  refresh(true);
  if (!$("#term-drawer").hidden) openTerminal();  // follow the project switch
});

// ---- interactive terminal (xterm.js over a WebSocket to the project's shell) ----
let term = null;
let fit = null;
let ws = null;
let termPid = null;

function termTheme() {
  const theme = getTheme();
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  return dark
    ? { background: "#1a1918", foreground: "#ecebe8", cursor: "#d97757", selectionBackground: "#3a3836" }
    : { background: "#ffffff", foreground: "#1f1e1c", cursor: "#c96442", selectionBackground: "#e4e1dc" };
}

function openTerminal() {
  const p = currentProject();
  if (!p) { toast("Add a project folder first."); return; }
  if (typeof Terminal === "undefined") { toast("Terminal failed to load."); return; }
  $("#term-drawer").hidden = false;
  if (!term) {
    term = new Terminal({ fontSize: 13, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      cursorBlink: true, scrollback: 8000, theme: termTheme() });
    fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open($("#term-body"));
    term.onData((d) => { if (ws && ws.readyState === 1) ws.send(new TextEncoder().encode(d)); });
    new ResizeObserver(() => fitTerm()).observe($("#term-body"));
  }
  $("#term-title").textContent = `Terminal - ${p.name}`;
  connectTerm(p.id);
  requestAnimationFrame(() => { fitTerm(); term.focus(); });
}

function closeTerminal() {
  $("#term-drawer").hidden = true;
  if (ws) { ws.close(); ws = null; }
}

function fitTerm() {
  if (!term || $("#term-drawer").hidden) return;
  try { fit.fit(); } catch { /* not mounted yet */ }
  sendResize();
}

function sendResize() {
  if (ws && ws.readyState === 1 && term) ws.send(JSON.stringify({ resize: [term.cols, term.rows] }));
}

function connectTerm(pid) {
  if (ws && termPid === pid && ws.readyState <= 1) return;
  if (ws) ws.close();
  termPid = pid;
  if (term) term.reset();
  $("#term-status").textContent = "connecting...";
  ws = new WebSocket(`ws://${location.host}/ws/terminal?project=${encodeURIComponent(pid)}`);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => { $("#term-status").textContent = ""; sendResize(); };
  ws.onmessage = (e) => { if (term) term.write(new Uint8Array(e.data)); };
  ws.onclose = () => { $("#term-status").textContent = $("#term-drawer").hidden ? "" : "disconnected - reopen to reconnect"; };
  ws.onerror = () => { $("#term-status").textContent = "connection failed"; };
}
// ---- live preview ----

function openPreview() {
  const drawer = $("#preview-drawer");
  drawer.hidden = false;
  const p = chat ? project(route().pid) : currentProject();
  const url = $("#preview-url").value.trim();
  if (!url && p) {
    $("#preview-url").value = p.preview_url || "http://localhost:3000";
  }
  if ($("#preview-url").value) loadPreview($("#preview-url").value);
}

function closePreview() {
  $("#preview-drawer").hidden = true;
  $("#preview-frame").src = "about:blank";
}

function loadPreview(url) {
  if (!url) return;
  if (!url.startsWith("http")) url = "http://" + url;
  $("#preview-url").value = url;
  $("#preview-frame").src = url;
}

function resizePreview() {
  const [w, h] = ($("#preview-size").value || "100%|100%").split("|");
  const frame = $("#preview-frame");
  frame.style.width = w;
  frame.style.maxWidth = "100%";
  frame.style.height = h === "100%" ? "100%" : h;
}

async function takeScreenshot() {
  const url = $("#preview-url").value.trim();
  if (!url) { toast("Enter a URL first"); return; }
  toast("Taking screenshot...");
  try {
    const res = await api("/api/screenshot", { url });
    if (res.url) {
      // Add as an attachment to the current chat
      const name = `screenshot-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.png`;
      const resp = await fetch(res.url);
      const blob = await resp.blob();
      const file = new File([blob], name, { type: "image/png" });
      addFiles([file]);
      toast("Screenshot attached. Send a message to include it.");
    }
  } catch (e) {
    toast("Screenshot failed: " + e.message);
  }
}

// Preview event handlers
document.addEventListener("click", (e) => {
  const el = e.target.closest("button, select");
  if (!el) return;
  if (el.id === "preview-toggle") { $("#preview-drawer").hidden ? openPreview() : closePreview(); return; }
  if (el.id === "preview-close") { closePreview(); return; }
  if (el.id === "preview-go") { loadPreview($("#preview-url").value.trim()); return; }
  if (el.id === "preview-refresh") { const f = $("#preview-frame"); f.src = f.src; return; }
  if (el.id === "preview-screenshot") { takeScreenshot(); return; }
  if (el.id === "preview-back") { try { $("#preview-frame").contentWindow.history.back(); } catch { /* cross-origin */ } return; }
});
$("#preview-url").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); loadPreview(e.target.value.trim()); } });
$("#preview-size").addEventListener("change", resizePreview);

document.addEventListener("mousedown", (e) => { const m = $("#head-menu"); if (m && !m.hidden && !e.target.closest("#head-more, #head-menu")) m.hidden = true; });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh();
  else {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(refresh, 15000);
  }
});
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; $("#install").hidden = false; });
window.addEventListener("appinstalled", () => { $("#install").hidden = true; });
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

// ---- offline indicator ----
function updateOnlineStatus() {
  let banner = document.getElementById("offline-banner");
  if (!navigator.onLine) {
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "offline-banner";
      banner.className = "offline-banner";
      banner.textContent = "You're offline. Changes won't sync until you reconnect.";
      document.body.prepend(banner);
    }
  } else if (banner) {
    banner.remove();
  }
}
window.addEventListener("online", () => { updateOnlineStatus(); refresh(); });
window.addEventListener("offline", updateOnlineStatus);
updateOnlineStatus();

// ---- keyboard shortcut help modal ----
function toggleShortcutModal() {
  let modal = document.getElementById("shortcut-modal");
  if (modal) { modal.remove(); return; }
  const isMac = /Mac/.test(navigator.platform);
  const mod = isMac ? "Cmd" : "Ctrl";
  const shortcuts = [
    [mod + "+N", "New chat"],
    [mod + "+K", "Search chats"],
    [mod + "+E", "Switch chat"],
    [mod + "+F", "Find in chat"],
    [mod + "+/", "Keyboard shortcuts"],
    ["Ctrl+`", "Toggle terminal"],
    ["Escape", "Close panel/modal"],
    ["Enter", "Send message"],
    ["Shift+Enter", "New line"],
    [mod + "+D", "Resend last message"],
    [mod + "+Shift+C", "Copy last code block"],
    [mod + "+\\", "Focus mode"],
    [mod + "+Backspace", "Clear input"],
    [mod + "+Shift+P", "Command palette"],
    [mod + "+Shift+E", "Export all chats"],
    [mod + "+.", "Stop running agent"],
    ["Up/Down", "Input history"],
    ["Double-click chat", "Rename"],
  ];
  modal = document.createElement("div");
  modal.id = "shortcut-modal";
  modal.className = "shortcut-modal";
  modal.innerHTML = `<div class="shortcut-dialog">
    <div class="shortcut-header"><h3>Keyboard shortcuts</h3><button type="button" class="icon-btn" id="shortcut-close">&times;</button></div>
    <div class="shortcut-list">${shortcuts.map(([key, desc]) =>
      `<div class="shortcut-row"><span class="shortcut-desc">${esc(desc)}</span><kbd class="shortcut-key">${esc(key)}</kbd></div>`
    ).join("")}</div>
  </div>`;
  document.body.appendChild(modal);
  modal.addEventListener("click", (e) => { if (e.target === modal || e.target.id === "shortcut-close") modal.remove(); });
}

// ---- right-click context menu on chats ----
document.addEventListener("contextmenu", (e) => {
  const task = e.target.closest(".task[data-open]");
  if (!task) return;
  e.preventDefault();
  const old = document.getElementById("ctx-menu");
  if (old) old.remove();
  const [pid, cid] = task.dataset.open.split("|");
  const summary = chatSummary(pid, cid);
  if (!summary) return;
  const menu = document.createElement("div");
  menu.id = "ctx-menu";
  menu.className = "ctx-menu";
  menu.style.left = e.clientX + "px";
  menu.style.top = e.clientY + "px";
  menu.innerHTML = [
    `<button data-ctx="pin">${summary.pinned ? "Unpin" : "Pin"}</button>`,
    `<button data-ctx="rename">Rename</button>`,
    `<button data-ctx="delete" class="bad-text">Delete</button>`,
  ].join("");
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) menu.style.left = (window.innerWidth - rect.width - 8) + "px";
  if (rect.bottom > window.innerHeight) menu.style.top = (window.innerHeight - rect.height - 8) + "px";
  const handler = async (ev) => {
    const btn = ev.target.closest("[data-ctx]");
    if (!btn) { if (!ev.target.closest("#ctx-menu")) { menu.remove(); document.removeEventListener("mousedown", handler); } return; }
    menu.remove();
    document.removeEventListener("mousedown", handler);
    if (btn.dataset.ctx === "pin") {
      await api("/api/chats/update", { project: pid, chat: cid, pinned: !summary.pinned });
      refresh(true);
    } else if (btn.dataset.ctx === "rename") {
      const title = prompt("Rename chat:", summary.title);
      if (title && title.trim()) { await api("/api/chats/update", { project: pid, chat: cid, title: title.trim() }); refresh(true); }
    } else if (btn.dataset.ctx === "delete") {
      deleteChat(pid, cid);
    }
  };
  setTimeout(() => document.addEventListener("mousedown", handler), 0);
});

// ---- typing indicator dots (replaces spinner text) ----
// Handled via CSS animation on .typing-dots spans

// ---- auto-focus input on chat switch ----
window.addEventListener("hashchange", () => {
  requestAnimationFrame(() => { const inp = $("#input"); if (inp && !inp.disabled) inp.focus(); });
}, { capture: false });

// ---- theme toggle (light/dark/system) ----
function getTheme() {
  try { return localStorage.getItem("theme") || "system"; } catch { return "system"; }
}
function setTheme(t) {
  try { localStorage.setItem("theme", t); } catch { /* private mode */ }
  document.documentElement.classList.add("theme-transition");
  if (t === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", t);
  if (term) term.options.theme = termTheme();
  setTimeout(() => document.documentElement.classList.remove("theme-transition"), 400);
}
setTheme(getTheme());
{ const t = getTheme(); const lbl = document.querySelector(".theme-label"); if (lbl) lbl.textContent = t === "system" ? "System" : t === "light" ? "Light" : "Dark"; }

// ---- double-click rename chat ----
document.addEventListener("dblclick", (e) => {
  const task = e.target.closest(".task[data-open]");
  if (!task) return;
  const [pid, cid] = task.dataset.open.split("|");
  const summary = chatSummary(pid, cid);
  if (!summary) return;
  const oldTitle = summary.title;
  const title = prompt("Rename chat:", oldTitle);
  if (!title || !title.trim() || title.trim() === oldTitle) return;
  api("/api/chats/update", { project: pid, chat: cid, title: title.trim() }).then(() => {
    toastUndo(`Renamed to "${title.trim()}"`, () => {
      api("/api/chats/update", { project: pid, chat: cid, title: oldTitle }).then(() => refresh(true));
    });
    refresh(true);
  }).catch((err) => toast(err.message));
});

function toastUndo(message, undoFn) {
  const el = $("#toast");
  el.innerHTML = esc(message) + `<button type="button" class="toast-undo">Undo</button>`;
  el.hidden = false;
  clearTimeout(toastTimer);
  const handler = () => { undoFn(); el.hidden = true; el.removeEventListener("click", handler); };
  el.querySelector(".toast-undo").addEventListener("click", handler);
  toastTimer = setTimeout(() => { el.hidden = true; }, 6000);
}

// ---- active chat count in sidebar brand ----
function updateActiveBadge() {
  const count = state.running.length;
  let badge = document.getElementById("active-count");
  const parent = $(".sidebar-top") || $(".brand");
  if (!parent) return;
  if (count > 0) {
    if (!badge) {
      badge = document.createElement("span");
      badge.id = "active-count";
      badge.className = "active-count";
      parent.appendChild(badge);
    }
    badge.textContent = count;
  } else if (badge) {
    badge.remove();
  }
}

// ---- drag-to-resize sidebar ----
{
  const sidebar = document.querySelector(".sidebar");
  const handle = document.createElement("div");
  handle.className = "resize-handle";
  sidebar.appendChild(handle);
  let startX, startW;
  handle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    startX = e.clientX;
    startW = sidebar.offsetWidth;
    const onMove = (ev) => {
      const w = Math.max(180, Math.min(480, startW + ev.clientX - startX));
      sidebar.style.width = w + "px";
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      try { localStorage.setItem("sidebarWidth", sidebar.style.width); } catch {}
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
  try { const saved = localStorage.getItem("sidebarWidth"); if (saved) sidebar.style.width = saved; } catch {}
}

// ---- character count in composer ----
const charCount = document.createElement("span");
charCount.className = "char-count";
charCount.textContent = "";
$("#composer-box").querySelector(".composer-row").appendChild(charCount);
$("#input").addEventListener("input", () => {
  const len = $("#input").value.length;
  charCount.textContent = len > 100 ? `${len}` : "";
  charCount.classList.toggle("warn", len > 4000);
});

// ---- export chat as markdown ----
function exportChat() {
  if (!chat) return;
  const lines = [`# ${chat.title}\n`];
  for (const m of chat.messages) {
    if (m.role === "user") lines.push(`## You\n${m.text}\n`);
    else if (m.role === "agent") {
      const name = nameOf(m.agent || "agent");
      const text = hideCodexDiagnostics(m.text || "", m.agent);
      lines.push(`## ${name} (${m.step || "message"})\n${text}\n`);
    } else if (m.role === "result") {
      const files = (m.files || []).join(", ");
      lines.push(`## Result\n${m.ok ? "Done" : "Failed"}: ${files || m.reason || ""}\n${m.summary || ""}\n`);
    } else if (m.role === "note") {
      lines.push(`> ${m.text}\n`);
    }
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${chat.title.replace(/[^a-z0-9]+/gi, "-").slice(0, 50)}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast("Chat exported.");
}

// ---- agent response time ----
function elapsedTime(messages) {
  if (!messages || messages.length < 2) return "";
  const userMsg = [...messages].reverse().find(m => m.role === "user" && m.ts);
  const lastAgent = [...messages].reverse().find(m => (m.role === "agent" || m.role === "result") && m.ts && !m.live);
  if (!userMsg || !lastAgent) return "";
  const ms = new Date(lastAgent.ts) - new Date(userMsg.ts);
  if (ms < 1000) return "";
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

// ---- scroll position memory per chat ----
const scrollPositions = {};
{
  const box = $("#messages");
  let lastRouteKey = "";
  box.addEventListener("scroll", () => {
    const r = route();
    const key = `${r.pid}/${r.cid}`;
    if (key !== "/") scrollPositions[key] = box.scrollTop;
  });
  window.addEventListener("hashchange", () => {
    const r = route();
    const key = `${r.pid}/${r.cid}`;
    if (key !== lastRouteKey && key !== "/") {
      requestAnimationFrame(() => {
        const saved = scrollPositions[key];
        if (saved !== undefined) box.scrollTop = saved;
      });
    }
    lastRouteKey = key;
  });
}

// ---- notification sound toggle ----
let notifSoundEnabled = false;
try { notifSoundEnabled = localStorage.getItem("notifSound") === "1"; } catch {}
function playNotifSound() {
  if (!notifSoundEnabled) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 880;
    osc.type = "sine";
    gain.gain.value = 0.08;
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.3);
  } catch {}
}
function toggleNotifSound() {
  notifSoundEnabled = !notifSoundEnabled;
  try { localStorage.setItem("notifSound", notifSoundEnabled ? "1" : "0"); } catch {}
  toast(notifSoundEnabled ? "Notification sound on" : "Notification sound off");
  if (notifSoundEnabled) playNotifSound();
}
{
  let prevRunning = new Set();
  setInterval(() => {
    const nowRunning = new Set(state.running.map(r => `${r.project}/${r.chat}`));
    for (const key of prevRunning) {
      if (!nowRunning.has(key)) playNotifSound();
    }
    prevRunning = nowRunning;
  }, 2000);
}

// ---- Cmd+D duplicate last message ----
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d" && !e.shiftKey) {
    if (document.activeElement === $("#input") && !$("#input").value) {
      e.preventDefault();
      if (inputHistory.length) {
        $("#input").value = inputHistory[inputHistory.length - 1];
        autosize();
      }
    }
  }
});

// ---- multi-select delete chats ----
let multiSelectMode = false;
let selectedChats = new Set();
function toggleMultiSelect() {
  multiSelectMode = !multiSelectMode;
  selectedChats.clear();
  renderSidebar();
  if (multiSelectMode) toast("Select chats to delete, then click 'Delete selected'.");
}
async function deleteSelectedChats() {
  if (!selectedChats.size) { toast("No chats selected."); return; }
  if (!confirm(`Delete ${selectedChats.size} chat${selectedChats.size > 1 ? "s" : ""}? This can't be undone.`)) return;
  for (const key of selectedChats) {
    const [p, c] = key.split("|");
    try { await api("/api/chats/delete", { project: p, chat: c }); } catch {}
  }
  selectedChats.clear();
  multiSelectMode = false;
  toast("Chats deleted.");
  refresh(true);
}

// ---- message search within chat (Cmd+F override) ----
let chatSearchOpen = false;
function toggleChatSearch() {
  let bar = document.getElementById("chat-search-bar");
  if (bar) { bar.remove(); chatSearchOpen = false; clearChatHighlights(); return; }
  if (!chat) return;
  chatSearchOpen = true;
  bar = document.createElement("div");
  bar.id = "chat-search-bar";
  bar.className = "chat-search-bar";
  bar.innerHTML = `<input type="search" id="chat-search-input" placeholder="Search in chat..." autofocus>
    <span id="chat-search-count" class="chat-search-count"></span>
    <button type="button" class="icon-btn" id="chat-search-prev" title="Previous">&uarr;</button>
    <button type="button" class="icon-btn" id="chat-search-next" title="Next">&darr;</button>
    <button type="button" class="icon-btn" id="chat-search-close">&times;</button>`;
  $(".main").insertBefore(bar, $("#messages"));
  let matches = [], matchIdx = -1;
  const input = document.getElementById("chat-search-input");
  const countEl = document.getElementById("chat-search-count");
  input.addEventListener("input", () => {
    clearChatHighlights();
    const q = input.value.trim().toLowerCase();
    if (!q) { countEl.textContent = ""; matches = []; matchIdx = -1; return; }
    const msgs = $("#messages").querySelectorAll(".msg .body, .msg .bubble");
    matches = [];
    msgs.forEach((el) => {
      if (el.textContent.toLowerCase().includes(q)) {
        el.classList.add("chat-search-hit");
        matches.push(el);
      }
    });
    countEl.textContent = matches.length ? `${matches.length} found` : "No matches";
    if (matches.length) { matchIdx = 0; scrollToMatch(); }
  });
  const scrollToMatch = () => {
    matches.forEach((m, i) => m.classList.toggle("chat-search-current", i === matchIdx));
    if (matches[matchIdx]) matches[matchIdx].scrollIntoView({ block: "center", behavior: "smooth" });
    countEl.textContent = matches.length ? `${matchIdx + 1}/${matches.length}` : "No matches";
  };
  document.getElementById("chat-search-next").addEventListener("click", () => {
    if (matches.length) { matchIdx = (matchIdx + 1) % matches.length; scrollToMatch(); }
  });
  document.getElementById("chat-search-prev").addEventListener("click", () => {
    if (matches.length) { matchIdx = (matchIdx - 1 + matches.length) % matches.length; scrollToMatch(); }
  });
  document.getElementById("chat-search-close").addEventListener("click", toggleChatSearch);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); if (matches.length) { matchIdx = (matchIdx + (e.shiftKey ? -1 : 1) + matches.length) % matches.length; scrollToMatch(); } }
    if (e.key === "Escape") toggleChatSearch();
  });
}
function clearChatHighlights() {
  document.querySelectorAll(".chat-search-hit, .chat-search-current").forEach((el) => {
    el.classList.remove("chat-search-hit", "chat-search-current");
  });
}

// ---- code block line numbers ----
// Applied in renderAgentText by wrapping code lines

// ---- chat message count in sidebar ----
// Added inline in renderSidebar task-meta

// ---- compact/comfortable density toggle ----
let densityMode = "comfortable";
try { densityMode = localStorage.getItem("density") || "comfortable"; } catch {}
function setDensity(mode) {
  densityMode = mode;
  document.documentElement.setAttribute("data-density", mode);
  try { localStorage.setItem("density", mode); } catch {}
}
setDensity(densityMode);

// ---- Cmd+E quick switch chat ----
function showChatSwitcher() {
  let overlay = document.getElementById("chat-switcher");
  if (overlay) { overlay.remove(); return; }
  overlay = document.createElement("div");
  overlay.id = "chat-switcher";
  overlay.className = "shortcut-modal";
  const allChats = [];
  for (const p of state.projects) {
    for (const c of p.chats.slice(0, 20)) {
      allChats.push({ pid: p.id, cid: c.id, title: c.title, project: p.name, status: c.status, updated: c.updated });
    }
  }
  overlay.innerHTML = `<div class="shortcut-dialog" style="min-width:360px">
    <input type="search" id="switcher-input" class="search" placeholder="Switch to chat..." autofocus style="margin-bottom:8px">
    <div id="switcher-list" class="switcher-list">${allChats.map((c) =>
      `<button type="button" class="switcher-item" data-go="${esc(c.pid)}|${esc(c.cid)}">
        <span class="dot ${esc(c.status === "idle" ? "done" : c.status)}"></span>
        <span>${esc(c.title)}</span>
        <span class="muted" style="margin-left:auto;font-size:11px">${esc(c.project)}</span>
      </button>`
    ).join("")}</div>
  </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) { overlay.remove(); return; }
    const btn = e.target.closest("[data-go]");
    if (btn) { const [p, c] = btn.dataset.go.split("|"); go(p, c); overlay.remove(); }
  });
  const filterInput = document.getElementById("switcher-input");
  filterInput.addEventListener("input", () => {
    const q = filterInput.value.toLowerCase();
    document.querySelectorAll(".switcher-item").forEach((el) => {
      el.hidden = q && !el.textContent.toLowerCase().includes(q);
    });
  });
  filterInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") overlay.remove();
    if (e.key === "Enter") {
      const visible = [...document.querySelectorAll(".switcher-item:not([hidden])")];
      if (visible.length) visible[0].click();
    }
  });
}

// ---- focus mode (Cmd+\) ----
let focusMode = false;
function toggleFocusMode() {
  focusMode = !focusMode;
  document.querySelector(".app").classList.toggle("focus-mode", focusMode);
  toast(focusMode ? "Focus mode on" : "Focus mode off");
}

// ---- image lightbox ----
document.addEventListener("click", (e) => {
  const link = e.target.closest("[data-lightbox]");
  if (link) {
    e.preventDefault();
    const src = link.href;
    const overlay = document.createElement("div");
    overlay.className = "lightbox";
    overlay.innerHTML = `<img src="${src}" alt=""><button type="button" class="lightbox-close">&times;</button>`;
    document.body.appendChild(overlay);
    overlay.addEventListener("click", (ev) => {
      if (ev.target === overlay || ev.target.classList.contains("lightbox-close")) overlay.remove();
    });
    return;
  }
});

// ---- auto-refresh relative timestamps every 60s ----
setInterval(() => {
  document.querySelectorAll("time.msg-time[datetime]").forEach((el) => {
    el.textContent = ago(el.getAttribute("datetime"));
  });
}, 60000);

// ---- Cmd+Backspace clear input ----
$("#input").addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Backspace") {
    e.preventDefault();
    $("#input").value = "";
    $("#input").style.height = "auto";
    const note = $("#composer-note");
    if (note) note.textContent = "";
  }
});

// ---- Cmd+Shift+C: copy last code block ----
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "C") {
    e.preventDefault();
    const blocks = document.querySelectorAll("#messages pre code");
    if (!blocks.length) { toast("No code blocks to copy."); return; }
    const last = blocks[blocks.length - 1];
    navigator.clipboard.writeText(last.innerText).then(() => toast("Last code block copied."));
  }
});

// ---- drag-to-reorder pinned chats ----
let draggedPin = null;
document.addEventListener("dragstart", (e) => {
  const row = e.target.closest(".pinned-section .task-row");
  if (!row) return;
  draggedPin = row;
  row.classList.add("dragging");
  e.dataTransfer.effectAllowed = "move";
});
document.addEventListener("dragover", (e) => {
  if (!draggedPin) return;
  const row = e.target.closest(".pinned-section .task-row");
  if (!row || row === draggedPin) return;
  e.preventDefault();
  const rect = row.getBoundingClientRect();
  if (e.clientY > rect.top + rect.height / 2) row.after(draggedPin);
  else row.before(draggedPin);
});
document.addEventListener("dragend", () => {
  if (!draggedPin) return;
  draggedPin.classList.remove("dragging");
  const rows = document.querySelectorAll(".pinned-section .task-row .task[data-open]");
  const order = [...rows].map((btn) => btn.dataset.open);
  try { localStorage.setItem("pinnedOrder", JSON.stringify(order)); } catch {}
  draggedPin = null;
});

// ---- message bookmarks ----
let bookmarks = new Set();
try { bookmarks = new Set(JSON.parse(localStorage.getItem("bookmarks") || "[]")); } catch {}
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-bookmark]");
  if (!btn) return;
  const key = btn.dataset.bookmark;
  if (bookmarks.has(key)) bookmarks.delete(key);
  else bookmarks.add(key);
  try { localStorage.setItem("bookmarks", JSON.stringify([...bookmarks])); } catch {}
  renderMessages(true);
});

// ---- Cmd+Shift+T reopen last deleted chat ----
let lastDeletedChat = null;
const origDeleteChat = deleteChat;
deleteChat = async function(pid, cid) {
  const summary = chatSummary(pid, cid);
  lastDeletedChat = { pid, cid, title: summary?.title || "chat" };
  return origDeleteChat(pid, cid);
};
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "T") {
    e.preventDefault();
    if (lastDeletedChat) {
      toast(`Last deleted: "${lastDeletedChat.title}" (cannot restore, but noted).`);
    } else {
      toast("No recently deleted chat.");
    }
  }
});

// ---- hover preview tooltip on sidebar chats ----
let hoverTimer = null;
let hoverTooltip = null;
document.addEventListener("mouseover", (e) => {
  const task = e.target.closest(".task[data-open]");
  if (!task) return;
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    const [pid, cid] = task.dataset.open.split("|");
    const p = project(pid);
    const c = p?.chats.find((ch) => ch.id === cid);
    if (!c) return;
    if (hoverTooltip) hoverTooltip.remove();
    hoverTooltip = document.createElement("div");
    hoverTooltip.className = "chat-tooltip";
    const info = [c.title, `Status: ${c.status}`, c.msg_count ? `${c.msg_count} messages` : "", `Updated ${ago(c.updated)}`].filter(Boolean).join("\n");
    hoverTooltip.textContent = info;
    const rect = task.getBoundingClientRect();
    hoverTooltip.style.top = rect.top + "px";
    hoverTooltip.style.left = (rect.right + 8) + "px";
    document.body.appendChild(hoverTooltip);
  }, 600);
});
document.addEventListener("mouseout", (e) => {
  const task = e.target.closest(".task[data-open]");
  if (task || e.relatedTarget?.closest?.(".chat-tooltip")) return;
  clearTimeout(hoverTimer);
  if (hoverTooltip) { hoverTooltip.remove(); hoverTooltip = null; }
});

// ---- agent response streaming progress (line count in working indicator) ----
// This enhances the existing renderMessage - we track live message line counts
setInterval(() => {
  document.querySelectorAll(".working .typing-dots").forEach((dots) => {
    const msgBody = dots.closest(".msg-body");
    if (!msgBody) return;
    const body = msgBody.querySelector(".body");
    if (!body) return;
    const lines = body.querySelectorAll("p, .code-block, .tool-group, .list-item, blockquote, h3, h4, h5, h6");
    if (lines.length > 0) {
      let counter = dots.parentElement.querySelector(".stream-count");
      if (!counter) {
        counter = document.createElement("span");
        counter.className = "stream-count";
        dots.parentElement.appendChild(counter);
      }
      counter.textContent = ` (${lines.length} blocks)`;
    }
  });
}, 1000);

// ---- Cmd+. stop running agent ----
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === ".") {
    const { pid, cid } = route();
    if (pid && cid && isBusy(pid, cid)) {
      e.preventDefault();
      api("/api/chats/stop", { project: pid, chat: cid }).then(() => toast("Stopping...")).catch(() => {});
    }
  }
});

// ---- code block language filter ----
document.addEventListener("click", (e) => {
  const langEl = e.target.closest(".code-lang");
  if (!langEl) return;
  const lang = langEl.textContent.trim().toLowerCase();
  if (!lang) return;
  const blocks = document.querySelectorAll(".code-block");
  const allVisible = [...blocks].every((b) => !b.hidden);
  if (allVisible) {
    blocks.forEach((b) => {
      const bLang = b.querySelector(".code-lang")?.textContent.trim().toLowerCase();
      b.hidden = bLang !== lang;
    });
    toast(`Showing only ${lang} blocks. Click any language tag to reset.`);
  } else {
    blocks.forEach((b) => { b.hidden = false; });
    toast("All code blocks visible.");
  }
});

// ---- Cmd+Shift+E export all chats as JSON ----
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "E") {
    e.preventDefault();
    const data = state.projects.map((p) => ({
      name: p.name, id: p.id,
      chats: p.chats.map((c) => ({ id: c.id, title: c.title, updated: c.updated, status: c.status }))
    }));
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "agents-chats-export.json";
    a.click();
    URL.revokeObjectURL(a.href);
    toast("All chats exported as JSON.");
  }
});

// ---- auto-collapse sidebar on narrow windows ----
function checkSidebarWidth() {
  const app = document.querySelector(".app");
  if (window.innerWidth < 700 && !app.classList.contains("focus-mode")) {
    app.classList.remove("nav-open");
  }
}
window.addEventListener("resize", checkSidebarWidth);

// ---- scroll progress indicator ----
$("#messages").addEventListener("scroll", () => {
  const el = $("#messages");
  const pct = el.scrollHeight <= el.clientHeight ? 100 : Math.round((el.scrollTop / (el.scrollHeight - el.clientHeight)) * 100);
  let bar = document.getElementById("scroll-progress");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "scroll-progress";
    bar.className = "scroll-progress";
    el.parentElement.insertBefore(bar, el);
  }
  bar.style.width = pct + "%";
  bar.style.opacity = pct >= 100 ? "0" : "1";
});

// ---- double-click agent message to copy text ----
document.addEventListener("dblclick", (e) => {
  const msg = e.target.closest(".msg.agent .body");
  if (!msg) return;
  const sel = window.getSelection();
  if (sel && sel.toString().length > 0) return;
  navigator.clipboard.writeText(msg.innerText).then(() => toast("Message copied."));
});

// ---- keyboard nav in sidebar (up/down when search focused) ----
$("#search").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const tasks = [...document.querySelectorAll("#projects .task")];
  if (!tasks.length) return;
  const active = document.querySelector("#projects .task.active");
  const idx = active ? tasks.indexOf(active) : -1;
  const next = e.key === "ArrowDown" ? Math.min(idx + 1, tasks.length - 1) : Math.max(idx - 1, 0);
  tasks[next]?.click();
  tasks[next]?.scrollIntoView({ block: "nearest" });
});

// ---- unread message indicator ----
let lastSeenCounts = {};
try { lastSeenCounts = JSON.parse(localStorage.getItem("lastSeenCounts") || "{}"); } catch {}
function checkUnread() {
  for (const p of state.projects) {
    for (const c of p.chats) {
      const key = `${p.id}|${c.id}`;
      const count = c.msg_count || 0;
      const seen = lastSeenCounts[key] || 0;
      const btn = document.querySelector(`.task[data-open="${CSS.escape(p.id)}|${CSS.escape(c.id)}"]`);
      if (btn) btn.classList.toggle("unread", count > seen);
    }
  }
}
function markRead() {
  const { pid, cid } = route();
  if (!pid || !cid || !chat) return;
  lastSeenCounts[`${pid}|${cid}`] = chat.messages?.length || 0;
  try { localStorage.setItem("lastSeenCounts", JSON.stringify(lastSeenCounts)); } catch {}
}
window.addEventListener("hashchange", markRead);
setInterval(() => { checkUnread(); markRead(); }, 2000);

// ---- Cmd+Shift+P command palette ----
function showCommandPalette() {
  let overlay = document.getElementById("cmd-palette");
  if (overlay) { overlay.remove(); return; }
  const commands = [
    { label: "New chat", action: () => { go(currentProject()?.id || ""); $("#input").focus(); } },
    { label: "Search chats", action: () => $("#search").focus() },
    { label: "Switch chat", action: () => showChatSwitcher() },
    { label: "Find in chat", action: () => toggleChatSearch() },
    { label: "Export as Markdown", action: () => exportChat() },
    { label: "Toggle focus mode", action: () => toggleFocusMode() },
    { label: "Toggle theme", action: () => { const t = getTheme(); setTheme(t === "dark" ? "light" : t === "light" ? "system" : "dark"); } },
    { label: "Density: toggle", action: () => setDensity(densityMode === "comfortable" ? "compact" : "comfortable") },
    { label: "Sound: toggle", action: () => toggleNotifSound() },
    { label: "Keyboard shortcuts", action: () => toggleShortcutModal() },
    { label: "Open terminal", action: () => openTerminal() },
    { label: "Agents panel", action: () => openPanel("doctor") },
    { label: "Models panel", action: () => openPanel("models") },
    { label: "Memory panel", action: () => openPanel("memory") },
    { label: "Changes panel", action: () => openPanel("diff") },
  ];
  overlay = document.createElement("div");
  overlay.id = "cmd-palette";
  overlay.className = "cmd-palette";
  overlay.innerHTML = `<div class="cmd-dialog">
    <input type="search" id="cmd-input" class="cmd-input" placeholder="Type a command..." autofocus>
    <div class="cmd-list">${commands.map((c, i) =>
      `<button type="button" class="cmd-item" data-cmd="${i}">${esc(c.label)}</button>`
    ).join("")}</div>
  </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) { overlay.remove(); return; }
    const btn = e.target.closest("[data-cmd]");
    if (btn) { overlay.remove(); commands[+btn.dataset.cmd].action(); }
  });
  const input = document.getElementById("cmd-input");
  input.addEventListener("input", () => {
    const q = input.value.toLowerCase();
    overlay.querySelectorAll(".cmd-item").forEach((el) => {
      el.hidden = q && !el.textContent.toLowerCase().includes(q);
    });
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") overlay.remove();
    if (e.key === "Enter") {
      const visible = [...overlay.querySelectorAll(".cmd-item:not([hidden])")];
      if (visible.length) visible[0].click();
    }
  });
}
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "P") {
    e.preventDefault();
    showCommandPalette();
  }
});

// ---- batch 12: message reactions ----
let reactions = {};
try { reactions = JSON.parse(localStorage.getItem("reactions") || "{}"); } catch {}
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".react-btn");
  if (!btn) return;
  const key = btn.dataset.react;
  if (!key) return;
  const emojis = ["\u{1F44D}", "\u{2764}\u{FE0F}", "\u{1F389}", "\u{1F914}", "\u{1F44E}"];
  const picker = document.createElement("div");
  picker.className = "emoji-picker";
  picker.innerHTML = emojis.map((em) => `<button type="button" class="emoji-opt">${em}</button>`).join("");
  picker.style.position = "absolute";
  const rect = btn.getBoundingClientRect();
  picker.style.top = (rect.bottom + 4) + "px";
  picker.style.left = rect.left + "px";
  document.body.appendChild(picker);
  picker.addEventListener("click", (ev) => {
    const opt = ev.target.closest(".emoji-opt");
    if (!opt) return;
    if (!reactions[key]) reactions[key] = [];
    const emoji = opt.textContent;
    const idx = reactions[key].indexOf(emoji);
    if (idx >= 0) reactions[key].splice(idx, 1);
    else reactions[key].push(emoji);
    try { localStorage.setItem("reactions", JSON.stringify(reactions)); } catch {}
    picker.remove();
    renderMessages(true);
  });
  setTimeout(() => {
    const dismiss = (ev) => { if (!picker.contains(ev.target)) { picker.remove(); document.removeEventListener("click", dismiss); } };
    document.addEventListener("click", dismiss);
  }, 0);
});

// ---- batch 12: collapsible tool call groups ----
document.addEventListener("click", (e) => {
  const header = e.target.closest(".tool-group .tool-header");
  if (!header) return;
  const group = header.closest(".tool-group");
  if (!group) return;
  group.classList.toggle("tool-collapsed");
});

// ---- batch 12: input character counter ----
(function() {
  const input = document.getElementById("input");
  if (!input) return;
  const counter = document.createElement("span");
  counter.className = "char-counter";
  input.parentElement.appendChild(counter);
  input.addEventListener("input", () => {
    const len = input.value.length;
    counter.textContent = len > 100 ? `${len}` : "";
    counter.classList.toggle("warn", len > 4000);
  });
})();

// ---- batch 12: J/K keyboard nav between messages ----
document.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.isContentEditable) return;
  if (e.key !== "j" && e.key !== "k") return;
  const msgs = [...document.querySelectorAll(".msg")];
  if (!msgs.length) return;
  const current = document.querySelector(".msg.msg-focused");
  let idx = current ? msgs.indexOf(current) : -1;
  if (e.key === "j") idx = Math.min(idx + 1, msgs.length - 1);
  else idx = Math.max(idx - 1, 0);
  if (current) current.classList.remove("msg-focused");
  msgs[idx].classList.add("msg-focused");
  msgs[idx].scrollIntoView({ block: "nearest", behavior: "smooth" });
});

// ---- batch 13: pinned messages ----
let pinnedMsgs = new Set();
try { pinnedMsgs = new Set(JSON.parse(localStorage.getItem("pinnedMsgs") || "[]")); } catch {}
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-pinmsg]");
  if (!btn) return;
  const key = btn.dataset.pinmsg;
  if (pinnedMsgs.has(key)) pinnedMsgs.delete(key);
  else pinnedMsgs.add(key);
  try { localStorage.setItem("pinnedMsgs", JSON.stringify([...pinnedMsgs])); } catch {}
  renderMessages(true);
});

// ---- batch 13: pinned messages bar at top of chat ----
const origRenderMessages = renderMessages;
renderMessages = function(force) {
  origRenderMessages(force);
  const box = document.getElementById("messages");
  if (!box || !chat) return;
  let bar = document.getElementById("pinned-msgs-bar");
  const { pid, cid } = route();
  const prefix = `${pid}|${cid}|`;
  const pins = [...pinnedMsgs].filter((k) => k.startsWith(prefix));
  if (!pins.length) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "pinned-msgs-bar";
    bar.className = "pinned-msgs-bar";
    box.prepend(bar);
  }
  bar.innerHTML = pins.map((k) => {
    const idx = parseInt(k.split("|")[2], 10);
    const m = chat.messages[idx];
    if (!m) return "";
    const preview = (m.text || "").slice(0, 80).replace(/\n/g, " ");
    return `<div class="pinned-msg-item" data-scroll-to="${idx}"><span class="pin-icon">&#x1F4CC;</span> <strong>${esc(nameOf(m.agent || "user"))}</strong>: ${esc(preview)}</div>`;
  }).join("");
};

document.addEventListener("click", (e) => {
  const item = e.target.closest("[data-scroll-to]");
  if (!item) return;
  const idx = parseInt(item.dataset.scrollTo, 10);
  const msgs = document.querySelectorAll(".msg");
  if (msgs[idx]) msgs[idx].scrollIntoView({ block: "center", behavior: "smooth" });
});

// ---- batch 13: double-click chat title to rename inline ----
document.addEventListener("dblclick", (e) => {
  const span = e.target.closest(".breadcrumb > span:last-child");
  if (!span || !chat) return;
  const { pid, cid } = route();
  const input = document.createElement("input");
  input.type = "text";
  input.className = "inline-rename";
  input.value = chat.title;
  span.replaceWith(input);
  input.focus();
  input.select();
  const done = async () => {
    const val = input.value.trim();
    if (val && val !== chat.title) {
      await api("/api/chats/rename", { project: pid, chat: cid, title: val });
      toast("Chat renamed.");
    }
    renderHead();
  };
  input.addEventListener("blur", done);
  input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") input.blur(); if (ev.key === "Escape") { input.value = chat.title; input.blur(); } });
});

// ---- batch 13: click timestamp to copy ISO time ----
document.addEventListener("click", (e) => {
  const time = e.target.closest("time.msg-time");
  if (!time) return;
  const dt = time.getAttribute("datetime");
  if (!dt) return;
  navigator.clipboard.writeText(dt).then(() => toast("Timestamp copied."));
});

// ---- batch 13: new messages below banner ----
let newMsgsBanner = null;
(function() {
  const box = document.getElementById("messages");
  if (!box) return;
  newMsgsBanner = document.createElement("div");
  newMsgsBanner.className = "new-msgs-banner";
  newMsgsBanner.hidden = true;
  newMsgsBanner.textContent = "New messages below";
  newMsgsBanner.addEventListener("click", () => { box.scrollTo({ top: box.scrollHeight, behavior: "smooth" }); newMsgsBanner.hidden = true; });
  box.parentElement.appendChild(newMsgsBanner);
  let lastMsgCount = 0;
  setInterval(() => {
    if (!chat) return;
    const count = chat.messages?.length || 0;
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 100;
    if (count > lastMsgCount && !atBottom) {
      newMsgsBanner.hidden = false;
    }
    if (atBottom) newMsgsBanner.hidden = true;
    lastMsgCount = count;
  }, 1500);
})();

// ---- batch 13: agent busy dots in sidebar ----
// Enhance existing sidebar dots: add pulse animation to running agents
setInterval(() => {
  document.querySelectorAll(".task .dot.running, .task .dot.working").forEach((dot) => {
    if (!dot.classList.contains("pulse")) dot.classList.add("pulse");
  });
}, 2000);

// ---- batch 14: quick reply suggestions after agent response ----
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".quick-reply");
  if (!btn) return;
  const text = btn.dataset.reply;
  if (!text) return;
  const input = document.getElementById("input");
  if (input) { input.value = text; input.focus(); input.dispatchEvent(new Event("input")); }
});
const origRenderMessages2 = renderMessages;
renderMessages = function(force) {
  origRenderMessages2(force);
  const box = document.getElementById("messages");
  if (!box || !chat) return;
  const msgs = chat.messages;
  if (!msgs || msgs.length < 2) return;
  const last = msgs[msgs.length - 1];
  if (last.live || last.role === "user") return;
  const { pid, cid } = route();
  if (isBusy(pid, cid)) return;
  const existing = box.querySelector(".quick-replies");
  if (existing) existing.remove();
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  if (!atBottom) return;
  const suggestions = ["Looks good, continue", "Can you explain that?", "Fix any issues", "Show me the diff"];
  const bar = document.createElement("div");
  bar.className = "quick-replies";
  bar.innerHTML = suggestions.map((s) => `<button type="button" class="quick-reply" data-reply="${esc(s)}">${esc(s)}</button>`).join("");
  box.appendChild(bar);
};
document.getElementById("messages")?.addEventListener("scroll", function() {
  const qr = this.querySelector(".quick-replies");
  if (!qr) return;
  const atBottom = this.scrollHeight - this.scrollTop - this.clientHeight < 80;
  if (!atBottom) qr.remove();
});

// ---- batch 14: chat statistics in head menu ----
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action='stats']");
  if (!btn || !chat) return;
  const msgs = chat.messages || [];
  const userMsgs = msgs.filter((m) => m.role === "user").length;
  const agentMsgs = msgs.filter((m) => m.role !== "user" && m.role !== "note").length;
  const totalWords = msgs.reduce((sum, m) => sum + (m.text || "").split(/\s+/).filter(Boolean).length, 0);
  const firstTs = msgs.find((m) => m.ts)?.ts;
  const lastTs = [...msgs].reverse().find((m) => m.ts)?.ts;
  const duration = firstTs && lastTs ? Math.round((new Date(lastTs) - new Date(firstTs)) / 60000) : 0;
  toast(`${msgs.length} messages (${userMsgs} user, ${agentMsgs} agent) | ${totalWords} words | ${duration}m span`);
});

// ---- batch 14: drag to resize sidebar ----
(function() {
  const sidebar = document.getElementById("sidebar");
  if (!sidebar) return;
  const handle = document.createElement("div");
  handle.className = "sidebar-resize-handle";
  sidebar.appendChild(handle);
  let dragging = false, startX = 0, startW = 0;
  handle.addEventListener("mousedown", (e) => {
    dragging = true; startX = e.clientX; startW = sidebar.offsetWidth;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    e.preventDefault();
  });
  document.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const w = Math.max(180, Math.min(500, startW + (e.clientX - startX)));
    sidebar.style.width = w + "px";
    sidebar.style.minWidth = w + "px";
  });
  document.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    try { localStorage.setItem("sidebarWidth", sidebar.style.width); } catch {}
  });
  try {
    const saved = localStorage.getItem("sidebarWidth");
    if (saved) { sidebar.style.width = saved; sidebar.style.minWidth = saved; }
  } catch {}
})();

// ---- batch 14: zen mode (Cmd+Shift+Z) ----
let zenMode = false;
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "Z") {
    e.preventDefault();
    zenMode = !zenMode;
    document.querySelector(".app").classList.toggle("zen-mode", zenMode);
    toast(zenMode ? "Zen mode on" : "Zen mode off");
  }
});

// ---- batch 14: quote reply on text selection ----
document.addEventListener("mouseup", (e) => {
  const existing = document.querySelector(".quote-popup");
  if (existing) existing.remove();
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
  const msgEl = sel.anchorNode?.parentElement?.closest?.(".msg");
  if (!msgEl) return;
  const text = sel.toString().trim();
  if (text.length < 5) return;
  const popup = document.createElement("button");
  popup.className = "quote-popup";
  popup.textContent = "Quote reply";
  const range = sel.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  popup.style.top = (rect.top - 32 + window.scrollY) + "px";
  popup.style.left = (rect.left + rect.width / 2) + "px";
  document.body.appendChild(popup);
  popup.addEventListener("click", () => {
    const input = document.getElementById("input");
    if (input) {
      const quote = "> " + text.split("\n").join("\n> ") + "\n\n";
      input.value = quote + input.value;
      input.focus();
      input.dispatchEvent(new Event("input"));
    }
    popup.remove();
  });
  setTimeout(() => { document.addEventListener("mousedown", () => popup.remove(), { once: true }); }, 100);
});

// ---- batch 15: chat templates ----
let chatTemplates = [];
try { chatTemplates = JSON.parse(localStorage.getItem("chatTemplates") || "[]"); } catch {}
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action='save-template']");
  if (!btn) return;
  const input = document.getElementById("input");
  const text = input?.value?.trim();
  if (!text) { toast("Type a prompt first."); return; }
  const name = prompt("Template name:");
  if (!name) return;
  chatTemplates.push({ name: name.trim(), text });
  try { localStorage.setItem("chatTemplates", JSON.stringify(chatTemplates)); } catch {}
  toast(`Template "${name}" saved.`);
});
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action='templates']");
  if (!btn) return;
  if (!chatTemplates.length) { toast("No templates saved. Type a prompt and use Save Template."); return; }
  const overlay = document.createElement("div");
  overlay.className = "template-overlay";
  overlay.innerHTML = `<div class="template-dialog"><h3>Chat Templates</h3>
    ${chatTemplates.map((t, i) => `<div class="template-item"><button type="button" class="template-use" data-tidx="${i}">${esc(t.name)}</button><button type="button" class="template-del" data-tdel="${i}">&times;</button></div>`).join("")}
    <button type="button" class="template-close">Close</button></div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener("click", (ev) => {
    const use = ev.target.closest("[data-tidx]");
    if (use) {
      const t = chatTemplates[parseInt(use.dataset.tidx, 10)];
      if (t) { document.getElementById("input").value = t.text; document.getElementById("input").focus(); }
      overlay.remove();
      return;
    }
    const del = ev.target.closest("[data-tdel]");
    if (del) { chatTemplates.splice(parseInt(del.dataset.tdel, 10), 1); try { localStorage.setItem("chatTemplates", JSON.stringify(chatTemplates)); } catch {} overlay.remove(); toast("Template deleted."); return; }
    if (ev.target.closest(".template-close") || ev.target === overlay) overlay.remove();
  });
});

// ---- batch 15: token estimate per message ----
function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

// ---- batch 15: global search across all chats (Cmd+Shift+F) ----
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "F") {
    e.preventDefault();
    const overlay = document.createElement("div");
    overlay.className = "global-search-overlay";
    overlay.innerHTML = `<div class="global-search-dialog"><h3>Search all chats</h3>
      <input type="text" class="global-search-input" placeholder="Search..." autofocus>
      <div class="global-search-results"></div>
      <button type="button" class="template-close">Close</button></div>`;
    document.body.appendChild(overlay);
    const input = overlay.querySelector("input");
    const results = overlay.querySelector(".global-search-results");
    input.addEventListener("input", () => {
      const q = input.value.trim().toLowerCase();
      if (!q || q.length < 2) { results.innerHTML = ""; return; }
      const hits = [];
      for (const p of (state.projects || [])) {
        for (const c of (p.chats || [])) {
          if ((c.title || "").toLowerCase().includes(q)) {
            hits.push({ pid: p.id, cid: c.id, title: c.title, match: "title" });
          }
        }
      }
      results.innerHTML = hits.length ? hits.slice(0, 20).map((h) =>
        `<div class="global-hit" data-open="${esc(h.pid)}|${esc(h.cid)}"><strong>${esc(h.title)}</strong> <span class="muted">(${esc(h.match)})</span></div>`
      ).join("") : `<div class="muted">No matches</div>`;
    });
    overlay.addEventListener("click", (ev) => {
      const hit = ev.target.closest("[data-open]");
      if (hit) { location.hash = "#/" + hit.dataset.open.replace("|", "/"); overlay.remove(); return; }
      if (ev.target.closest(".template-close") || ev.target === overlay) overlay.remove();
    });
    input.addEventListener("keydown", (ev) => { if (ev.key === "Escape") overlay.remove(); });
  }
});

// ---- batch 15: auto-save draft per chat ----
const chatDrafts = {};
try { Object.assign(chatDrafts, JSON.parse(localStorage.getItem("chatDrafts") || "{}")); } catch {}
(function() {
  const input = document.getElementById("input");
  if (!input) return;
  let lastRoute = "";
  input.addEventListener("input", () => {
    const { pid, cid } = route();
    const key = `${pid}|${cid}`;
    if (input.value.trim()) chatDrafts[key] = input.value;
    else delete chatDrafts[key];
    try { localStorage.setItem("chatDrafts", JSON.stringify(chatDrafts)); } catch {}
  });
  setInterval(() => {
    const { pid, cid } = route();
    const key = `${pid}|${cid}`;
    if (key !== lastRoute) {
      lastRoute = key;
      const saved = chatDrafts[key];
      if (saved && !input.value.trim()) { input.value = saved; input.dispatchEvent(new Event("input")); }
    }
  }, 500);
})();

// ---- batch 15: minimap scrollbar ----
(function() {
  const box = document.getElementById("messages");
  if (!box) return;
  const minimap = document.createElement("div");
  minimap.className = "minimap";
  box.parentElement.appendChild(minimap);
  const thumb = document.createElement("div");
  thumb.className = "minimap-thumb";
  minimap.appendChild(thumb);
  function updateMinimap() {
    if (!box.scrollHeight || box.scrollHeight <= box.clientHeight) { minimap.hidden = true; return; }
    minimap.hidden = false;
    const ratio = box.clientHeight / box.scrollHeight;
    const thumbH = Math.max(20, ratio * minimap.clientHeight);
    thumb.style.height = thumbH + "px";
    thumb.style.top = (box.scrollTop / box.scrollHeight) * minimap.clientHeight + "px";
  }
  box.addEventListener("scroll", updateMinimap);
  setInterval(updateMinimap, 2000);
  minimap.addEventListener("click", (e) => {
    const pct = e.offsetY / minimap.clientHeight;
    box.scrollTo({ top: pct * box.scrollHeight, behavior: "smooth" });
  });
})();

// ---- batch 16: mute chat notifications ----
let mutedChats = new Set();
try { mutedChats = new Set(JSON.parse(localStorage.getItem("mutedChats") || "[]")); } catch {}
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action='mute']");
  if (!btn) return;
  const { pid, cid } = route();
  const key = `${pid}|${cid}`;
  if (mutedChats.has(key)) mutedChats.delete(key);
  else mutedChats.add(key);
  try { localStorage.setItem("mutedChats", JSON.stringify([...mutedChats])); } catch {}
  toast(mutedChats.has(key) ? "Chat muted" : "Chat unmuted");
  renderHead();
});

// ---- batch 16: conversation branch from message ----
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".branch-btn");
  if (!btn || !chat) return;
  const idx = parseInt(btn.dataset.branchIdx, 10);
  if (isNaN(idx)) return;
  const msgs = chat.messages.slice(0, idx + 1);
  const text = msgs.filter((m) => m.role === "user").map((m) => m.text).join("\n---\n");
  const input = document.getElementById("input");
  if (input) {
    input.value = text;
    input.focus();
    toast("Messages copied to input. Send to start a new chat branch.");
  }
});

// ---- batch 16: bulk export selected chats ----
document.addEventListener("click", (e) => {
  const btn = e.target.closest("#export-selected");
  if (!btn) return;
  if (!selectedChats || !selectedChats.size) { toast("No chats selected."); return; }
  const exported = [];
  for (const key of selectedChats) {
    const [pid, cid] = key.split("|");
    const p = project(pid);
    const c = p?.chats.find((ch) => ch.id === cid);
    if (c) exported.push({ project: p.name, id: c.id, title: c.title, status: c.status, updated: c.updated });
  }
  const blob = new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "selected-chats-export.json";
  a.click();
  URL.revokeObjectURL(a.href);
  toast(`Exported ${exported.length} chats.`);
});

// ---- batch 16: auto-title suggestion ----
let lastAutoTitleCheck = "";
setInterval(() => {
  if (!chat || !chat.messages) return;
  const { pid, cid } = route();
  const key = `${pid}|${cid}`;
  if (key === lastAutoTitleCheck) return;
  if (chat.title && chat.title !== "New chat" && chat.title !== "Untitled") return;
  const firstUser = chat.messages.find((m) => m.role === "user");
  if (!firstUser || !firstUser.text) return;
  lastAutoTitleCheck = key;
  const suggested = firstUser.text.slice(0, 50).replace(/\n/g, " ").trim();
  if (suggested.length > 5) {
    const titleEl = document.querySelector(".breadcrumb > span:last-child");
    if (titleEl && (titleEl.textContent === "New chat" || titleEl.textContent === "Untitled")) {
      titleEl.innerHTML = `${esc(suggested)}... <span class="auto-title-hint">(auto)</span>`;
    }
  }
}, 3000);

// ---- batch 16: message edit indicator on user messages ----
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".edit-msg-btn");
  if (!btn) return;
  const bubble = btn.closest(".msg")?.querySelector(".bubble");
  if (!bubble) return;
  const original = bubble.textContent;
  bubble.contentEditable = "true";
  bubble.focus();
  bubble.classList.add("editing");
  const finish = () => {
    bubble.contentEditable = "false";
    bubble.classList.remove("editing");
    if (bubble.textContent !== original) {
      bubble.insertAdjacentHTML("afterend", '<span class="edited-label">(edited)</span>');
      toast("Message edited locally.");
    }
  };
  bubble.addEventListener("blur", finish, { once: true });
  bubble.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); bubble.blur(); } if (ev.key === "Escape") { bubble.textContent = original; bubble.blur(); } }, { once: true });
});

// ---- batch 16: agent comparison side-by-side ----
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action='compare']");
  if (!btn || !chat) return;
  const agents = {};
  for (const m of chat.messages) {
    if (m.role !== "user" && m.agent && m.text) {
      const name = nameOf(m.agent);
      if (!agents[name]) agents[name] = [];
      agents[name].push(m.text.slice(0, 200));
    }
  }
  const names = Object.keys(agents);
  if (names.length < 2) { toast("Need responses from 2+ agents to compare."); return; }
  const overlay = document.createElement("div");
  overlay.className = "template-overlay";
  overlay.innerHTML = `<div class="compare-dialog"><h3>Agent Comparison</h3>
    <div class="compare-grid">${names.map((n) => `<div class="compare-col"><h4>${esc(n)}</h4>${agents[n].map((t) => `<div class="compare-msg">${esc(t)}</div>`).join("")}</div>`).join("")}</div>
    <button type="button" class="template-close">Close</button></div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener("click", (ev) => { if (ev.target.closest(".template-close") || ev.target === overlay) overlay.remove(); });
});

// ---- batch 17: anchor link to message ----
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".anchor-btn");
  if (!btn) return;
  const { pid, cid } = route();
  const idx = btn.dataset.anchor;
  const link = `${location.origin}/#/${pid}/${cid}?msg=${idx}`;
  navigator.clipboard.writeText(link).then(() => toast("Message link copied."));
});

// ---- batch 17: scroll to top button ----
(function() {
  const box = document.getElementById("messages");
  if (!box) return;
  const topBtn = document.createElement("button");
  topBtn.className = "scroll-top-btn";
  topBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 8l-6 6h12z" fill="currentColor"/></svg>';
  topBtn.title = "Scroll to top";
  topBtn.hidden = true;
  box.parentElement.appendChild(topBtn);
  box.addEventListener("scroll", () => { topBtn.hidden = box.scrollTop < 300; });
  topBtn.addEventListener("click", () => { box.scrollTo({ top: 0, behavior: "smooth" }); });
})();

// ---- batch 17: chat sort options ----
let chatSortMode = "date";
try { chatSortMode = localStorage.getItem("chatSort") || "date"; } catch {}
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action='sort-chats']");
  if (!btn) return;
  const modes = ["date", "name", "status"];
  const idx = (modes.indexOf(chatSortMode) + 1) % modes.length;
  chatSortMode = modes[idx];
  try { localStorage.setItem("chatSort", chatSortMode); } catch {}
  toast(`Chats sorted by ${chatSortMode}`);
  renderSidebar();
});

// ---- batch 17: compact code blocks (auto-collapse >20 lines) ----
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".code-expand-btn");
  if (!btn) return;
  const block = btn.closest(".code-block");
  if (!block) return;
  block.classList.toggle("code-collapsed");
  btn.textContent = block.classList.contains("code-collapsed") ? "Expand" : "Collapse";
});
const origRenderMessages3 = renderMessages;
renderMessages = function(force) {
  origRenderMessages3(force);
  document.querySelectorAll(".code-block pre code").forEach((code) => {
    const block = code.closest(".code-block");
    if (!block || block.dataset.collapsified) return;
    block.dataset.collapsified = "1";
    const lines = code.textContent.split("\n");
    if (lines.length > 20) {
      block.classList.add("code-collapsed");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "code-expand-btn";
      btn.textContent = "Expand";
      block.appendChild(btn);
    }
  });
};

// ---- batch 17: session duration timer ----
const sessionStartTime = Date.now();
(function() {
  const timer = document.createElement("span");
  timer.className = "session-timer";
  timer.title = "Session duration";
  document.querySelector(".side-foot")?.prepend(timer);
  setInterval(() => {
    const mins = Math.floor((Date.now() - sessionStartTime) / 60000);
    timer.textContent = mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
  }, 30000);
})();

// ---- batch 18: markdown preview in composer ----
let composerPreview = false;
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "M") {
    e.preventDefault();
    composerPreview = !composerPreview;
    const input = document.getElementById("input");
    let preview = document.getElementById("composer-preview");
    if (composerPreview && input) {
      if (!preview) {
        preview = document.createElement("div");
        preview.id = "composer-preview";
        preview.className = "composer-preview";
        input.parentElement.appendChild(preview);
      }
      const text = input.value || "";
      preview.innerHTML = text.split("\n").map((l) => `<p>${esc(l) || "&nbsp;"}</p>`).join("");
      preview.hidden = false;
      input.hidden = true;
      toast("Preview mode. Cmd+Shift+M to edit.");
    } else {
      if (preview) preview.hidden = true;
      if (input) input.hidden = false;
      toast("Edit mode.");
    }
  }
});

// ---- batch 18: responsive font size (Cmd+Shift+= / Cmd+Shift+-) ----
let msgFontSize = 14;
try { msgFontSize = parseInt(localStorage.getItem("msgFontSize"), 10) || 14; } catch {}
function applyFontSize() {
  document.documentElement.style.setProperty("--msg-font-size", msgFontSize + "px");
  try { localStorage.setItem("msgFontSize", String(msgFontSize)); } catch {}
}
applyFontSize();
document.addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey) return;
  if (e.key === "+" || e.key === "=") { e.preventDefault(); msgFontSize = Math.min(24, msgFontSize + 1); applyFontSize(); toast(`Font size: ${msgFontSize}px`); }
  if (e.key === "_" || e.key === "-") { e.preventDefault(); msgFontSize = Math.max(10, msgFontSize - 1); applyFontSize(); toast(`Font size: ${msgFontSize}px`); }
});

// ---- batch 18: chat activity heatmap on sidebar ----
const origRenderSidebar = renderSidebar;
renderSidebar = function() {
  origRenderSidebar();
  document.querySelectorAll(".task[data-open]").forEach((task) => {
    const [pid, cid] = task.dataset.open.split("|");
    const p = project(pid);
    const c = p?.chats.find((ch) => ch.id === cid);
    if (!c || !c.updated) return;
    const age = (Date.now() - new Date(c.updated).getTime()) / 3600000;
    let heat = "cold";
    if (age < 1) heat = "hot";
    else if (age < 24) heat = "warm";
    task.classList.add(`heat-${heat}`);
  });
};

// ---- batch 18: chat grouping by status in sidebar ----
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action='group-status']");
  if (!btn) return;
  const grouped = !document.querySelector(".task-list")?.classList.contains("grouped-by-status");
  document.querySelector(".task-list")?.classList.toggle("grouped-by-status", grouped);
  toast(grouped ? "Grouped by status" : "Default order");
});

// ---- batch 18: quick action toolbar on message hover ----
let activeToolbar = null;
document.addEventListener("mouseover", (e) => {
  const msg = e.target.closest(".msg.agent");
  if (!msg || msg.querySelector(".hover-toolbar")) return;
  if (activeToolbar) { activeToolbar.remove(); activeToolbar = null; }
  const bar = document.createElement("div");
  bar.className = "hover-toolbar";
  bar.innerHTML = `<button type="button" class="ht-btn copy-msg" title="Copy"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg></button><button type="button" class="ht-btn" data-tip="Summarize this response" title="Summarize"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h10M4 18h14"/></svg></button>`;
  msg.appendChild(bar);
  activeToolbar = bar;
  bar.querySelector("[data-tip]")?.addEventListener("click", () => {
    const input = document.getElementById("input");
    if (input) { input.value = bar.querySelector("[data-tip]").dataset.tip; input.focus(); }
    bar.remove(); activeToolbar = null;
  });
});
document.addEventListener("mouseout", (e) => {
  if (!activeToolbar) return;
  const msg = e.target.closest(".msg.agent");
  if (msg && !msg.contains(e.relatedTarget)) { activeToolbar.remove(); activeToolbar = null; }
});

// ---- batch 18: simple sentiment dot on agent messages ----
const origRenderMessages4 = renderMessages;
renderMessages = function(force) {
  origRenderMessages4(force);
  document.querySelectorAll(".msg.agent .body").forEach((body) => {
    if (body.dataset.sentiment) return;
    body.dataset.sentiment = "1";
    const text = body.textContent.toLowerCase();
    const pos = (text.match(/success|done|fixed|resolved|completed|great|works|passed/g) || []).length;
    const neg = (text.match(/error|fail|bug|issue|problem|broken|crash|wrong/g) || []).length;
    let cls = "neutral";
    if (pos > neg && pos > 1) cls = "positive";
    else if (neg > pos && neg > 1) cls = "negative";
    const dot = document.createElement("span");
    dot.className = `sentiment-dot sentiment-${cls}`;
    dot.title = cls;
    const name = body.closest(".msg-body")?.querySelector(".msg-name");
    if (name) name.appendChild(dot);
  });
};

// close agent dropdown on click outside
document.addEventListener("mousedown", (e) => {
  const menu = document.getElementById("agent-dropdown-menu");
  if (menu && !menu.hidden && !e.target.closest("#agent-pick")) {
    menu.hidden = true;
  }
});

refresh(true);
