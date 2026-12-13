// Praxis Tab Groups Engine — Background Orchestrator (background.js)
// Enforces true in-place hibernation (browser.tabs.discard + browser.tabs.hide)
// with ZERO remove/recreate, session-persistent tab ownership across restarts,
// live cross-device Firefox Sync merge, and clean active-tab handling.

const STORAGE_LOCAL_KEY = "praxis_groups_local_v1";
const STORAGE_SYNC_KEY = "praxis_groups_sync_v1";
const POLICY_SYNC_KEY = "praxis_policy_v1";
const IDLE_ALARM_NAME = "praxis_idle_hibernate_tick";
const SESSION_GROUP_KEY = "praxisGroupId";

let state = {
  activeGroupId: null, // null = Ungrouped workspace
  groups: [],
  policy: { ...DEFAULT_POLICY }
};

const tabLastActive = new Map();
let syncTimer = null;
let suppressAutoAssign = false;

// ---------------------------------------------------------------------------
// Session Tab Tagging (survives browser restarts with exact tab identity!)
// ---------------------------------------------------------------------------

async function tagTabGroup(tabId, groupId) {
  if (!browser.sessions?.setTabValue) return;
  try {
    if (groupId) {
      await browser.sessions.setTabValue(tabId, SESSION_GROUP_KEY, groupId);
    } else {
      await browser.sessions.removeTabValue(tabId, SESSION_GROUP_KEY);
    }
  } catch {
    // Tab may have closed mid-call
  }
}

async function readTabGroupTag(tabId) {
  if (!browser.sessions?.getTabValue) return null;
  try {
    return (await browser.sessions.getTabValue(tabId, SESSION_GROUP_KEY)) || null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Persistence & Cross-Device Sync (Mozilla Account + iOS Bookmark Mirror)
// ---------------------------------------------------------------------------

async function loadState() {
  const [localData, syncData] = await Promise.all([
    browser.storage.local.get(STORAGE_LOCAL_KEY),
    browser.storage.sync.get([STORAGE_SYNC_KEY, POLICY_SYNC_KEY])
  ]);

  if (syncData[POLICY_SYNC_KEY]) {
    state.policy = { ...DEFAULT_POLICY, ...syncData[POLICY_SYNC_KEY] };
  }

  const localGroups = localData[STORAGE_LOCAL_KEY]?.groups;
  const syncGroups = syncData[STORAGE_SYNC_KEY]?.groups;

  if (Array.isArray(localGroups) && localGroups.length > 0) {
    state.groups = localGroups;
    state.activeGroupId = localData[STORAGE_LOCAL_KEY].activeGroupId ?? null;
  } else if (Array.isArray(syncGroups) && syncGroups.length > 0) {
    state.groups = syncGroups.map((g) => ({
      ...g,
      closed: true,
      tabIds: []
    }));
    state.activeGroupId = null;
  }

  // Rebuild tabIds accurately from Firefox session tags (survives restarts!)
  await rebuildTabIdsFromSession();
  await reconcileLiveTabs();
}

async function rebuildTabIdsFromSession() {
  const allTabs = await browser.tabs.query({});
  const groupById = new Map(state.groups.map((g) => [g.id, g]));
  const sessionAssigned = new Map(); // groupId -> [tabId]

  for (const t of allTabs) {
    const tag = await readTabGroupTag(t.id);
    if (tag && groupById.has(tag)) {
      if (!sessionAssigned.has(tag)) sessionAssigned.set(tag, []);
      sessionAssigned.get(tag).push(t.id);
    }
  }

  // Only replace tabIds with session-recovered IDs when session tags exist
  if (sessionAssigned.size > 0) {
    for (const g of state.groups) {
      g.tabIds = sessionAssigned.get(g.id) || [];
    }
  }
}

async function reconcileLiveTabs() {
  const allTabs = await browser.tabs.query({});
  const liveById = new Map(allTabs.map((t) => [t.id, t]));
  const now = Date.now();

  for (const t of allTabs) {
    if (!tabLastActive.has(t.id)) {
      tabLastActive.set(t.id, t.lastAccessed || now);
    }
  }

  for (const group of state.groups) {
    group.tabIds = (group.tabIds || []).filter((id) => liveById.has(id));
    if (group.tabIds.length > 0) {
      group.savedTabs = group.tabIds
        .map((id) => liveById.get(id))
        .filter((t) => t && !isInternalUrl(t.url))
        .map((t) => ({
          url: t.url,
          title: t.title || t.url,
          favIconUrl: t.favIconUrl || "",
          pinned: Boolean(t.pinned)
        }));
    }
  }
}

async function persistState(triggerSync = true) {
  await reconcileLiveTabs();
  await browser.storage.local.set({
    [STORAGE_LOCAL_KEY]: {
      activeGroupId: state.activeGroupId,
      groups: state.groups
    }
  });

  if (triggerSync) {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncToCloudAndBookmarks().catch((err) =>
        console.error("[PraxisTabGroups] sync error:", err)
      );
    }, 1000);
  }
  broadcastStateUpdate();
}

