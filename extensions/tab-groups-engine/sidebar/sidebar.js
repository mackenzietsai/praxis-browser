// Praxis Tab Groups Engine — Safari-Style Minimalist Sidebar (sidebar.js)
// Unified terminology ("Unload Tab" / "Unload Group") + full Bookmarks & History management.

const ungroupedSection = document.getElementById("ungrouped-section");
const groupsSection = document.getElementById("groups-section");
const popover = document.getElementById("popover-menu");

let ungroupedExpanded = true;
let lastState = null;
let currentView = "tabs"; // "tabs" | "bookmarks" | "history"
let bookmarkQuery = "";
let historyQuery = "";
let editingGroupId = null;
const collapsedFolders = new Set();

const SVG_GROUP_ICON = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="8.2" height="8.2" rx="1.8"/><path d="M5.8 10.2v2a1.8 1.8 0 0 0 1.8 1.8h4.6A1.8 1.8 0 0 0 14 12.2V7.6a1.8 1.8 0 0 0-1.8-1.8h-2"/></svg>`;
const SVG_WORKSPACE_ICON = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><line x1="2" y1="6" x2="14" y2="6"/></svg>`;
const SVG_FOLDER_ICON = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.3 1.5h5.3A1.2 1.2 0 0 1 14 5.7v6.1A1.2 1.2 0 0 1 12.8 13H3.2A1.2 1.2 0 0 1 2 11.8Z"/></svg>`;
const SVG_MORE = `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/></svg>`;
const SVG_CHEVRON = `<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 2.5 7.8 6 4.2 9.5"/></svg>`;
const SVG_SHIELD = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.8 3 3.8v3.9c0 3.2 2.1 5.6 5 6.5 2.9-.9 5-3.3 5-6.5V3.8L8 1.8Z"/></svg>`;
const SVG_MOON = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 9.7A5.3 5.3 0 1 1 6.3 3a4.2 4.2 0 0 0 6.7 6.7Z"/></svg>`;
const FALLBACK_GLOBE_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 16 16' fill='none' stroke='%238e8e93' stroke-width='1.2'%3E%3Ccircle cx='8' cy='8' r='6.2'/%3E%3Cellipse cx='8' cy='8' rx='3' ry='6.2'/%3E%3Cline x1='1.8' y1='8' x2='14.2' y2='8'/%3E%3Cline x1='2.8' y1='5' x2='13.2' y2='5'/%3E%3Cline x1='2.8' y1='11' x2='13.2' y2='11'/%3E%3C/svg%3E";

let cachedWindowId = null;

async function getMyWindowId() {
  if (Number.isFinite(cachedWindowId)) return cachedWindowId;
  const win = await browser.windows.getCurrent().catch(() => null);
  if (Number.isFinite(win?.id)) cachedWindowId = win.id;
  return cachedWindowId;
}

async function send(msg) {
  const windowId = await getMyWindowId();
  return browser.runtime.sendMessage({ windowId, ...msg });
}

function closePopover() {
  popover.classList.add("hidden");
  popover.innerHTML = "";
}

function openPopoverAt(x, y, items) {
  popover.innerHTML = "";
  for (const item of items) {
    if (item === "---") {
      const sep = document.createElement("div");
      sep.className = "popover-sep";
      popover.appendChild(sep);
      continue;
    }
    const btn = document.createElement("button");
    btn.className = "popover-item" + (item.danger ? " danger" : "");
    btn.textContent = item.label;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      closePopover();
      item.onClick();
    });
    popover.appendChild(btn);
  }
  popover.classList.remove("hidden");
  const popW = popover.offsetWidth || 210;
  const popH = popover.offsetHeight || 150;
  let left = Math.min(x, window.innerWidth - popW - 8);
  left = Math.max(8, left);
  let top = y;
  if (top + popH > window.innerHeight - 8) {
    top = Math.max(8, y - popH);
  }
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

function openPopoverForElement(anchorEl, items) {
  const rect = anchorEl.getBoundingClientRect();
  openPopoverAt(rect.right - 210, rect.bottom + 4, items);
}

document.addEventListener("click", () => closePopover());
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closePopover();
});

