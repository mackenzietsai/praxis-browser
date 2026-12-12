// Praxis Tab Groups Engine — Safari-Style Minimalist Sidebar (sidebar.js)

const ungroupedSection = document.getElementById("ungrouped-section");
const groupsSection = document.getElementById("groups-section");
const popover = document.getElementById("popover-menu");

let ungroupedExpanded = true;
let lastState = null;

const SVG_GROUP_ICON = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="8.2" height="8.2" rx="1.8"/><path d="M5.8 10.2v2a1.8 1.8 0 0 0 1.8 1.8h4.6A1.8 1.8 0 0 0 14 12.2V7.6a1.8 1.8 0 0 0-1.8-1.8h-2"/></svg>`;
const SVG_WORKSPACE_ICON = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><line x1="2" y1="6" x2="14" y2="6"/></svg>`;
const SVG_MORE = `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/></svg>`;
const SVG_CHEVRON = `<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 2.5 7.8 6 4.2 9.5"/></svg>`;
const SVG_SHIELD = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.8 3 3.8v3.9c0 3.2 2.1 5.6 5 6.5 2.9-.9 5-3.3 5-6.5V3.8L8 1.8Z"/></svg>`;
const SVG_MOON = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 9.7A5.3 5.3 0 1 1 6.3 3a4.2 4.2 0 0 0 6.7 6.7Z"/></svg>`;
const FALLBACK_GLOBE_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 16 16' fill='none' stroke='%238e8e93' stroke-width='1.2'%3E%3Ccircle cx='8' cy='8' r='6.2'/%3E%3Cellipse cx='8' cy='8' rx='3' ry='6.2'/%3E%3Cline x1='1.8' y1='8' x2='14.2' y2='8'/%3E%3Cline x1='2.8' y1='5' x2='13.2' y2='5'/%3E%3Cline x1='2.8' y1='11' x2='13.2' y2='11'/%3E%3C/svg%3E";

async function send(msg) {
  return browser.runtime.sendMessage(msg);
}

function closePopover() {
  popover.classList.add("hidden");
  popover.innerHTML = "";
}

function openPopover(anchorEl, items) {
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
  const rect = anchorEl.getBoundingClientRect();
  const popW = popover.offsetWidth || 190;
  const popH = popover.offsetHeight || 140;
  let left = Math.min(rect.right - popW, window.innerWidth - popW - 8);
  left = Math.max(8, left);
  let top = rect.bottom + 4;
  if (top + popH > window.innerHeight - 8) {
    top = Math.max(8, rect.top - popH - 4);
  }
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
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

function makeTabRow(tab, currentGroupId) {
  const row = document.createElement("div");
  row.className =
    "row tab-row" +
    (tab.active ? " selected" : "") +
    (tab.discarded ? " discarded" : "");
  row.draggable = true;
  row.dataset.tabId = String(tab.id);

  row.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("text/plain", String(tab.id));
  });

  row.addEventListener("click", () => {
    send({ type: "ACTIVATE_TAB", tabId: tab.id });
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
    m.title = "Hibernated (0 RAM)";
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
    const items = [];
    if (!tab.discarded) {
      items.push({
        label: "Hibernate Tab (0 RAM)",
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
      onClick: () => send({ type: "CLOSE_TAB", tabId: tab.id })
    });
    openPopover(moreBtn, items);
  });
  hover.appendChild(moreBtn);
  right.appendChild(hover);
  row.appendChild(right);
  return row;
}

async function render() {
  const state = await send({ type: "GET_STATE" });
  if (!state) return;
  lastState = state;

  // 1. TOP SECTION: Ungrouped Tabs (Safari-style top workspace header + collapsible children)
  ungroupedSection.innerHTML = "";
  const uHeader = document.createElement("div");
  const isUngroupedActive = state.activeGroupId === null;
  uHeader.className = "row" + (isUngroupedActive ? " selected" : "");
  attachDropTarget(uHeader, null);
  uHeader.addEventListener("click", () => {
    if (isUngroupedActive) {
      ungroupedExpanded = !ungroupedExpanded;
      render();
    } else {
      ungroupedExpanded = true;
      send({ type: "SWITCH_GROUP", groupId: null });
    }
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

  const uChev = document.createElement("span");
  uChev.className = "chevron" + (ungroupedExpanded ? " open" : "");
  uChev.innerHTML = SVG_CHEVRON;
  uHeader.appendChild(uChev);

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

  // 2. BELOW: Named Persistent Tab Groups (Safari-style clean rows + hover ellipsis dropdown)
  groupsSection.innerHTML = "";
  const heading = document.createElement("div");
  heading.className = "section-heading";
  heading.textContent = "Tab Groups";
  groupsSection.appendChild(heading);

  for (const g of state.groups) {
    const isActive = state.activeGroupId === g.id && !g.closed;

    const gRow = document.createElement("div");
    gRow.className = "row" + (isActive ? " selected" : "");
    attachDropTarget(gRow, g.id);

    gRow.addEventListener("click", () => {
      if (isActive) {
        send({ type: "CLOSE_GROUP", groupId: g.id });
      } else {
        send({ type: "SWITCH_GROUP", groupId: g.id });
      }
    });

    const gIcon = document.createElement("span");
    gIcon.className = "row-icon";
    gIcon.innerHTML = SVG_GROUP_ICON;
    gRow.appendChild(gIcon);

    const gTitle = document.createElement("span");
    gTitle.className = "row-title";
    gTitle.textContent = g.name;
    gRow.appendChild(gTitle);

    const right = document.createElement("span");
    right.className = "row-right";

    if (g.closed) {
      const m = document.createElement("span");
      m.className = "status-icon";
      m.title = "Closed & Hibernated (0 RAM)";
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
      openPopover(moreBtn, [
        {
          label: "New Tab in Group",
          onClick: () => send({ type: "CREATE_TAB_IN_GROUP", groupId: g.id })
        },
        {
          label: g.closed ? "Open Tab Group" : "Close & Hibernate (0 RAM)",
          onClick: () =>
            g.closed
              ? send({ type: "SWITCH_GROUP", groupId: g.id })
              : send({ type: "CLOSE_GROUP", groupId: g.id })
        },
        "---",
        {
          label: "Rename",
          onClick: () => {
            const next = prompt("Rename Tab Group:", g.name);
            if (next && next.trim()) {
              send({ type: "RENAME_GROUP", groupId: g.id, name: next.trim() });
            }
          }
        },
        {
          label: "Delete",
          danger: true,
          onClick: () => {
            if (confirm(`Delete Tab Group "${g.name}"?`)) {
              send({ type: "DELETE_GROUP", groupId: g.id, closeTabs: false });
            }
          }
        }
      ]);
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
  const name = prompt("New Tab Group name:");
  if (name && name.trim()) {
    await send({ type: "CREATE_GROUP", name: name.trim() });
  }
});

document.getElementById("btn-hibernate-idle").addEventListener("click", () => {
  send({ type: "HIBERNATE_ALL_IDLE" });
});

document.getElementById("btn-options").addEventListener("click", () => {
  browser.runtime.openOptionsPage();
});

browser.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "STATE_UPDATED") render();
});

render();