async function syncToCloudAndBookmarks() {
  const syncPayload = state.groups.map((g) => ({
    id: g.id,
    name: g.name,
    color: g.color,
    savedTabs: g.savedTabs || []
  }));

  await browser.storage.sync.set({
    [STORAGE_SYNC_KEY]: { updatedAt: Date.now(), groups: syncPayload },
    [POLICY_SYNC_KEY]: state.policy
  });

  if (state.policy.mirrorToBookmarks) {
    await mirrorGroupsToBookmarks(syncPayload);
  }
}

// Live cross-device Firefox Sync merge
browser.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "sync") return;
  if (changes[POLICY_SYNC_KEY]?.newValue) {
    state.policy = { ...DEFAULT_POLICY, ...changes[POLICY_SYNC_KEY].newValue };
  }
  const incoming = changes[STORAGE_SYNC_KEY]?.newValue?.groups;
  if (Array.isArray(incoming)) {
    const localById = new Map(state.groups.map((g) => [g.id, g]));
    state.groups = incoming.map((remote) => {
      const local = localById.get(remote.id);
      if (local) {
        return { ...local, name: remote.name, color: remote.color, savedTabs: remote.savedTabs || local.savedTabs };
      }
      return { ...remote, closed: true, tabIds: [] };
    });
    broadcastStateUpdate();
  }
});

async function mirrorGroupsToBookmarks(groups) {
  const rootName = state.policy.bookmarkRootName || "Praxis Tab Groups";
  const found = await browser.bookmarks.search({ title: rootName });
  let rootFolder = found.find((b) => !b.url);

  if (!rootFolder) {
    rootFolder = await browser.bookmarks.create({ title: rootName });
  }

  const existingChildren = await browser.bookmarks.getChildren(rootFolder.id);
  const existingByTitle = new Map(
    existingChildren.filter((c) => !c.url).map((c) => [c.title, c])
  );
  const keepFolderIds = new Set();

  for (const g of groups) {
    let folder = existingByTitle.get(g.name);
    if (!folder) {
      folder = await browser.bookmarks.create({
        parentId: rootFolder.id,
        title: g.name
      });
    }
    keepFolderIds.add(folder.id);

    const oldLinks = await browser.bookmarks.getChildren(folder.id);
    const oldUrls = oldLinks.map((l) => l.url);
    const newUrls = (g.savedTabs || []).map((t) => t.url);

    if (JSON.stringify(oldUrls) !== JSON.stringify(newUrls)) {
      for (const link of oldLinks) {
        await browser.bookmarks.remove(link.id);
      }
      for (const tab of g.savedTabs || []) {
        if (!isInternalUrl(tab.url)) {
          await browser.bookmarks.create({
            parentId: folder.id,
            title: tab.title || tab.url,
            url: tab.url
          });
        }
      }
    }
  }

  for (const child of existingChildren) {
    if (!child.url && !keepFolderIds.has(child.id)) {
      await browser.bookmarks.removeTree(child.id);
    }
  }
}

// ---------------------------------------------------------------------------
// Core In-Place Hibernation & Visibility Operations (NO remove/recreate!)
// ---------------------------------------------------------------------------

function findGroupByTabId(tabId) {
  return state.groups.find((g) => g.tabIds.includes(tabId)) || null;
}

function getAllGroupedTabIds() {
  const set = new Set();
  for (const g of state.groups) {
    for (const id of g.tabIds) set.add(id);
  }
  return set;
}

async function ensureWindowHasVisibleTab(windowId, excludeIds = new Set()) {
  const tabs = await browser.tabs.query({ windowId });
  const visible = tabs.filter((t) => !t.hidden && !excludeIds.has(t.id));
  if (visible.length === 0) {
    suppressAutoAssign = true;
    try {
      const blank = await browser.tabs.create({ windowId, active: true });
      return blank.id;
    } finally {
      suppressAutoAssign = false;
    }
  }
  const activeTab = visible.find((t) => t.active);
  if (!activeTab) {
    await browser.tabs.update(visible[0].id, { active: true });
  }
  return visible[0].id;
}