function attachDropTarget(el, targetGroupId) {
  el.addEventListener("dragover", (e) => {
    e.preventDefault();
    el.classList.add("drag-over");
  });
  el.addEventListener("dragleave", () => el.classList.remove("drag-over"));
  el.addEventListener("drop", (e) => {
    e.preventDefault();
    el.classList.remove("drag-over");
    const tabId = Number(e.dataTransfer.getData("text/plain"));
    if (Number.isFinite(tabId)) {
      send({ type: "MOVE_TAB_TO_GROUP", tabId, targetGroupId });
    }
  });
}

// ---------------------------------------------------------------------------
// Unified Menus ("Unload Tab" / "Unload Group" matching Firefox native menu)
// ---------------------------------------------------------------------------

function buildTabMenuItems(tab, currentGroupId) {
  const items = [];
  if (!tab.discarded) {
    items.push({
      label: "Unload Tab (0 RAM)",
      onClick: () => send({ type: "HIBERNATE_TAB", tabId: tab.id })
    });
  }
  items.push({
    label: tab.whitelisted ? "Remove Domain from Whitelist" : "Never-Unload Whitelist Domain",
    onClick: () => send({ type: "TOGGLE_WHITELIST_DOMAIN", url: tab.url })
  });
  if (lastState?.groups?.length) {
    items.push("---");
    for (const g of lastState.groups) {
      if (g.id !== currentGroupId) {
        items.push({
          label: `Move to "${g.name}"`,
          onClick: () => send({ type: "MOVE_TAB_TO_GROUP", tabId: tab.id, targetGroupId: g.id })
        });
      }
    }
    if (currentGroupId) {
      items.push({
        label: "Move to Ungrouped Tabs",
        onClick: () => send({ type: "MOVE_TAB_TO_GROUP", tabId: tab.id, targetGroupId: null })
      });
    }
  }
  items.push("---");
  items.push({
    label: currentGroupId ? "Remove from Tab Group" : "Close Tab",
    danger: true,
    onClick: async () => {
      await send({ type: "CLOSE_TAB", tabId: tab.id });
      await render();
    }
  });
  return items;
}

function buildUngroupedMenuItems(ungroupedTabs) {
  const n = ungroupedTabs.length;
  return [
    {
      label: `New Tab Group with ${n} ${n === 1 ? "Tab" : "Tabs"}`,
      onClick: async () => {
        const res = await send({ type: "NEW_GROUP_FROM_UNGROUPED", name: "Untitled" });
        if (res?.group?.id) {
          editingGroupId = res.group.id;
          render();
        }
      }
    },
    {
      label: "Unload All Ungrouped Tabs (0 RAM)",
      onClick: () => send({ type: "HIBERNATE_UNGROUPED" })
    },
    "---",
    {
      label: "Copy All Links",
      onClick: () => {
        const urls = ungroupedTabs.map((t) => t.url).filter(Boolean).join("\n");
        navigator.clipboard.writeText(urls).catch(() => {});
      }
    }
  ];
}

function buildGroupMenuItems(g) {
  return [
    {
      label: "New Tab in Group",
      onClick: () => send({ type: "CREATE_TAB_IN_GROUP", groupId: g.id })
    },
    {
      label: g.closed ? "Open Tab Group" : "Close & Unload Group (0 RAM)",
      onClick: () =>
        g.closed
          ? send({ type: "SWITCH_GROUP", groupId: g.id })
          : send({ type: "CLOSE_GROUP", groupId: g.id })
    },
    {
      label: "Copy Links",
      onClick: () => {
        const urls = (g.tabs || []).map((t) => t.url).filter(Boolean).join("\n");
        navigator.clipboard.writeText(urls).catch(() => {});
      }
    },
    "---",
    {
      label: "Rename",
      onClick: () => {
        editingGroupId = g.id;
        render();
      }
    },
    {
      label: "Delete",
      danger: true,
      onClick: () => {
        send({ type: "DELETE_GROUP", groupId: g.id, closeTabs: false });
      }
    }
  ];
}

// ---------------------------------------------------------------------------
// Full-Featured Bookmarks View (Search, Add Current Tab, New Folder, Edit, Delete)
// ---------------------------------------------------------------------------

