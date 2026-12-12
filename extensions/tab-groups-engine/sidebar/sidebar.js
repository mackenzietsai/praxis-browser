// Praxis Tab Groups Engine — Sidebar Controller (sidebar.js)

const groupsSection = document.getElementById("groups-section");
const ungroupedSection = document.getElementById("ungrouped-section");

async function send(msg) {
  return browser.runtime.sendMessage(msg);
}

function makeTabRow(tab, currentGroupId) {
  const row = document.createElement("div");
  row.className = "tab-item" + (tab.active ? " active" : "") + (tab.discarded ? " discarded" : "");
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
  icon.src = tab.favIconUrl || "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><circle cx='8' cy='8' r='5' fill='%23888'/></svg>";
  row.appendChild(icon);

  const title = document.createElement("span");
  title.className = "tab-title";
  title.textContent = tab.title || tab.url;
  title.title = tab.url;
  row.appendChild(title);

  const badges = document.createElement("span");
  badges.className = "tab-badges";
  if (tab.whitelisted) badges.textContent += "🛡";
  if (tab.discarded) badges.textContent += "💤";
  if (tab.audible) badges.textContent += "🔊";
  row.appendChild(badges);

  const actions = document.createElement("span");
  actions.className = "tab-actions";

  if (!tab.discarded) {
    const btnSleep = document.createElement("button");
    btnSleep.textContent = "⏾";
    btnSleep.title = "Hibernate Tab (0 RAM)";
    btnSleep.addEventListener("click", (e) => {
      e.stopPropagation();
      send({ type: "HIBERNATE_TAB", tabId: tab.id });
    });
    actions.appendChild(btnSleep);
  }

  const btnShield = document.createElement("button");
  btnShield.textContent = "🛡";
  btnShield.title = tab.whitelisted ? "Remove domain from Whitelist" : "Never-Unload Whitelist this domain";
  btnShield.addEventListener("click", (e) => {
    e.stopPropagation();
    send({ type: "TOGGLE_WHITELIST_DOMAIN", url: tab.url });
  });
  actions.appendChild(btnShield);

  const btnClose = document.createElement("button");
  btnClose.textContent = "×";
  btnClose.title = currentGroupId ? "Remove from Tab Group" : "Close Tab";
  btnClose.addEventListener("click", (e) => {
    e.stopPropagation();
    send({ type: "CLOSE_TAB", tabId: tab.id });
  });
  actions.appendChild(btnClose);

  row.appendChild(actions);
  return row;
}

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

async function render() {
  const state = await send({ type: "GET_STATE" });
  if (!state) return;

  // Render Persistent Tab Groups
  groupsSection.innerHTML = "";
  const gLabel = document.createElement("div");
  gLabel.className = "section-label";
  gLabel.textContent = `Tab Groups (${state.groups.length})`;
  groupsSection.appendChild(gLabel);

  for (const g of state.groups) {
    const card = document.createElement("div");
    const isActive = state.activeGroupId === g.id && !g.closed;
    card.className = "group-card" + (isActive ? " active-group" : "");
    attachDropTarget(card, g.id);

    const header = document.createElement("div");
    header.className = "group-header";
    header.addEventListener("click", () => {
      if (isActive) {
        send({ type: "CLOSE_GROUP", groupId: g.id });
      } else {
        send({ type: "SWITCH_GROUP", groupId: g.id });
      }
    });

    const dot = document.createElement("span");
    dot.className = "group-dot";
    dot.style.background = g.color;
    header.appendChild(dot);

    const name = document.createElement("span");
    name.className = "group-name";
    name.textContent = g.name;
    header.appendChild(name);

    const count = g.tabs.length || g.savedCount || 0;
    const pill = document.createElement("span");
    pill.className = "pill" + (g.closed ? " sleeping" : "");
    pill.textContent = g.closed ? `${count} · 0 RAM` : `${count}`;
    header.appendChild(pill);

    const actions = document.createElement("span");
    actions.className = "group-actions";

    const btnAdd = document.createElement("button");
    btnAdd.textContent = "+";
    btnAdd.title = "New Tab in Group";
    btnAdd.addEventListener("click", (e) => {
      e.stopPropagation();
      send({ type: "CREATE_TAB_IN_GROUP", groupId: g.id });
    });
    actions.appendChild(btnAdd);

    if (!g.closed) {
      const btnSleep = document.createElement("button");
      btnSleep.textContent = "⏾";
      btnSleep.title = "Close & Hibernate Group (0 RAM, keep history)";
      btnSleep.addEventListener("click", (e) => {
        e.stopPropagation();
        send({ type: "CLOSE_GROUP", groupId: g.id });
      });
      actions.appendChild(btnSleep);
    }

    const btnDel = document.createElement("button");
    btnDel.textContent = "🗑";
    btnDel.title = "Delete Tab Group";
    btnDel.addEventListener("click", (e) => {
      e.stopPropagation();
      if (confirm(`Delete Tab Group "${g.name}"?`)) {
        send({ type: "DELETE_GROUP", groupId: g.id, closeTabs: false });
      }
    });
    actions.appendChild(btnDel);

    header.appendChild(actions);
    card.appendChild(header);

    if (isActive && g.tabs.length > 0) {
      const list = document.createElement("div");
      list.className = "tab-list";
      for (const tab of g.tabs) {
        list.appendChild(makeTabRow(tab, g.id));
      }
      card.appendChild(list);
    }

    groupsSection.appendChild(card);
  }

  // Render Ungrouped Ephemeral Tabs
  ungroupedSection.innerHTML = "";
  const uWrap = document.createElement("div");
  attachDropTarget(uWrap, null);

  const uLabel = document.createElement("div");
  uLabel.className = "section-label";
  uLabel.textContent = `Ungrouped Tabs (${state.ungroupedTabs.length})`;
  uLabel.style.cursor = "pointer";
  uLabel.addEventListener("click", () => send({ type: "SWITCH_GROUP", groupId: null }));
  uWrap.appendChild(uLabel);

  const uList = document.createElement("div");
  uList.className = "tab-list";
  for (const tab of state.ungroupedTabs) {
    uList.appendChild(makeTabRow(tab, null));
  }
  uWrap.appendChild(uList);
  ungroupedSection.appendChild(uWrap);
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