async function closeGroupInPlace(groupId, forceDiscardWhitelisted = false) {
  const group = state.groups.find((g) => g.id === groupId);
  if (!group) return;

  const groupTabIdSet = new Set(group.tabIds);
  const allTabs = await browser.tabs.query({});
  const groupTabs = allTabs.filter((t) => groupTabIdSet.has(t.id));

  if (groupTabs.length > 0) {
    const winId = groupTabs[0].windowId;
    if (groupTabs.some((t) => t.active)) {
      await ensureWindowHasVisibleTab(winId, groupTabIdSet);
    }

    const toHide = groupTabs.filter((t) => !t.pinned).map((t) => t.id);
    if (toHide.length > 0) {
      await browser.tabs.hide(toHide);
    }

    const now = Date.now();
    const toDiscard = [];
    for (const t of groupTabs) {
      if (forceDiscardWhitelisted) {
        if (!t.discarded && !isInternalUrl(t.url)) toDiscard.push(t.id);
      } else {
        const decision = shouldDiscardTab(
          t,
          state.policy,
          now,
          tabLastActive.get(t.id),
          { forceGroupClose: true, allowActive: false }
        );
        if (decision.discard) toDiscard.push(t.id);
      }
    }
    if (toDiscard.length > 0) {
      await browser.tabs.discard(toDiscard);
    }
  }

  group.closed = true;
  if (state.activeGroupId === groupId) {
    state.activeGroupId = null;
  }
  await persistState(true);
}

async function switchToGroup(groupId) {
  if (state.activeGroupId && state.activeGroupId !== groupId) {
    await closeGroupInPlace(state.activeGroupId, false);
  }

  const groupedIds = getAllGroupedTabIds();
  const allTabs = await browser.tabs.query({});

  if (groupId === null) {
    const ungroupedHidden = allTabs
      .filter((t) => !groupedIds.has(t.id) && t.hidden)
      .map((t) => t.id);
    if (ungroupedHidden.length > 0) {
      await browser.tabs.show(ungroupedHidden);
    }
    state.activeGroupId = null;
    await persistState(false);
    return;
  }

  const group = state.groups.find((g) => g.id === groupId);
  if (!group) return;

  // Materialize synced tabs as discarded (0 RAM) ONLY when synced from another machine
  if (group.tabIds.length === 0 && (group.savedTabs || []).length > 0) {
    suppressAutoAssign = true;
    try {
      for (const saved of group.savedTabs) {
        if (isInternalUrl(saved.url)) continue;
        const created = await browser.tabs.create({
          url: saved.url,
          title: saved.title || saved.url,
          active: false,
          discarded: true
        });
        group.tabIds.push(created.id);
        await tagTabGroup(created.id, group.id);
      }
    } finally {
      suppressAutoAssign = false;
    }
  }

  if (group.tabIds.length > 0) {
    await browser.tabs.show(group.tabIds);
    // Focus first tab in the group only if no tab in this group is currently active
    const refreshed = await browser.tabs.query({});
    const groupTabSet = new Set(group.tabIds);
    const liveGroupTabs = refreshed.filter((t) => groupTabSet.has(t.id));
    if (liveGroupTabs.length > 0 && !liveGroupTabs.some((t) => t.active)) {
      // Hide ungrouped tabs cleanly (Safari workspace isolation)
      const ungroupedVisible = refreshed
        .filter((t) => !groupedIds.has(t.id) && !groupTabSet.has(t.id) && !t.pinned && !t.hidden);
      if (ungroupedVisible.some((t) => t.active)) {
        // Keep a single non-discarded tab or let user click; don't force-load discarded tabs!
        const nonDiscarded = liveGroupTabs.find((t) => !t.discarded);
        if (nonDiscarded) {
          await browser.tabs.update(nonDiscarded.id, { active: true });
        }
      }
      const toHideUngrouped = ungroupedVisible.filter((t) => !t.active).map((t) => t.id);
      if (toHideUngrouped.length > 0) {
        await browser.tabs.hide(toHideUngrouped).catch(() => {});
      }
    }
  }

  group.closed = false;
  state.activeGroupId = groupId;
  await persistState(false);
}