async function getActiveTabInfo() {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

function buildBookmarkMenuItems(node) {
  return [
    {
      label: "Open in New Tab",
      onClick: () => browser.tabs.create({ url: node.url })
    },
    {
      label: "Copy Link",
      onClick: () => navigator.clipboard.writeText(node.url || "").catch(() => {})
    },
    "---",
    {
      label: "Edit Title",
      onClick: async () => {
        const title = prompt("Bookmark title:", node.title || "");
        if (title !== null && title.trim()) {
          await browser.bookmarks.update(node.id, { title: title.trim() });
          render();
        }
      }
    },
    {
      label: "Edit URL",
      onClick: async () => {
        const url = prompt("Bookmark URL:", node.url || "");
        if (url !== null && url.trim()) {
          await browser.bookmarks.update(node.id, { url: url.trim() });
          render();
        }
      }
    },
    "---",
    {
      label: "Delete Bookmark",
      danger: true,
      onClick: async () => {
        await browser.bookmarks.remove(node.id);
        render();
      }
    }
  ];
}

function buildFolderMenuItems(folder) {
  return [
    {
      label: "Bookmark Current Tab Here",
      onClick: async () => {
        const tab = await getActiveTabInfo();
        if (tab?.url) {
          await browser.bookmarks.create({
            parentId: folder.id,
            title: tab.title || tab.url,
            url: tab.url
          });
          render();
        }
      }
    },
    {
      label: "New Subfolder",
      onClick: async () => {
        const name = prompt("New folder name:");
        if (name && name.trim()) {
          await browser.bookmarks.create({ parentId: folder.id, title: name.trim() });
          render();
        }
      }
    },
    "---",
    {
      label: "Rename Folder",
      onClick: async () => {
        const name = prompt("Rename folder:", folder.title || "");
        if (name && name.trim()) {
          await browser.bookmarks.update(folder.id, { title: name.trim() });
          render();
        }
      }
    },
    {
      label: "Delete Folder",
      danger: true,
      onClick: async () => {
        if (confirm(`Delete folder "${folder.title}" and all bookmarks inside?`)) {
          await browser.bookmarks.removeTree(folder.id);
          render();
        }
      }
    }
  ];
}

async function renderBookmarksView() {
  ungroupedSection.innerHTML = "";
  groupsSection.innerHTML = "";

  const bar = document.createElement("div");
  bar.className = "view-toolbar";

  const back = document.createElement("button");
  back.className = "back-btn";
  back.textContent = "‹ Tab Groups";
  back.addEventListener("click", () => {
    currentView = "tabs";
    render();
  });
  bar.appendChild(back);

  const actions = document.createElement("div");
  actions.style.display = "flex";
  actions.style.gap = "4px";

  const btnAddCur = document.createElement("button");
  btnAddCur.className = "icon-btn";
  btnAddCur.title = "Bookmark Current Tab";
  btnAddCur.textContent = "+";
  btnAddCur.addEventListener("click", async () => {
    const tab = await getActiveTabInfo();
    if (tab?.url) {
      await browser.bookmarks.create({
        parentId: "toolbar_____",
        title: tab.title || tab.url,
        url: tab.url
      }).catch(() => browser.bookmarks.create({ title: tab.title || tab.url, url: tab.url }));
      render();
    }
  });
  actions.appendChild(btnAddCur);

  const btnNewFolder = document.createElement("button");
  btnNewFolder.className = "icon-btn";
  btnNewFolder.title = "New Bookmark Folder";
  btnNewFolder.innerHTML = SVG_FOLDER_ICON;
  btnNewFolder.addEventListener("click", async () => {
    const name = prompt("New bookmark folder name:");
    if (name && name.trim()) {
      await browser.bookmarks.create({ parentId: "toolbar_____", title: name.trim() })
        .catch(() => browser.bookmarks.create({ title: name.trim() }));
      render();
    }
  });
  actions.appendChild(btnNewFolder);
  bar.appendChild(actions);
  ungroupedSection.appendChild(bar);

  const search = document.createElement("input");
  search.className = "view-search";
  search.type = "search";
  search.placeholder = "Search Bookmarks...";
  search.value = bookmarkQuery;
  search.addEventListener("input", (e) => {
    bookmarkQuery = e.target.value;
    renderBookmarkList();
  });
  ungroupedSection.appendChild(search);

  await renderBookmarkList();
}

async function renderBookmarkList() {
  groupsSection.innerHTML = "";
  const q = bookmarkQuery.trim().toLowerCase();

  if (q) {
    const matches = await browser.bookmarks.search(q);
    for (const node of matches) {
      if (!node.url) continue;
      groupsSection.appendChild(makeBookmarkRow(node, 0));
    }
    if (groupsSection.children.length === 0) {
      const empty = document.createElement("div");
      empty.className = "section-heading";
      empty.textContent = "No matching bookmarks";
      groupsSection.appendChild(empty);
    }
    return;
  }

  const tree = await browser.bookmarks.getTree();
  const renderNodes = (nodes, depth = 0) => {
    for (const node of nodes) {
      if (node.url) {
        groupsSection.appendChild(makeBookmarkRow(node, depth));
      } else if (node.children) {
        const isRoot = depth === 0;
        if (!isRoot && node.title) {
          const isCollapsed = collapsedFolders.has(node.id);
          const fRow = document.createElement("div");
          fRow.className = "row folder-row";
          fRow.style.paddingLeft = `${8 + Math.min(depth - 1, 3) * 12}px`;
          fRow.addEventListener("click", () => {
            if (isCollapsed) collapsedFolders.delete(node.id);
            else collapsedFolders.add(node.id);
            renderBookmarkList();
          });
          fRow.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            e.stopPropagation();
            openPopoverAt(e.clientX, e.clientY, buildFolderMenuItems(node));
          });

          const icon = document.createElement("span");
          icon.className = "row-icon";
          icon.innerHTML = SVG_FOLDER_ICON;
          fRow.appendChild(icon);

          const title = document.createElement("span");
          title.className = "row-title";
          title.textContent = node.title;
          fRow.appendChild(title);

          const right = document.createElement("span");
          right.className = "row-right";
          const hover = document.createElement("span");
          hover.className = "hover-controls";
          const more = document.createElement("button");
          more.className = "more-btn";
          more.innerHTML = SVG_MORE;
          more.addEventListener("click", (e) => {
            e.stopPropagation();
            openPopoverForElement(more, buildFolderMenuItems(node));
          });
          hover.appendChild(more);
          const chev = document.createElement("span");
          chev.className = "chevron" + (!isCollapsed ? " open" : "");
          chev.innerHTML = SVG_CHEVRON;
          hover.appendChild(chev);
          right.appendChild(hover);
          fRow.appendChild(right);
          groupsSection.appendChild(fRow);

          if (!isCollapsed) renderNodes(node.children, depth + 1);
        } else {
          renderNodes(node.children, depth + 1);
        }
      }
    }
  };
  renderNodes(tree, 0);
}

