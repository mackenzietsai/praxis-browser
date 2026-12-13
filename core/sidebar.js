// Praxis Browser Core — Native Chrome Safari Sidebar (chrome://praxis/content/sidebar.js)
// Direct Chrome Core UI (NO WebExtension runtime, NO Retrofit).

const { PraxisTabGroups } = ChromeUtils.importESModule(
  "resource://praxis/PraxisTabGroups.sys.mjs"
);
const { PlacesUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PlacesUtils.sys.mjs"
);
const { AppConstants } = ChromeUtils.importESModule(
  "resource://gre/modules/AppConstants.sys.mjs"
);

const topWin = window.browsingContext?.topChromeWindow || window.top;
const ungroupedSection = document.getElementById("ungrouped-section");
const groupsSection = document.getElementById("groups-section");
const popover = document.getElementById("popover-menu");
const selectionPill = document.getElementById("selection-pill");

let ungroupedExpanded = true;
let lastState = null;
let currentView = "tabs"; // "tabs" | "bookmarks" | "history"
let bookmarkQuery = "";
let historyQuery = "";
let editingGroupId = null;
let lastAnchorTab = null;
let draggedTabs = [];
const collapsedFolders = new Set();

const SVG_GROUP_ICON = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="8.2" height="8.2" rx="1.8"/><path d="M5.8 10.2v2a1.8 1.8 0 0 0 1.8 1.8h4.6A1.8 1.8 0 0 0 14 12.2V7.6a1.8 1.8 0 0 0-1.8-1.8h-2"/></svg>`;
const SVG_WORKSPACE_ICON = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><line x1="2" y1="6" x2="14" y2="6"/></svg>`;
const SVG_FOLDER_ICON = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.3 1.5h5.3A1.2 1.2 0 0 1 14 5.7v6.1A1.2 1.2 0 0 1 12.8 13H3.2A1.2 1.2 0 0 1 2 11.8Z"/></svg>`;
const SVG_MORE = `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/></svg>`;
const SVG_CHEVRON = `<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 2.5 7.8 6 4.2 9.5"/></svg>`;
const SVG_SHIELD = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.8 3 3.8v3.9c0 3.2 2.1 5.6 5 6.5 2.9-.9 5-3.3 5-6.5V3.8L8 1.8Z"/></svg>`;
const SVG_MOON = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 9.7A5.3 5.3 0 1 1 6.3 3a4.2 4.2 0 0 0 6.7 6.7Z"/></svg>`;
const SVG_SPLIT = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="12" height="10" rx="1.8"/><line x1="8" y1="3" x2="8" y2="13"/></svg>`;

const FALLBACK_GLOBE_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 16 16' fill='none' stroke='%238e8e93' stroke-width='1.2'%3E%3Ccircle cx='8' cy='8' r='6.2'/%3E%3Cellipse cx='8' cy='8' rx='3' ry='6.2'/%3E%3Cline x1='1.8' y1='8' x2='14.2' y2='8'/%3E%3Cline x1='2.8' y1='5' x2='13.2' y2='5'/%3E%3Cline x1='2.8' y1='11' x2='13.2' y2='11'/%3E%3C/svg%3E";

function escapeHtml(text) {
  return String(text || "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

function isMultiSelectModifier(e) {
  return AppConstants.platform === "macosx" ? e.metaKey : e.ctrlKey;
}

// ---------------------------------------------------------------------------
// Clean Native Modal Helper (replaces raw browser prompt() / confirm())
// ---------------------------------------------------------------------------

function showModal({ title, fields = [], okLabel = "Save", danger = false }) {
  return new Promise((resolve) => {
    const backdrop = document.getElementById("modal-backdrop");
    const titleEl = document.getElementById("modal-title");
    const fieldsEl = document.getElementById("modal-fields");
    const btnOk = document.getElementById("modal-ok");
    const btnCancel = document.getElementById("modal-cancel");

    titleEl.textContent = title;
    fieldsEl.innerHTML = "";
    btnOk.textContent = okLabel;
    btnOk.style.background = danger ? "#ff453a" : "var(--accent)";

    const inputs = {};
    for (const f of fields) {
      const inp = document.createElement("input");
      inp.className = "modal-input";
      inp.type = "text";
      inp.placeholder = f.placeholder || "";
      inp.value = f.value || "";
      fieldsEl.appendChild(inp);
      inputs[f.id] = inp;
    }

    const cleanup = (result) => {
      backdrop.classList.add("hidden");
      btnOk.onclick = null;
      btnCancel.onclick = null;
      document.removeEventListener("keydown", onKey);
      resolve(result);
    };

    const submit = () => {
      const out = {};
      for (const f of fields) out[f.id] = inputs[f.id].value;
      cleanup(out);
    };

    const onKey = (e) => {
      if (e.key === "Escape") cleanup(null);
      else if (e.key === "Enter") submit();
    };

    btnOk.onclick = submit;
    btnCancel.onclick = () => cleanup(null);
    document.addEventListener("keydown", onKey);
    backdrop.classList.remove("hidden");

    const first = fields[0] ? inputs[fields[0].id] : btnOk;
    first?.focus?.();
    first?.select?.();
  });
}

// ---------------------------------------------------------------------------
// Popover Context Menus
// ---------------------------------------------------------------------------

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
  const popW = popover.offsetWidth || 220;
  const popH = popover.offsetHeight || 160;
  let left = Math.max(8, Math.min(x, window.innerWidth - popW - 8));
  let top = y + popH > window.innerHeight - 8 ? Math.max(8, y - popH) : y;
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

function openPopoverForElement(anchorEl, items) {
  const rect = anchorEl.getBoundingClientRect();
  openPopoverAt(rect.right - 220, rect.bottom + 4, items);
}

document.addEventListener("click", () => closePopover());
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closePopover();
});

function attachDropTarget(el, targetGroupId) {
  el.addEventListener("dragover", (e) => {
    if (!draggedTabs.length) return;
    e.preventDefault();
    el.classList.add("drag-over");
  });
  el.addEventListener("dragleave", () => el.classList.remove("drag-over"));
  el.addEventListener("drop", (e) => {
    e.preventDefault();
    el.classList.remove("drag-over");
    if (draggedTabs.length) {
      const tabs = [...draggedTabs];
      draggedTabs = [];
      PraxisTabGroups.moveTabsToGroup(topWin, tabs, targetGroupId);
    }
  });
}

function getActionTabs(clickedTabInfo) {
  if (!clickedTabInfo?.tab) return [];
  const gb = topWin.gBrowser;
  const multi = Array.from(gb?.selectedTabs || []);
  if (multi.length > 1 && multi.includes(clickedTabInfo.tab)) {
    return multi;
  }
  return [clickedTabInfo.tab];
}

function buildTabMenuItems(tabInfo, currentGroupId) {
  const items = [];
  const actionTabs = getActionTabs(tabInfo);
  const isMulti = actionTabs.length > 1;
  const n = actionTabs.length;

  // Split View creation / management directly inside Sidebar!
  if (isMulti && actionTabs.length === 2 && !actionTabs.some((t) => t.pinned || t.splitview)) {
    items.push({
      label: "Open 2 Tabs in Split View",
      onClick: () => PraxisTabGroups.createSplitViewFromTabs(topWin, actionTabs)
    });
  } else if (!isMulti && tabInfo.tab?.splitview) {
    items.push({
      label: "Reverse Split View Panes",
      onClick: () => PraxisTabGroups.reverseSplitView(tabInfo.tab)
    });
    items.push({
      label: "Separate Split View",
      onClick: () => PraxisTabGroups.separateSplitView(tabInfo.tab)
    });
  }

  if (items.length > 0) items.push("---");

  const canUnload = actionTabs.some((t) => !PraxisTabGroups.isTabDiscarded(t));
  if (canUnload && tabInfo.tab) {
    items.push({
      label: isMulti ? `Unload ${n} Tabs (0 RAM)` : "Unload Tab (0 RAM)",
      onClick: () => PraxisTabGroups.unloadTabs(actionTabs, true)
    });
  }

  if (!isMulti) {
    items.push({
      label: tabInfo.whitelisted ? "Remove Domain from Whitelist" : "Never-Unload Whitelist Domain",
      onClick: () => PraxisTabGroups.toggleWhitelistDomain(tabInfo.url)
    });
  }

  if (tabInfo.tab) {
    items.push("---");
    items.push({
      label: isMulti ? `New Tab Group with ${n} Tabs` : "New Tab Group with Tab",
      onClick: async () => {
        const g = await PraxisTabGroups.createGroupFromTabs(topWin, actionTabs, "Untitled");
        if (g?.id) {
          editingGroupId = g.id;
          render();
        }
      }
    });

    if (lastState?.groups?.length) {
      for (const g of lastState.groups) {
        if (g.id !== currentGroupId) {
          items.push({
            label: `Move to "${g.name}"`,
            onClick: () => PraxisTabGroups.moveTabsToGroup(topWin, actionTabs, g.id)
          });
        }
      }
    }
    if (currentGroupId) {
      items.push({
        label: "Move to Ungrouped Tabs",
        onClick: () => PraxisTabGroups.moveTabsToGroup(topWin, actionTabs, null)
      });
    }
  }

  items.push("---");
  items.push({
    label: isMulti
      ? (currentGroupId ? `Remove ${n} Tabs from Group` : `Close ${n} Tabs`)
      : (currentGroupId ? "Remove from Tab Group" : "Close Tab"),
    danger: true,
    onClick: () => {
      if (tabInfo.tab) {
        PraxisTabGroups.closeTabs(topWin, actionTabs);
      } else if (currentGroupId) {
        // Saved-only tab inside closed group
        const g = PraxisTabGroups.groups.find((x) => x.id === currentGroupId);
        if (g && Array.isArray(g.savedTabs)) {
          g.savedTabs = g.savedTabs.filter((_st, idx) => idx !== tabInfo.savedIndex);
          PraxisTabGroups.scheduleSave(true);
          render();
        }
      }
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
        const tabs = ungroupedTabs.map((t) => t.tab).filter(Boolean);
        const g = await PraxisTabGroups.createGroupFromTabs(topWin, tabs, "Untitled");
        if (g?.id) {
          editingGroupId = g.id;
          render();
        }
      }
    },
    {
      label: "Unload All Ungrouped Tabs (0 RAM)",
      onClick: () => PraxisTabGroups.unloadTabs(ungroupedTabs.map((t) => t.tab).filter(Boolean), true)
    },
    "---",
    {
      label: "Copy All Links",
      onClick: () => {
        const urls = ungroupedTabs.map((t) => t.url).filter(Boolean).join("\n");
        navigator.clipboard?.writeText(urls).catch(() => {});
      }
    }
  ];
}

function buildGroupMenuItems(g) {
  return [
    {
      label: "New Tab in Group",
      onClick: () => PraxisTabGroups.createTabInGroup(topWin, g.id)
    },
    {
      label: g.closed ? "Open Tab Group" : "Close & Unload Group (0 RAM)",
      onClick: () =>
        g.closed
          ? PraxisTabGroups.switchToGroup(topWin, g.id)
          : PraxisTabGroups.closeGroupInPlace(g.id, false)
    },
    {
      label: "Copy Links",
      onClick: () => {
        const urls = (g.tabs || []).map((t) => t.url).filter(Boolean).join("\n");
        navigator.clipboard?.writeText(urls).catch(() => {});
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
      onClick: () => PraxisTabGroups.deleteGroup(g.id, false)
    }
  ];
}

// ---------------------------------------------------------------------------
// Native Bookmarks View (PlacesUtils + real page-icon favicons)
// ---------------------------------------------------------------------------

function buildBookmarkMenuItems(node) {
  return [
    {
      label: "Open in New Tab",
      onClick: () => openUrlInCurrentWorkspace(node.uri)
    },
    {
      label: "Copy Link",
      onClick: () => navigator.clipboard?.writeText(node.uri || "").catch(() => {})
    },
    "---",
    {
      label: "Edit Bookmark",
      onClick: async () => {
        const res = await showModal({
          title: "Edit Bookmark",
          fields: [
            { id: "title", placeholder: "Title", value: node.title || "" },
            { id: "url", placeholder: "URL", value: node.uri || "" }
          ]
        });
        if (res && res.url?.trim()) {
          await PlacesUtils.bookmarks.update({
            guid: node.guid,
            title: res.title.trim() || res.url.trim(),
            url: res.url.trim()
          });
          renderBookmarkList();
        }
      }
    },
    "---",
    {
      label: "Delete Bookmark",
      danger: true,
      onClick: async () => {
        await PlacesUtils.bookmarks.remove(node.guid);
        renderBookmarkList();
      }
    }
  ];
}

function buildFolderMenuItems(folder) {
  return [
    {
      label: "Bookmark Current Tab Here",
      onClick: async () => {
        const tab = topWin.gBrowser.selectedTab;
        const url = PraxisTabGroups.getTabUrl(tab);
        if (url) {
          await PlacesUtils.bookmarks.insert({
            parentGuid: folder.guid,
            type: PlacesUtils.bookmarks.TYPE_BOOKMARK,
            title: PraxisTabGroups.getTabTitle(tab),
            url
          });
          renderBookmarkList();
        }
      }
    },
    {
      label: "New Subfolder",
      onClick: async () => {
        const res = await showModal({
          title: "New Subfolder",
          fields: [{ id: "name", placeholder: "Folder name", value: "" }]
        });
        if (res?.name?.trim()) {
          await PlacesUtils.bookmarks.insert({
            parentGuid: folder.guid,
            type: PlacesUtils.bookmarks.TYPE_FOLDER,
            title: res.name.trim()
          });
          renderBookmarkList();
        }
      }
    },
    "---",
    {
      label: "Rename Folder",
      onClick: async () => {
        const res = await showModal({
          title: "Rename Folder",
          fields: [{ id: "name", placeholder: "Folder name", value: folder.title || "" }]
        });
        if (res?.name?.trim()) {
          await PlacesUtils.bookmarks.update({ guid: folder.guid, title: res.name.trim() });
          renderBookmarkList();
        }
      }
    },
    {
      label: "Delete Folder",
      danger: true,
      onClick: async () => {
        const ok = await showModal({
          title: `Delete "${folder.title}" and all contents?`,
          okLabel: "Delete",
          danger: true
        });
        if (ok !== null) {
          await PlacesUtils.bookmarks.remove(folder.guid);
          renderBookmarkList();
        }
      }
    }
  ];
}

function openUrlInCurrentWorkspace(url) {
  const gb = topWin.gBrowser;
  const tab = gb.addTrustedTab(url, { inBackground: false });
  const activeGid = PraxisTabGroups.getActiveGroupId(topWin);
  if (activeGid) PraxisTabGroups.setTabGroupId(tab, activeGid);
  gb.selectedTab = tab;
}

async function renderBookmarksView() {
  ungroupedSection.innerHTML = "";
  groupsSection.innerHTML = "";
  selectionPill.classList.add("hidden");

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
    const tab = topWin.gBrowser.selectedTab;
    const url = PraxisTabGroups.getTabUrl(tab);
    if (url) {
      await PlacesUtils.bookmarks.insert({
        parentGuid: PlacesUtils.bookmarks.toolbarGuid,
        type: PlacesUtils.bookmarks.TYPE_BOOKMARK,
        title: PraxisTabGroups.getTabTitle(tab),
        url
      });
      renderBookmarkList();
    }
  });
  actions.appendChild(btnAddCur);

  const btnNewFolder = document.createElement("button");
  btnNewFolder.className = "icon-btn";
  btnNewFolder.title = "New Bookmark Folder";
  btnNewFolder.innerHTML = SVG_FOLDER_ICON;
  btnNewFolder.addEventListener("click", async () => {
    const res = await showModal({
      title: "New Bookmark Folder",
      fields: [{ id: "name", placeholder: "Folder name", value: "" }]
    });
    if (res?.name?.trim()) {
      await PlacesUtils.bookmarks.insert({
        parentGuid: PlacesUtils.bookmarks.toolbarGuid,
        type: PlacesUtils.bookmarks.TYPE_FOLDER,
        title: res.name.trim()
      });
      renderBookmarkList();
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
  const q = bookmarkQuery.trim();

  if (q) {
    const matches = await PlacesUtils.bookmarks.search({ query: q });
    for (const node of matches) {
      if (!node.url) continue;
      groupsSection.appendChild(makeBookmarkRow({ guid: node.guid, title: node.title, uri: node.url.href }, 0));
    }
    if (groupsSection.children.length === 0) {
      const empty = document.createElement("div");
      empty.className = "section-heading";
      empty.textContent = "No matching bookmarks";
      groupsSection.appendChild(empty);
    }
    return;
  }

  const tree = await PlacesUtils.promiseBookmarksTree(PlacesUtils.bookmarks.rootGuid);
  const roots = [
    { guid: PlacesUtils.bookmarks.toolbarGuid, label: "Bookmarks Toolbar" },
    { guid: PlacesUtils.bookmarks.menuGuid, label: "Bookmarks Menu" },
    { guid: PlacesUtils.bookmarks.unfiledGuid, label: "Other Bookmarks" }
  ];

  const byGuid = new Map((tree.children || []).map((c) => [c.guid, c]));

  const renderNodes = (nodes, depth) => {
    for (const node of nodes || []) {
      if (node.uri) {
        groupsSection.appendChild(makeBookmarkRow(node, depth));
      } else if (node.typeCode === PlacesUtils.bookmarks.TYPE_FOLDER) {
        const isCollapsed = collapsedFolders.has(node.guid);
        const fRow = document.createElement("div");
        fRow.className = "row folder-row";
        fRow.style.paddingLeft = `${8 + Math.min(depth, 4) * 12}px`;
        fRow.addEventListener("click", () => {
          if (isCollapsed) collapsedFolders.delete(node.guid);
          else collapsedFolders.add(node.guid);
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
        title.textContent = node.title || "Untitled Folder";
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
      }
    }
  };

  for (const r of roots) {
    const folder = byGuid.get(r.guid);
    if (folder) {
      renderNodes([{ ...folder, title: r.label }], 0);
    }
  }
}

function makeBookmarkRow(node, depth) {
  const row = document.createElement("div");
  row.className = "row tab-row";
  row.style.paddingLeft = `${10 + Math.min(depth, 4) * 12}px`;
  row.addEventListener("click", () => openUrlInCurrentWorkspace(node.uri));
  row.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openPopoverAt(e.clientX, e.clientY, buildBookmarkMenuItems(node));
  });

  const icon = document.createElement("img");
  icon.className = "tab-favicon";
  icon.src = node.uri?.startsWith("http") ? `page-icon:${node.uri}` : FALLBACK_GLOBE_DATA_URI;
  icon.onerror = () => {
    icon.src = FALLBACK_GLOBE_DATA_URI;
  };
  row.appendChild(icon);

  const title = document.createElement("span");
  title.className = "row-title";
  title.textContent = node.title || node.uri;
  title.title = node.uri;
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
// Native History View (Places SQLite + real page-icon favicons)
// ---------------------------------------------------------------------------

async function renderHistoryView() {
  ungroupedSection.innerHTML = "";
  groupsSection.innerHTML = "";
  selectionPill.classList.add("hidden");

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

async function queryHistory(q) {
  return PlacesUtils.withConnectionWrapper("PraxisSidebarHistory", async (db) => {
    const like = `%${q.trim().toLowerCase()}%`;
    const sql = q.trim()
      ? `SELECT url, title FROM moz_places WHERE visit_count > 0 AND (lower(url) LIKE :q OR lower(ifnull(title, '')) LIKE :q) ORDER BY last_visit_date DESC LIMIT 120`
      : `SELECT url, title FROM moz_places WHERE visit_count > 0 ORDER BY last_visit_date DESC LIMIT 120`;
    const rows = await db.executeCached(sql, q.trim() ? { q: like } : {});
    return rows.map((r) => ({
      url: r.getResultByName("url"),
      title: r.getResultByName("title")
    }));
  });
}

async function renderHistoryList() {
  groupsSection.innerHTML = "";
  const items = await queryHistory(historyQuery).catch(() => []);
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
    row.addEventListener("click", () => openUrlInCurrentWorkspace(item.url));

    const menuItems = [
      { label: "Open in New Tab", onClick: () => openUrlInCurrentWorkspace(item.url) },
      { label: "Copy Link", onClick: () => navigator.clipboard?.writeText(item.url).catch(() => {}) },
      "---",
      {
        label: "Delete from History",
        danger: true,
        onClick: async () => {
          await PlacesUtils.history.remove(item.url);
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
    icon.src = item.url.startsWith("http") ? `page-icon:${item.url}` : FALLBACK_GLOBE_DATA_URI;
    icon.onerror = () => {
      icon.src = FALLBACK_GLOBE_DATA_URI;
    };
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
// Main Tab Groups View (Synced 1:1 with Top Tab Bar + Multi-Select + Split View)
// ---------------------------------------------------------------------------

function makeTabRow(tabInfo, currentGroupId, splitMeta = {}) {
  const gb = topWin.gBrowser;
  const row = document.createElement("div");
  const splitCls = splitMeta.posClass ? ` ${splitMeta.posClass}` : "";
  row.className =
    "row tab-row" +
    splitCls +
    (tabInfo.active ? " selected" : "") +
    (tabInfo.multiselected ? " multiselected" : "") +
    (tabInfo.discarded ? " discarded" : "");
  row.draggable = Boolean(tabInfo.tab);
  row.dataset.tabUid = tabInfo.uid || "";

  if (tabInfo.tab) {
    row.addEventListener("dragstart", (e) => {
      const selected = Array.from(gb.selectedTabs || []);
      draggedTabs = selected.length > 1 && selected.includes(tabInfo.tab) ? selected : [tabInfo.tab];
      e.dataTransfer.setData("text/plain", tabInfo.uid || "tab");
    });
    row.addEventListener("dragend", () => {
      draggedTabs = [];
    });
  }

  row.addEventListener("click", (e) => {
    if (tabInfo.tab && isMultiSelectModifier(e)) {
      e.stopPropagation();
      if (!gb.selectedTabs.includes(gb.selectedTab)) {
        gb.addToMultiSelectedTabs(gb.selectedTab);
      }
      if (tabInfo.tab.multiselected) {
        gb.removeFromMultiSelectedTabs(tabInfo.tab);
      } else {
        gb.addToMultiSelectedTabs(tabInfo.tab);
      }
      lastAnchorTab = tabInfo.tab;
      return;
    }

    if (tabInfo.tab && e.shiftKey && lastAnchorTab && lastAnchorTab.ownerGlobal === topWin) {
      e.stopPropagation();
      gb.clearMultiSelectedTabs();
      gb.addRangeToMultiSelectedTabs(lastAnchorTab, tabInfo.tab);
      return;
    }

    gb?.clearMultiSelectedTabs?.();
    if (tabInfo.tab) lastAnchorTab = tabInfo.tab;
    PraxisTabGroups.activateTab(topWin, tabInfo.tab, currentGroupId, tabInfo.savedIndex ?? null);
  });

  row.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openPopoverAt(e.clientX, e.clientY, buildTabMenuItems(tabInfo, currentGroupId));
  });

  const icon = document.createElement("img");
  icon.className = "tab-favicon";
  icon.src = tabInfo.favIconUrl || FALLBACK_GLOBE_DATA_URI;
  icon.onerror = () => {
    icon.src = FALLBACK_GLOBE_DATA_URI;
  };
  row.appendChild(icon);

  const title = document.createElement("span");
  title.className = "row-title";
  title.textContent = tabInfo.title || tabInfo.url;
  title.title = tabInfo.url;
  row.appendChild(title);

  const right = document.createElement("span");
  right.className = "row-right";

  if (tabInfo.splitViewId) {
    const sv = document.createElement("span");
    sv.className = "sv-badge";
    sv.title = "In Split View";
    sv.innerHTML = SVG_SPLIT;
    right.appendChild(sv);
  }
  if (tabInfo.whitelisted) {
    const s = document.createElement("span");
    s.className = "status-icon shield";
    s.title = "Never-Unload Whitelisted";
    s.innerHTML = SVG_SHIELD;
    right.appendChild(s);
  }
  if (tabInfo.discarded) {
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
    openPopoverForElement(moreBtn, buildTabMenuItems(tabInfo, currentGroupId));
  });
  hover.appendChild(moreBtn);
  right.appendChild(hover);
  row.appendChild(right);
  return row;
}

function appendTabListRows(container, tabs, groupId) {
  for (let i = 0; i < tabs.length; i++) {
    const t = tabs[i];
    let posClass = "";
    if (t.splitViewId) {
      const prevSame = i > 0 && tabs[i - 1].splitViewId === t.splitViewId;
      const nextSame = i < tabs.length - 1 && tabs[i + 1].splitViewId === t.splitViewId;
      if (!prevSame && nextSame) posClass = "split-pair-start";
      else if (prevSame && nextSame) posClass = "split-pair-mid";
      else if (prevSame && !nextSame) posClass = "split-pair-end";
    }
    container.appendChild(makeTabRow(t, groupId, { posClass }));
  }
}

function syncFooterHighlight() {
  document.getElementById("btn-footer-bookmarks").classList.toggle("active-view", currentView === "bookmarks");
  document.getElementById("btn-footer-history").classList.toggle("active-view", currentView === "history");
}

function updateSelectionPill() {
  const selected = topWin.gBrowser?.selectedTabs || [];
  if (currentView === "tabs" && selected.length > 1) {
    selectionPill.textContent = `${selected.length} selected`;
    selectionPill.classList.remove("hidden");
  } else {
    selectionPill.classList.add("hidden");
  }
}

let renderTimer = null;
function scheduleRender(delayMs = 20) {
  if (currentView !== "tabs") return;
  if (renderTimer) clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    renderTimer = null;
    render();
  }, delayMs);
}

async function render() {
  syncFooterHighlight();
  updateSelectionPill();

  if (currentView === "bookmarks") {
    await renderBookmarksView();
    return;
  }
  if (currentView === "history") {
    await renderHistoryView();
    return;
  }

  const state = PraxisTabGroups.buildWindowSnapshot(topWin);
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
      PraxisTabGroups.switchToGroup(topWin, null);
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
    appendTabListRows(uList, state.ungroupedTabs, null);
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
    const isEditing = editingGroupId === g.id;

    const gRow = document.createElement("div");
    gRow.className = "row" + ((isActive && !hasActiveTab) || isEditing ? " selected" : "");
    attachDropTarget(gRow, g.id);

    gRow.addEventListener("click", () => {
      if (editingGroupId === g.id) return;
      if (isActive) {
        PraxisTabGroups.closeGroupInPlace(g.id, false);
      } else {
        PraxisTabGroups.switchToGroup(topWin, g.id);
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
      const finish = (save) => {
        if (committed) return;
        committed = true;
        editingGroupId = null;
        const val = inp.value.trim();
        if (save && val && val !== g.name) {
          PraxisTabGroups.renameGroup(g.id, val);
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
      gTitle.innerHTML = `${escapeHtml(g.name)}${suffix}`;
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
      appendTabListRows(tList, g.tabs, g.id);
      groupsSection.appendChild(tList);
    }
  }
}

document.getElementById("btn-new-group").addEventListener("click", () => {
  const g = PraxisTabGroups.createGroup("Untitled");
  currentView = "tabs";
  editingGroupId = g.id;
  render();
});

document.getElementById("btn-hibernate-idle").addEventListener("click", () => {
  PraxisTabGroups.hibernateAllIdle();
});

document.getElementById("btn-options").addEventListener("click", () => {
  PraxisTabGroups.openOptions(topWin);
});

document.getElementById("btn-footer-bookmarks").addEventListener("click", () => {
  currentView = currentView === "bookmarks" ? "tabs" : "bookmarks";
  render();
});

document.getElementById("btn-footer-history").addEventListener("click", () => {
  currentView = currentView === "history" ? "tabs" : "history";
  render();
});

const unregister = PraxisTabGroups.registerSidebarRefresh(() => scheduleRender(15));
window.addEventListener("unload", () => unregister(), { once: true });

PraxisTabGroups.ensureInitialized().then(() => render());
render();