async function hibernateTab(tabId) {
  const tab = await browser.tabs.get(tabId);
  if (!tab || tab.discarded || isInternalUrl(tab.url)) return;
  if (tab.active) {
    await ensureWindowHasVisibleTab(tab.windowId, new Set([tabId]));
  }
  await browser.tabs.discard([tabId]);
  broadcastStateUpdate();
}

async function runIdleHibernateSweep() {
  const allTabs = await browser.tabs.query({});
  const now = Date.now();
  const activeSplitViewIds = new Set(
    allTabs
      .filter((t) => t.active && t.splitViewId && t.splitViewId > 0)
      .map((t) => t.splitViewId)
  );
  const toDiscard = [];

  for (const tab of allTabs) {
    const decision = shouldDiscardTab(
      tab,
      state.policy,
      now,
      tabLastActive.get(tab.id),
      { activeSplitViewIds }
    );
    if (decision.discard) {
      toDiscard.push(tab.id);
    }
  }

  if (toDiscard.length > 0) {
    await browser.tabs.discard(toDiscard);
    broadcastStateUpdate();
  }
}

// ---------------------------------------------------------------------------
// Tab & Lifecycle Listeners
// ---------------------------------------------------------------------------

browser.tabs.onCreated.addListener((tab) => {
  tabLastActive.set(tab.id, Date.now());
  if (suppressAutoAssign) return;
  if (state.activeGroupId) {
    const activeGroup = state.groups.find((g) => g.id === state.activeGroupId && !g.closed);
    if (activeGroup && !activeGroup.tabIds.includes(tab.id)) {
      activeGroup.tabIds.push(tab.id);
      tagTabGroup(tab.id, activeGroup.id);
      persistState(true);
      return;
    }
  }
  broadcastStateUpdate();
});

browser.tabs.onActivated.addListener(({ tabId }) => {
  tabLastActive.set(tabId, Date.now());
  const owner = findGroupByTabId(tabId);
  if (owner && owner.id !== state.activeGroupId) {
    state.activeGroupId = owner.id;
    owner.closed = false;
  }
  runBlacklistSweep().catch(() => {});
  broadcastStateUpdate();
});

async function runBlacklistSweep() {
  if (!state.policy.blacklist || state.policy.blacklist.length === 0) return;
  const allTabs = await browser.tabs.query({});
  const now = Date.now();
  const toDiscard = [];
  for (const tab of allTabs) {
    const d = shouldDiscardTab(tab, state.policy, now, tabLastActive.get(tab.id));
    if (d.discard && d.reason === "blacklisted") {
      toDiscard.push(tab.id);
    }
  }
  if (toDiscard.length > 0) {
    await browser.tabs.discard(toDiscard);
    broadcastStateUpdate();
  }
}

const recentlyRemovedTabIds = new Set();

browser.tabs.onRemoved.addListener((tabId) => {
  recentlyRemovedTabIds.add(tabId);
  setTimeout(() => recentlyRemovedTabIds.delete(tabId), 2000);
  tabLastActive.delete(tabId);
  let changed = false;
  for (const g of state.groups) {
    const idx = g.tabIds.indexOf(tabId);
    if (idx !== -1) {
      g.tabIds.splice(idx, 1);
      changed = true;
    }
  }
  if (changed) persistState(true);
  else broadcastStateUpdate();
  setTimeout(() => broadcastStateUpdate(), 60);
});

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.title || changeInfo.discarded !== undefined || changeInfo.audible !== undefined) {
    const owner = findGroupByTabId(tabId);
    if (owner && (changeInfo.url || changeInfo.title)) {
      persistState(true);
    } else {
      broadcastStateUpdate();
    }
  }
});

browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === IDLE_ALARM_NAME) {
    runIdleHibernateSweep().catch((err) =>
      console.error("[PraxisTabGroups] idle sweep error:", err)
    );
  }
});