function makeBookmarkRow(node, depth) {
  const row = document.createElement("div");
  row.className = "row tab-row";
  row.style.paddingLeft = `${10 + Math.min(depth, 3) * 12}px`;
  row.addEventListener("click", () => browser.tabs.create({ url: node.url }));
  row.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openPopoverAt(e.clientX, e.clientY, buildBookmarkMenuItems(node));
  });

  const icon = document.createElement("img");
  icon.className = "tab-favicon";
  icon.src = FALLBACK_GLOBE_DATA_URI;
  row.appendChild(icon);

  const title = document.createElement("span");
  title.className = "row-title";
  title.textContent = node.title || node.url;
  title.title = node.url;
  row.appendChild(title);

  const right = document.createElement("span");
  right.className = "row-right";
  const hover = document.createElement("span");
  hover.className = "hover-controls";
  const more = document.createElement("button");
  more.className = "more-btn";
  more.innerHTML = SVG_MORE;
  more.addEventListener("click", (e) => {
    e.stopPropagation();
    openPopoverForElement(more, buildBookmarkMenuItems(node));
  });
  hover.appendChild(more);
  right.appendChild(hover);
  row.appendChild(right);
  return row;
}

// ---------------------------------------------------------------------------
// Full-Featured History View (Search, Open, Copy, Delete Item)
// ---------------------------------------------------------------------------

