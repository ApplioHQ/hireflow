"use strict";

// Fetch previews only while the dialog is open.
function mountActivity() {
  const dialog = $("#activity");
  const list = $("#activity-list");
  const search = $("#activity-search");
  const filter = $("#activity-project");
  const info = $("#activity-info");
  const tabs = {recent: "Recent", active: "Active", attention: "Needs attention",
    unread: "Unread", saved: "Saved", archived: "Archived"};
  let view = "recent", rows = [], visible = [], request = 0, limit = 40;
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem("lastSeenCounts")) || {}; } catch {}
  // Keep fenced commands out of prose previews when an introduction is available.
  function preview(text) {
    const plain = text.split(/`{3,}|~{3,}/, 1)[0].trim() || text;
    return plain.replace(/^`{3,}\w*\s*/, "").replace(/[`*]/g, "").replace(/^#{1,6}\s+/, "");
  }
  const key = c => `${c.project}|${c.id}`;
  const unread = c => !c.archived && c.messages > (seen[key(c)] ?? 0);
  const busy = c => ["running", "queued"].includes(c.status);
  const persist = () => {
    try { localStorage.setItem("lastSeenCounts", JSON.stringify(seen)); } catch {}
  };

  function updateIndicators() {
    // Existing history is the baseline on first use, including after an upgrade.
    const initial = !Object.keys(seen).length;
    const current = route();
    let changed = false, count = 0;
    for (const p of state.projects) {
      if (p.id === "__marketing__") continue;
      for (const c of p.chats) {
        const id = `${p.id}|${c.id}`;
        const reading = !document.hidden && !dialog.open && $("#marketing-overlay").hidden &&
          p.id === current.pid && c.id === current.cid && chat?.id === c.id && !userScrolledUp;
        const n = Math.max(0, c.messages - (busy(c) ? 1 : 0));
        if ((reading || initial) && n !== seen[id]) {
          seen[id] = n;
          changed = true;
        }
        if (!busy(c) && c.messages > (seen[id] ?? 0)) count++;
      }
    }
    if (changed) persist();
    $("#activity-count").textContent = count ? `${count} unread` : "";
    for (const btn of document.querySelectorAll("#projects .task[data-open]")) {
      const c = chatSummary(...btn.dataset.open.split("|"));
      btn.classList.toggle("unread", !!c && !busy(c) && c.messages > (seen[btn.dataset.open] ?? 0));
    }
  }

  function open(tab = "recent") {
    $(".app").classList.remove("nav-open");
    view = tab;
    limit = 40;
    search.value = "";
    filter.innerHTML = '<option value="">All projects</option>' + state.projects
      .filter(p => p.id !== "__marketing__")
      .map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
    rows = [];
    info.textContent = "Loading activity…";
    $("#activity-read").hidden = true;
    $("#activity-tabs").replaceChildren();
    list.replaceChildren();
    list.datasetSignature = "";
    dialog.showModal();
    search.focus();
    reload();
  }

  async function reload() {
    if (!dialog.open) return;
    const ticket = ++request;
    try {
      const data = await api("/api/activity", {saved: [...new Set([...bookmarks, ...pinnedMsgs])]});
      if (ticket !== request || !dialog.open) return;
      rows = data.chats;
      render();
    } catch (err) {
      if (ticket === request) info.textContent = err.message;
    }
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    const matches = c => !query || [c.title, c.preview, nameOf(c.last_agent || ""), project(c.project)?.name]
      .some(s => s?.toLowerCase().includes(query));
    const scoped = rows.filter(c => !filter.value || c.project === filter.value);
    const recent = scoped.filter(c => !c.archived && matches(c));
    const groups = {
      recent, active: recent.filter(busy), attention: recent.filter(c => c.failed && !busy(c)),
      unread: recent.filter(c => !busy(c) && unread(c)),
      saved: scoped.flatMap(c => c.saved.map(m => ({...c, index: m.index, preview: m.preview,
        last_agent: m.agent, updated: m.time || c.updated}))).filter(matches)
        .sort((a,b) => b.updated.localeCompare(a.updated)),
      archived: scoped.filter(c => c.archived && matches(c))
    };
    const tabsEl = $("#activity-tabs");
    const focusTab = document.activeElement?.dataset.activityTab;
    const buttons = Object.entries(tabs).map(([id, label]) =>
      `<button type="button" data-activity-tab="${id}" aria-pressed="${id === view}">${label} <span>${groups[id].length}</span></button>`).join("");
    if (tabsEl.innerHTML !== buttons) {
      tabsEl.innerHTML = buttons;
      if (focusTab) tabsEl.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
    }
    visible = groups[view];
    const html = visible.slice(0, limit).map(c => {
      const tag = c.index != null ? (pinnedMsgs.has(`${key(c)}|${c.index}`) ? "Pinned" : "Bookmark")
        : c.archived ? "Archived" : busy(c) ? (c.status === "running" ? "Running" : "Queued")
        : c.failed ? "Failed" : c.stopped ? "Stopped" : c.messages ? "Done" : "Empty";
      const id = esc(key(c));
      const meta = [project(c.project)?.name || c.project, c.last_agent && nameOf(c.last_agent),
        c.index == null && c.files && `${c.files} file${c.files === 1 ? "" : "s"} changed`].filter(Boolean).join("  ·  ");
      return `<div class="activity-row">
        <button type="button" class="activity-link" data-conversation="${id}" data-index="${c.index ?? ""}">
          <span class="activity-meta"><span class="activity-tag" data-tag="${tag}">${tag}</span>
            <span class="activity-project">${esc(meta)}</span><time title="${esc(new Date(c.updated).toLocaleString())}">${esc(ago(c.updated))}</time></span>
          <strong>${!busy(c) && unread(c) ? '<i aria-label="Unread"></i>' : ""}${esc(c.title)}</strong>
          ${c.preview ? `<span class="activity-preview">${esc(preview(c.preview))}</span>` : ""}
        </button>
        ${busy(c) || c.index != null ? "" : `<button type="button" class="ghost" data-archive="${id}" aria-label="${c.archived ? "Restore" : "Archive"} ${esc(c.title)}">${c.archived ? "Restore" : "Archive"}</button>`}
      </div>`;
    }).join("");
    const empty = {recent:"No conversations yet", active:"No active tasks", attention:"No failed tasks",
      unread:"You’re caught up", saved:"Bookmark or pin a reply to find it here", archived:"No archived chats"};
    const content = html ? html + (visible.length > limit ? '<button class="btn" id="activity-more">Show more</button>' : "")
      : `<div class="activity-empty">${glyph(query ? "review" : "book",26)}${query ? "No matches for this search" : empty[view]}</div>`;
    if (content !== list.datasetSignature) {
      const focus = list.contains(document.activeElement) ? document.activeElement.dataset : null;
      list.innerHTML = content;
      list.datasetSignature = content;
      if (focus) {
        const next = [...list.querySelectorAll("button")].find(b =>
          focus.archive ? b.dataset.archive === focus.archive :
          b.dataset.conversation === focus.conversation && b.dataset.index === focus.index);
        (next || search).focus({preventScroll:true});
      }
    }
    const unit = view === "saved" ? ["saved reply","saved replies"] : ["chat","chats"];
    info.textContent = `${visible.length} ${unit[visible.length === 1 ? 0 : 1]}`;
    $("#activity-read").hidden = !["recent", "unread"].includes(view) || !groups.unread.length;
    $("#activity-read").textContent = query || filter.value ? "Mark matches read" : "Mark all read";
  }

  function resetList() {
    limit = 40;
    render();
    list.scrollTop = 0;
  }
  search.oninput = filter.onchange = resetList;
  $("#activity-open").onclick = () => open();
  $("#activity-close").onclick = () => dialog.close();
  $("#activity-read").onclick = () => {
    for (const c of visible) if (!busy(c)) seen[key(c)] = c.messages;
    persist();
    updateIndicators();
    render();
  };
  dialog.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Enter" && event.target === search) {
      event.preventDefault();
      list.querySelector(".activity-link")?.click();
    }
  });
  dialog.addEventListener("close", () => { request++; list.datasetSignature = ""; updateIndicators(); });
  dialog.addEventListener("click", async event => {
    const btn = event.target.closest("button");
    if (!btn) return;
    const {activityTab, archive, conversation, index} = btn.dataset;
    if (activityTab) { view = activityTab; resetList(); }
    if (btn.id === "activity-more") { limit += 40; render(); }
    if (conversation) {
      dialog.close();
      const [pid, cid] = conversation.split("|");
      $("#search").value = "";
      searchResults = null;
      collapsed[pid] = false;
      expandedProjects.add(pid);
      renderSidebar();
      if (index) openMessage(pid, cid, Number(index));
      else go(pid, cid);
    }
    if (archive) {
      const [pid, cid] = archive.split("|");
      const archived = !rows.find(c => key(c) === archive).archived;
      btn.disabled = true;
      try {
        await api("/api/chats/update", {project: pid, chat: cid, archived});
        if (archived && pid === route().pid && cid === route().cid) go(pid);
        else await refresh(true);
      } catch (err) { info.textContent = err.message; btn.disabled = false; }
    }
  });
  return { open, reload, updateIndicators };
}