browser.commands.onCommand.addListener((command) => {
  if (command === "hibernate-current-group") {
    runIdleHibernateSweep().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// Sidebar & Options Message Bus
// ---------------------------------------------------------------------------

function broadcastStateUpdate() {
  browser.runtime.sendMessage({ type: "STATE_UPDATED" }).catch(() => {});
}

async function buildUiSnapshot(windowId = null) {
  const query = Number.isFinite(windowId) ? { windowId } : { currentWindow: true };
  const rawTabs = await browser.tabs.query(query);
  const allTabs = rawTabs.filter((t) => !recentlyRemovedTabIds.has(t.id));
  const tabMap = new Map(allTabs.map((t) => [t.id, t]));
  const groupedIds = getAllGroupedTabIds();

  const serializeTab = (t) => ({
    id: t.id,
    title: t.title || t.url || "New Tab",
    url: t.url || "",
    favIconUrl: t.favIconUrl || "",
    active: Boolean(t.active),
    discarded: Boolean(t.discarded),
    hidden: Boolean(t.hidden),
    pinned: Boolean(t.pinned),
    audible: Boolean(t.audible),
    whitelisted: matchesAnyPattern(t.url, state.policy.whitelist),
    blacklisted: matchesAnyPattern(t.url, state.policy.blacklist)
  });

  const ungroupedTabs = allTabs
    .filter((t) => !groupedIds.has(t.id))
    .map(serializeTab);

  const groups = state.groups.map((g) => ({
    id: g.id,
    name: g.name,
    color: g.color,
    closed: Boolean(g.closed),
    tabs: g.tabIds.map((id) => tabMap.get(id)).filter(Boolean).map(serializeTab),
    savedCount: (g.savedTabs || []).length
  }));

  return {
    activeGroupId: state.activeGroupId,
    policy: state.policy,
    ungroupedTabs,
    groups
  };
}

browser.runtime.onMessage.addListener(async (msg) => {
  switch (msg?.type) {
    case "GET_STATE":
      return await buildUiSnapshot(msg.windowId ?? null);

    case "CREATE_GROUP": {
      const g = createGroupModel(msg.name, state.groups.length);
      state.groups.push(g);
      await persistState(true);
      return { ok: true, group: g };
    }

    case "NEW_GROUP_FROM_UNGROUPED": {
      const groupedIds = getAllGroupedTabIds();
      const allTabs = await browser.tabs.query({});
      const ungrouped = allTabs.filter((t) => !groupedIds.has(t.id));
      const g = createGroupModel(msg.name || "Untitled", state.groups.length);
      g.tabIds = ungrouped.map((t) => t.id);
      g.closed = false;
      state.groups.push(g);
      state.activeGroupId = g.id;
      for (const id of g.tabIds) await tagTabGroup(id, g.id);
      await persistState(true);
      return { ok: true, group: g };
    }

    case "HIBERNATE_UNGROUPED": {
      const groupedIds = getAllGroupedTabIds();
      const allTabs = await browser.tabs.query({});
      const now = Date.now();
      const toDiscard = [];
      for (const tab of allTabs) {
        if (groupedIds.has(tab.id)) continue;
        const d = shouldDiscardTab(tab, state.policy, now, 0, { forceGroupClose: true });
        if (d.discard) toDiscard.push(tab.id);
      }
      if (toDiscard.length > 0) await browser.tabs.discard(toDiscard);
      broadcastStateUpdate();
      return { ok: true, discarded: toDiscard.length };
    }

    case "RENAME_GROUP": {
      const g = state.groups.find((x) => x.id === msg.groupId);
      if (g && msg.name?.trim()) {
        g.name = msg.name.trim();
        await persistState(true);
      }
      return { ok: true };
    }

    case "DELETE_GROUP": {
      const idx = state.groups.findIndex((x) => x.id === msg.groupId);
      if (idx !== -1) {
        const g = state.groups[idx];
        for (const id of g.tabIds) await tagTabGroup(id, null);
        if (msg.closeTabs && g.tabIds.length > 0) {
          await browser.tabs.remove(g.tabIds);
        } else if (g.tabIds.length > 0) {
          await browser.tabs.show(g.tabIds);
        }
        state.groups.splice(idx, 1);
        if (state.activeGroupId === msg.groupId) state.activeGroupId = null;
        await persistState(true);
      }
      return { ok: true };
    }

    case "SWITCH_GROUP":
      await switchToGroup(msg.groupId ?? null);
      return { ok: true };

    case "CLOSE_GROUP":
      await closeGroupInPlace(msg.groupId, Boolean(msg.force));
      return { ok: true };

    case "MOVE_TAB_TO_GROUP": {
      const { tabId, targetGroupId } = msg;
      for (const g of state.groups) {
        const i = g.tabIds.indexOf(tabId);
        if (i !== -1) g.tabIds.splice(i, 1);
      }
      if (targetGroupId) {
        const target = state.groups.find((x) => x.id === targetGroupId);
        if (target && !target.tabIds.includes(tabId)) {
          target.tabIds.push(tabId);
          await tagTabGroup(tabId, target.id);
          if (target.closed) {
            const tab = await browser.tabs.get(tabId);
            // Must move focus off active tab before hiding/discarding it!
            if (tab.active) {
              await ensureWindowHasVisibleTab(tab.windowId, new Set([tabId]));
            }
            if (!tab.pinned) await browser.tabs.hide([tabId]);
            const decision = shouldDiscardTab(tab, state.policy, Date.now(), 0, {
              forceGroupClose: true,
              allowActive: true
            });
            if (decision.discard) await browser.tabs.discard([tabId]);
          }
        }
      } else {
        await tagTabGroup(tabId, null);
        await browser.tabs.show([tabId]);
      }
      await persistState(true);
      return { ok: true };
    }

    case "CREATE_TAB_IN_GROUP": {
      const target = state.groups.find((x) => x.id === msg.groupId);
      if (target) {
        if (target.closed) await switchToGroup(target.id);
        suppressAutoAssign = true;
        try {
          const created = await browser.tabs.create({ active: true });
          target.tabIds.push(created.id);
          await tagTabGroup(created.id, target.id);
        } finally {
          suppressAutoAssign = false;
        }
        await persistState(true);
      }
      return { ok: true };
    }

    case "ACTIVATE_TAB": {
      const tab = await browser.tabs.get(msg.tabId);
      if (tab.hidden) await browser.tabs.show([tab.id]);
      await browser.tabs.update(tab.id, { active: true });
      await browser.windows.update(tab.windowId, { focused: true });
      return { ok: true };
    }

    case "HIBERNATE_TAB":
      await hibernateTab(msg.tabId);
      return { ok: true };

    case "CLOSE_TAB": {
      const tabId = Number(msg.tabId);
      try {
        await browser.tabs.remove(tabId);
      } catch (err) {
        console.warn("[PraxisTabGroups] tabs.remove fallback:", err);
      }
      // Always prune stale tabId from groups and force UI state refresh
      tabLastActive.delete(tabId);
      let changed = false;
      for (const g of state.groups) {
        const idx = g.tabIds.indexOf(tabId);
        if (idx !== -1) {
          g.tabIds.splice(idx, 1);
          changed = true;
        }
      }
      if (changed) await persistState(true);
      else broadcastStateUpdate();
      return { ok: true };
    }

    case "HIBERNATE_ALL_IDLE":
      await runIdleHibernateSweep();
      return { ok: true };

    case "UPDATE_POLICY":
      state.policy = { ...DEFAULT_POLICY, ...msg.policy };
      await persistState(true);
      return { ok: true };

    case "TOGGLE_WHITELIST_DOMAIN": {
      const host = extractHost(msg.url);
      if (host) {
        const exists = state.policy.whitelist.includes(host);
        if (exists) {
          state.policy.whitelist = state.policy.whitelist.filter((p) => p !== host);
        } else {
          state.policy.whitelist = [...state.policy.whitelist, host];
        }
        await persistState(true);
      }
      return { ok: true };
    }
  }
});

// ---------------------------------------------------------------------------
// Context Menus & Startup
// ---------------------------------------------------------------------------

function setupContextMenus() {
  browser.menus.removeAll().then(() => {
    browser.menus.create({
      id: "praxis-hibernate-tab",
      title: "Unload Tab (0 RAM)",
      contexts: ["tab"]
    });
    browser.menus.create({
      id: "praxis-toggle-whitelist",
      title: "Toggle Never-Unload Whitelist for Domain",
      contexts: ["tab"]
    });
  });
}

browser.menus.onClicked.addListener((info, tab) => {
  if (!tab) return;
  if (info.menuItemId === "praxis-hibernate-tab") {
    hibernateTab(tab.id).catch(() => {});
  } else if (info.menuItemId === "praxis-toggle-whitelist") {
    const host = extractHost(tab.url);
    if (host) {
      const exists = state.policy.whitelist.includes(host);
      state.policy.whitelist = exists
        ? state.policy.whitelist.filter((p) => p !== host)
        : [...state.policy.whitelist, host];
      persistState(true).catch(() => {});
    }
  }
});

(async function init() {
  setupContextMenus();
  await loadState();
  browser.alarms.create(IDLE_ALARM_NAME, { periodInMinutes: 1 });
})();