async function renderHistoryView() {
  ungroupedSection.innerHTML = "";
  groupsSection.innerHTML = "";

  const bar = document.createElement("div");
  bar.className = "view-toolbar";
  const back = document.createElement("button");
  back.className = "back-btn";
  back.textContent = "‹ Tab Groups";
  back.addEventListener("click", () => {
    currentView = "tabs";
    render();
  });
  bar.appendChild(back);
  ungroupedSection.appendChild(bar);

  const search = document.createElement("input");
  search.className = "view-search";
  search.type = "search";
  search.placeholder = "Search History...";
  search.value = historyQuery;
  search.addEventListener("input", (e) => {
    historyQuery = e.target.value;
    renderHistoryList();
  });
  ungroupedSection.appendChild(search);

  await renderHistoryList();
}

async function renderHistoryList() {
  groupsSection.innerHTML = "";
  if (!browser.history) {
    const msg = document.createElement("div");
    msg.className = "section-heading";
    msg.textContent = "History API unavailable";
    groupsSection.appendChild(msg);
    return;
  }

  const items = await browser.history.search({
    text: historyQuery.trim(),
    startTime: 0,
    maxResults: 100
  });

  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "section-heading";
    empty.textContent = "No history entries yet";
    groupsSection.appendChild(empty);
    return;
  }

  for (const item of items) {
    if (!item.url) continue;
    const row = document.createElement("div");
    row.className = "row tab-row";
    row.addEventListener("click", () => browser.tabs.create({ url: item.url }));

    const menuItems = [
      { label: "Open in New Tab", onClick: () => browser.tabs.create({ url: item.url }) },
      { label: "Copy Link", onClick: () => navigator.clipboard.writeText(item.url).catch(() => {}) },
      "---",
      {
        label: "Delete from History",
        danger: true,
        onClick: async () => {
          await browser.history.deleteUrl({ url: item.url });
          renderHistoryList();
        }
      }
    ];

    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPopoverAt(e.clientX, e.clientY, menuItems);
    });

    const icon = document.createElement("img");
    icon.className = "tab-favicon";
    icon.src = FALLBACK_GLOBE_DATA_URI;
    row.appendChild(icon);

    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = item.title || item.url;
    title.title = item.url;
    row.appendChild(title);

    const right = document.createElement("span");
    right.className = "row-right";
    const hover = document.createElement("span");
    hover.className = "hover-controls";
    const more = document.createElement("button");
    more.className = "more-btn";
    more.innerHTML = SVG_MORE;
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      openPopoverForElement(more, menuItems);
    });
    hover.appendChild(more);
    right.appendChild(hover);
    row.appendChild(right);
    groupsSection.appendChild(row);
  }
}

// ---------------------------------------------------------------------------
// Main Tab Groups View
// ---------------------------------------------------------------------------

function makeTabRow(tab, currentGroupId) {
  const row = document.createElement("div");
  row.className =
    "row tab-row" +
    (tab.active ? " selected" : "") +
    (tab.discarded ? " discarded" : "");
  row.draggable = tab.id != null;
  row.dataset.tabId = tab.id != null ? String(tab.id) : "";

  if (tab.id != null) {
    row.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("text/plain", String(tab.id));
    });
  }

  row.addEventListener("click", () => {
    send({
      type: "ACTIVATE_TAB",
      tabId: tab.id,
      groupId: currentGroupId,
      savedIndex: tab.savedIndex ?? null
    });
  });

  row.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openPopoverAt(e.clientX, e.clientY, buildTabMenuItems(tab, currentGroupId));
  });

  const icon = document.createElement("img");
  icon.className = "tab-favicon";
  icon.src = tab.favIconUrl || FALLBACK_GLOBE_DATA_URI;
  icon.onerror = () => {
    icon.src = FALLBACK_GLOBE_DATA_URI;
  };
  row.appendChild(icon);

  const title = document.createElement("span");
  title.className = "row-title";
  title.textContent = tab.title || tab.url;
  title.title = tab.url;
  row.appendChild(title);

  const right = document.createElement("span");
  right.className = "row-right";

  if (tab.whitelisted) {
    const s = document.createElement("span");
    s.className = "status-icon shield";
    s.title = "Never-Unload Whitelisted";
    s.innerHTML = SVG_SHIELD;
    right.appendChild(s);
  }
  if (tab.discarded) {
    const m = document.createElement("span");
    m.className = "status-icon";
    m.title = "Unloaded (0 RAM)";
    m.innerHTML = SVG_MOON;
    right.appendChild(m);
  }

  const hover = document.createElement("span");
  hover.className = "hover-controls";
  const moreBtn = document.createElement("button");
  moreBtn.className = "more-btn";
  moreBtn.title = "Tab Actions";
  moreBtn.innerHTML = SVG_MORE;
  moreBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openPopoverForElement(moreBtn, buildTabMenuItems(tab, currentGroupId));
  });
  hover.appendChild(moreBtn);
  right.appendChild(hover);
  row.appendChild(right);
  return row;
}

function syncFooterHighlight() {
  document.getElementById("btn-footer-bookmarks").classList.toggle("active-view", currentView === "bookmarks");
  document.getElementById("btn-footer-history").classList.toggle("active-view", currentView === "history");
}

let renderSeq = 0;
let renderTimer = null;

function scheduleRender(delayMs = 40) {
  if (currentView !== "tabs") return;
  if (renderTimer) clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    renderTimer = null;
    render();
  }, delayMs);
}

async function render() {
  const mySeq = ++renderSeq;
  syncFooterHighlight();
  if (currentView === "bookmarks") {
    await renderBookmarksView();
    return;
  }
  if (currentView === "history") {
    await renderHistoryView();
    return;
  }

  const state = await send({ type: "GET_STATE" });
  if (!state || mySeq !== renderSeq) return;
  lastState = state;

  ungroupedSection.innerHTML = "";
  const uHeader = document.createElement("div");
  const isUngroupedActive = state.activeGroupId === null && !state.ungroupedTabs.some((t) => t.active);
  uHeader.className = "row" + (isUngroupedActive ? " selected" : "");
  attachDropTarget(uHeader, null);
  uHeader.addEventListener("click", () => {
    if (state.activeGroupId === null) {
      ungroupedExpanded = !ungroupedExpanded;
      render();
    } else {
      ungroupedExpanded = true;
      send({ type: "SWITCH_GROUP", groupId: null });
    }
  });
  uHeader.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openPopoverAt(e.clientX, e.clientY, buildUngroupedMenuItems(state.ungroupedTabs));
  });

  const uIcon = document.createElement("span");
  uIcon.className = "row-icon";
  uIcon.innerHTML = SVG_WORKSPACE_ICON;
  uHeader.appendChild(uIcon);

  const uTitle = document.createElement("span");
  uTitle.className = "row-title";
  const tabCount = state.ungroupedTabs.length;
  uTitle.innerHTML = `Tabs <span class="row-subtitle">— ${tabCount} ${tabCount === 1 ? "Tab" : "Tabs"}</span>`;
  uHeader.appendChild(uTitle);

  const uRight = document.createElement("span");
  uRight.className = "row-right";

  const uHover = document.createElement("span");
  uHover.className = "hover-controls";
  const uMore = document.createElement("button");
  uMore.className = "more-btn";
  uMore.title = "Ungrouped Tabs Options";
  uMore.innerHTML = SVG_MORE;
  uMore.addEventListener("click", (e) => {
    e.stopPropagation();
    openPopoverForElement(uMore, buildUngroupedMenuItems(state.ungroupedTabs));
  });
  uHover.appendChild(uMore);

  const uChev = document.createElement("span");
  uChev.className = "chevron" + (ungroupedExpanded ? " open" : "");
  uChev.innerHTML = SVG_CHEVRON;
  uHover.appendChild(uChev);

  uRight.appendChild(uHover);
  uHeader.appendChild(uRight);
  ungroupedSection.appendChild(uHeader);

  if (ungroupedExpanded && state.ungroupedTabs.length > 0) {
    const uList = document.createElement("div");
    uList.className = "tab-children";
    attachDropTarget(uList, null);
    for (const tab of state.ungroupedTabs) {
      uList.appendChild(makeTabRow(tab, null));
    }
    ungroupedSection.appendChild(uList);
  }

  groupsSection.innerHTML = "";
  const heading = document.createElement("div");
  heading.className = "section-heading";
  heading.textContent = "Tab Groups";
  groupsSection.appendChild(heading);

  for (const g of state.groups) {
    const isActive = Boolean(g.activeInThisWindow);
    const hasActiveTab = isActive && (g.tabs || []).some((t) => t.active);

    const gRow = document.createElement("div");
    const isEditing = editingGroupId === g.id;
    gRow.className = "row" + ((isActive && !hasActiveTab) || isEditing ? " selected" : "");
    attachDropTarget(gRow, g.id);

    gRow.addEventListener("click", () => {
      if (editingGroupId === g.id) return;
      if (isActive) {
        send({ type: "CLOSE_GROUP", groupId: g.id });
      } else {
        send({ type: "SWITCH_GROUP", groupId: g.id });
      }
    });
    gRow.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPopoverAt(e.clientX, e.clientY, buildGroupMenuItems(g));
    });

    const gIcon = document.createElement("span");
    gIcon.className = "row-icon";
    gIcon.innerHTML = SVG_GROUP_ICON;
    gRow.appendChild(gIcon);

    if (isEditing) {
      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "inline-rename-input";
      inp.value = g.name;
      let committed = false;
      const finish = async (save) => {
        if (committed) return;
        committed = true;
        editingGroupId = null;
        const val = inp.value.trim();
        if (save && val && val !== g.name) {
          await send({ type: "RENAME_GROUP", groupId: g.id, name: val });
        } else {
          render();
        }
      };
      inp.addEventListener("click", (e) => e.stopPropagation());
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      });
      inp.addEventListener("blur", () => finish(true));
      gRow.appendChild(inp);
      requestAnimationFrame(() => {
        inp.focus();
        inp.select();
      });
    } else {
      const gTitle = document.createElement("span");
      gTitle.className = "row-title";
      const gCount = (g.tabs || []).length;
      const suffix = gCount > 0 ? ` <span class="row-subtitle">— ${gCount} ${gCount === 1 ? "Tab" : "Tabs"}</span>` : "";
      gTitle.innerHTML = `${g.name.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))}${suffix}`;
      gRow.appendChild(gTitle);
    }

    const right = document.createElement("span");
    right.className = "row-right";

    if (g.closed) {
      const m = document.createElement("span");
      m.className = "status-icon";
      m.title = "Closed & Unloaded (0 RAM)";
      m.innerHTML = SVG_MOON;
      right.appendChild(m);
    }

    const hover = document.createElement("span");
    hover.className = "hover-controls";

    const moreBtn = document.createElement("button");
    moreBtn.className = "more-btn";
    moreBtn.title = "Tab Group Options";
    moreBtn.innerHTML = SVG_MORE;
    moreBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openPopoverForElement(moreBtn, buildGroupMenuItems(g));
    });
    hover.appendChild(moreBtn);

    const chev = document.createElement("span");
    chev.className = "chevron" + (isActive ? " open" : "");
    chev.innerHTML = SVG_CHEVRON;
    hover.appendChild(chev);

    right.appendChild(hover);
    gRow.appendChild(right);
    groupsSection.appendChild(gRow);

    if (isActive && g.tabs.length > 0) {
      const tList = document.createElement("div");
      tList.className = "tab-children";
      attachDropTarget(tList, g.id);
      for (const tab of g.tabs) {
        tList.appendChild(makeTabRow(tab, g.id));
      }
      groupsSection.appendChild(tList);
    }
  }
}

document.getElementById("btn-new-group").addEventListener("click", async () => {
  const res = await send({ type: "CREATE_GROUP", name: "Untitled" });
  if (res?.group?.id) {
    currentView = "tabs";
    editingGroupId = res.group.id;
    render();
  }
});

document.getElementById("btn-hibernate-idle").addEventListener("click", () => {
  send({ type: "HIBERNATE_ALL_IDLE" });
});

document.getElementById("btn-options").addEventListener("click", () => {
  browser.runtime.openOptionsPage();
});

document.getElementById("btn-footer-bookmarks").addEventListener("click", () => {
  currentView = currentView === "bookmarks" ? "tabs" : "bookmarks";
  render();
});

document.getElementById("btn-footer-history").addEventListener("click", () => {
  currentView = currentView === "history" ? "tabs" : "history";
  render();
});

browser.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "STATE_UPDATED" && currentView === "tabs") scheduleRender(20);
});

browser.tabs.onRemoved.addListener(() => scheduleRender(40));
browser.tabs.onCreated.addListener(() => scheduleRender(40));
browser.tabs.onActivated.addListener(() => scheduleRender(40));
browser.tabs.onUpdated.addListener((_id, info) => {
  if (info.title || info.url || info.discarded !== undefined || info.favIconUrl) {
    scheduleRender(60);
  }
});

render();
