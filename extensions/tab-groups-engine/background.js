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
  activeGroupByWindow: {}, // { [windowId]: groupId | null }
  groups: [],
  policy: { ...DEFAULT_POLICY }
};

function getActiveGroupId(windowId) {
  if (!Number.isFinite(windowId)) return null;
  return state.activeGroupByWindow[String(windowId)] ?? null;
}

function setActiveGroupId(windowId, groupId) {
  if (!Number.isFinite(windowId)) return;
  if (groupId) {
    state.activeGroupByWindow[String(windowId)] = groupId;
  } else {
    delete state.activeGroupByWindow[String(windowId)];
  }
}

function findWindowWithActiveGroup(groupId) {
  for (const [wid, gid] of Object.entries(state.activeGroupByWindow)) {
    if (gid === groupId) return Number(wid);
  }
  return null;
}

async function resolveTargetWindowId(windowId) {
  if (Number.isFinite(windowId)) return windowId;
  const win = await browser.windows.getLastFocused().catch(() => null);
  return win?.id ?? null;
}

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
    state.activeGroupByWindow = { ...(localData[STORAGE_LOCAL_KEY].activeGroupByWindow || {}) };
  } else if (Array.isArray(syncGroups) && syncGroups.length > 0) {
    state.groups = syncGroups.map((g) => ({
      ...g,
      closed: true,
      tabIds: []
    }));
    state.activeGroupByWindow = {};
  }

  // Rebuild tabIds accurately from Firefox session tags (survives restarts!)
  await rebuildTabIdsFromSession();
  await reconcileLiveTabs();

  // Enforce Safari's Single-Window-Per-Group Invariant on startup:
  // A Named Tab Group can NEVER have live tabs split across 2+ windows,
  // and at most ONE window can have any given Tab Group active.
  const liveTabs = await browser.tabs.query({});
  const liveById = new Map(liveTabs.map((t) => [t.id, t]));
  const validWinIds = new Set(liveTabs.map((t) => String(t.windowId)));
  for (const wid of Object.keys(state.activeGroupByWindow)) {
    if (!validWinIds.has(wid)) delete state.activeGroupByWindow[wid];
  }

  let repairedSplit = false;
  for (const g of state.groups) {
    const byWin = new Map();
    for (const id of g.tabIds) {
      const t = liveById.get(id);
      if (!t) continue;
      if (!byWin.has(t.windowId)) byWin.set(t.windowId, []);
      byWin.get(t.windowId).push(id);
    }
    if (byWin.size > 1) {
      // Legacy/corrupt split state detected: keep group in ONE primary window,
      // and return other windows' tabs to ungrouped Tabs so windows stay independent.
      const primaryWin = findWindowWithActiveGroup(g.id) ?? [...byWin.keys()][0];
      const keepIds = byWin.get(primaryWin) || [];
      for (const [wid, ids] of byWin.entries()) {
        if (wid === primaryWin) continue;
        for (const id of ids) {
          await tagTabGroup(id, null);
        }
      }
      g.tabIds = keepIds;
      repairedSplit = true;
    }
  }

  // Reconcile per-window active group: strictly at most ONE window per groupId
  state.activeGroupByWindow = {};
  const claimedGroups = new Set();
  for (const t of liveTabs) {
    if (!t.active) continue;
    const owner = findGroupByTabId(t.id);
    if (owner && !claimedGroups.has(owner.id)) {
      claimedGroups.add(owner.id);
      setActiveGroupId(t.windowId, owner.id);
    } else {
      setActiveGroupId(t.windowId, null);
    }
  }
  if (repairedSplit) {
    await persistState(false);
  }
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

async function persistState(triggerSync = true, skipReconcile = false) {
  if (!skipReconcile) {
    await reconcileLiveTabs();
  }
  await browser.storage.local.set({
    [STORAGE_LOCAL_KEY]: {
      activeGroupByWindow: state.activeGroupByWindow,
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

async function showUngroupedTabsInWindow(windowId) {
  const groupedIds = getAllGroupedTabIds();
  const winTabs = await browser.tabs.query({ windowId });
  const hiddenUngrouped = winTabs
    .filter((t) => !groupedIds.has(t.id) && t.hidden)
    .map((t) => t.id);
  if (hiddenUngrouped.length > 0) {
    await browser.tabs.show(hiddenUngrouped).catch(() => {});
  }
}

async function closeGroupInPlace(groupId, forceDiscardWhitelisted = false) {
  const group = state.groups.find((g) => g.id === groupId);
  if (!group) return;

  const groupTabIdSet = new Set(group.tabIds);
  const allTabs = await browser.tabs.query({});
  const groupTabs = allTabs.filter((t) => groupTabIdSet.has(t.id));

  if (groupTabs.length > 0) {
    const affectedWins = [...new Set(groupTabs.map((t) => t.windowId))];
    for (const winId of affectedWins) {
      await showUngroupedTabsInWindow(winId);
      if (groupTabs.some((t) => t.windowId === winId && t.active)) {
        await ensureWindowHasVisibleTab(winId, groupTabIdSet);
      }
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
  for (const [wid, gid] of Object.entries(state.activeGroupByWindow)) {
    if (gid === groupId) delete state.activeGroupByWindow[wid];
  }
  await persistState(true);
}

async function switchToGroup(groupId, targetWindowId = null) {
  const winId = await resolveTargetWindowId(targetWindowId);
  if (!Number.isFinite(winId)) return;

  const prevGroupId = getActiveGroupId(winId);
  if (prevGroupId && prevGroupId !== groupId) {
    await closeGroupInPlace(prevGroupId, false);
  }

  const groupedIds = getAllGroupedTabIds();

  if (groupId === null) {
    await showUngroupedTabsInWindow(winId);
    const winTabs = await browser.tabs.query({ windowId: winId });
    const ungrouped = winTabs.filter((t) => !groupedIds.has(t.id));
    if (ungrouped.length > 0 && !ungrouped.some((t) => t.active)) {
      await browser.tabs.update(ungrouped[0].id, { active: true });
    } else if (ungrouped.length === 0) {
      await ensureWindowHasVisibleTab(winId, groupedIds);
    }
    setActiveGroupId(winId, null);
    await persistState(false);
    return;
  }

  const group = state.groups.find((g) => g.id === groupId);
  if (!group) return;

  const groupTabIdSet = new Set(group.tabIds);

  // Safari Single-Active-Window Safety Feature:
  // If this Tab Group is currently open/active in another window behind,
  // deactivate that window (restore its own ungrouped workspace) and move the group's tabs here.
  const allLiveTabs = await browser.tabs.query({});
  const groupTabsInOtherWins = allLiveTabs.filter(
    (t) => groupTabIdSet.has(t.id) && t.windowId !== winId
  );
  const otherWinIds = new Set(groupTabsInOtherWins.map((t) => t.windowId));
  const prevOwnerWin = findWindowWithActiveGroup(groupId);
  if (Number.isFinite(prevOwnerWin) && prevOwnerWin !== winId) {
    otherWinIds.add(prevOwnerWin);
  }

  for (const otherWinId of otherWinIds) {
    setActiveGroupId(otherWinId, null);
    await showUngroupedTabsInWindow(otherWinId);
    // Guarantee otherWinId stays open with a visible non-group tab before moving group tabs out
    await ensureWindowHasVisibleTab(otherWinId, groupTabIdSet);
  }

  if (groupTabsInOtherWins.length > 0) {
    const idsToMove = groupTabsInOtherWins.map((t) => t.id);
    suppressAutoAssign = true;
    try {
      await browser.tabs.move(idsToMove, { windowId: winId, index: -1 });
    } finally {
      suppressAutoAssign = false;
    }
  }

  // Materialize saved tabs as discarded (0 RAM) when group was closed or synced from another device
  if (group.tabIds.length === 0 && (group.savedTabs || []).length > 0) {
    suppressAutoAssign = true;
    try {
      for (const saved of group.savedTabs) {
        if (isInternalUrl(saved.url)) continue;
        const created = await browser.tabs.create({
          windowId: winId,
          url: saved.url,
          title: saved.title || saved.url,
          active: false,
          discarded: true
        });
        group.tabIds.push(created.id);
        groupTabIdSet.add(created.id);
        await tagTabGroup(created.id, group.id);
      }
    } finally {
      suppressAutoAssign = false;
    }
  }

  // If the group is empty, create a clean tab inside this window for the group
  if (group.tabIds.length === 0) {
    suppressAutoAssign = true;
    try {
      const created = await browser.tabs.create({ windowId: winId, active: true });
      group.tabIds.push(created.id);
      groupTabIdSet.add(created.id);
      await tagTabGroup(created.id, group.id);
    } finally {
      suppressAutoAssign = false;
    }
  }

  if (group.tabIds.length > 0) {
    await browser.tabs.show(group.tabIds);
    const refreshed = await browser.tabs.query({ windowId: winId });
    const liveGroupTabs = refreshed.filter((t) => groupTabIdSet.has(t.id));
    if (liveGroupTabs.length > 0 && !liveGroupTabs.some((t) => t.active)) {
      const targetTab = liveGroupTabs.find((t) => !t.discarded) || liveGroupTabs[0];
      await browser.tabs.update(targetTab.id, { active: true });
    }
    // Hide ONLY this window's non-pinned ungrouped tabs (Safari workspace isolation)
    const afterActivate = await browser.tabs.query({ windowId: winId });
    const toHideUngrouped = afterActivate
      .filter((t) => !groupedIds.has(t.id) && !groupTabIdSet.has(t.id) && !t.pinned && !t.hidden && !t.active)
      .map((t) => t.id);
    if (toHideUngrouped.length > 0) {
      await browser.tabs.hide(toHideUngrouped).catch(() => {});
    }
  }

  group.closed = false;
  setActiveGroupId(winId, groupId);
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
  // ONLY auto-assign to a group if THIS specific window is currently viewing an open Tab Group.
  // Never hijack ungrouped tabs created in another window or a fresh window!
  const winGroupId = getActiveGroupId(tab.windowId);
  if (winGroupId) {
    const activeGroup = state.groups.find((g) => g.id === winGroupId && !g.closed);
    if (activeGroup && !activeGroup.tabIds.includes(tab.id)) {
      activeGroup.tabIds.push(tab.id);
      tagTabGroup(tab.id, activeGroup.id);
      persistState(true);
      return;
    }
  }
  broadcastStateUpdate();
});

browser.tabs.onActivated.addListener(({ tabId, windowId }) => {
  tabLastActive.set(tabId, Date.now());
  const owner = findGroupByTabId(tabId);
  if (owner) {
    const prevOwnerWin = findWindowWithActiveGroup(owner.id);
    if (Number.isFinite(prevOwnerWin) && prevOwnerWin !== windowId) {
      setActiveGroupId(prevOwnerWin, null);
    }
    setActiveGroupId(windowId, owner.id);
    owner.closed = false;
  } else {
    setActiveGroupId(windowId, null);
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

browser.tabs.onRemoved.addListener((tabId, removeInfo) => {
  recentlyRemovedTabIds.add(tabId);
  setTimeout(() => recentlyRemovedTabIds.delete(tabId), 2000);
  tabLastActive.delete(tabId);
  const isWinClosing = Boolean(removeInfo?.isWindowClosing);
  let changed = false;
  for (const g of state.groups) {
    const idx = g.tabIds.indexOf(tabId);
    if (idx !== -1) {
      g.tabIds.splice(idx, 1);
      if (isWinClosing) {
        // Window closed: preserve g.savedTabs intact and mark group closed when all live tabs detach
        if (g.tabIds.length === 0) g.closed = true;
      } else {
        // User explicitly closed this tab: if it was the last tab in the group, clear savedTabs too
        if (g.tabIds.length === 0) g.savedTabs = [];
      }
      changed = true;
    }
  }
  if (changed) persistState(!isWinClosing, isWinClosing);
  else broadcastStateUpdate();
  setTimeout(() => broadcastStateUpdate(), 60);
});

browser.windows.onCreated.addListener((win) => {
  // Every newly opened window starts cleanly in Ungrouped (Tabs) workspace
  if (Number.isFinite(win?.id)) {
    setActiveGroupId(win.id, null);
    broadcastStateUpdate();
  }
});

browser.tabs.onAttached.addListener(async (tabId, attachInfo) => {
  // If switchToGroup is atomically moving a group's tabs between windows, keep group ownership intact.
  if (suppressAutoAssign) return;
  // User manually dragged/torn off a tab into another window:
  // Never split a Tab Group across two windows — update ownership to match the destination window!
  let changed = false;
  for (const g of state.groups) {
    const idx = g.tabIds.indexOf(tabId);
    if (idx !== -1) {
      g.tabIds.splice(idx, 1);
      if (g.tabIds.length === 0) g.savedTabs = [];
      changed = true;
    }
  }
  const destGroupId = getActiveGroupId(attachInfo?.newWindowId);
  if (destGroupId) {
    const destGroup = state.groups.find((g) => g.id === destGroupId && !g.closed);
    if (destGroup && !destGroup.tabIds.includes(tabId)) {
      destGroup.tabIds.push(tabId);
      await tagTabGroup(tabId, destGroup.id);
      changed = true;
    }
  } else {
    await tagTabGroup(tabId, null);
    changed = true;
  }
  if (changed) await persistState(true);
});

browser.windows.onRemoved.addListener((windowId) => {
  delete state.activeGroupByWindow[String(windowId)];
  persistState(false, true).catch(() => {});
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
  const resolvedWinId = await resolveTargetWindowId(windowId);
  const rawProfileTabs = await browser.tabs.query({});
  const profileTabs = rawProfileTabs.filter((t) => !recentlyRemovedTabIds.has(t.id));
  const profileTabMap = new Map(profileTabs.map((t) => [t.id, t]));
  const windowTabs = Number.isFinite(resolvedWinId)
    ? profileTabs.filter((t) => t.windowId === resolvedWinId)
    : profileTabs;
  const groupedIds = getAllGroupedTabIds();

  const serializeTab = (t) => ({
    id: t.id,
    windowId: t.windowId,
    title: t.title || t.url || "New Tab",
    url: t.url || "",
    favIconUrl: t.favIconUrl || "",
    // Only highlight blue in THIS window's sidebar if the tab is active in THIS window
    active: Boolean(t.active && (!Number.isFinite(resolvedWinId) || t.windowId === resolvedWinId)),
    discarded: Boolean(t.discarded),
    hidden: Boolean(t.hidden),
    pinned: Boolean(t.pinned),
    audible: Boolean(t.audible),
    whitelisted: matchesAnyPattern(t.url, state.policy.whitelist),
    blacklisted: matchesAnyPattern(t.url, state.policy.blacklist)
  });

  // Ungrouped tabs are scoped strictly to THIS window (each window has its own Tabs workspace)
  const ungroupedTabs = windowTabs
    .filter((t) => !groupedIds.has(t.id))
    .map(serializeTab);

  // Tab Groups are profile-wide: EVERY window sees the exact same list of all Tab Groups & their tabs
  const thisWinActiveGroupId = getActiveGroupId(resolvedWinId);
  const groups = state.groups.map((g) => {
    const liveTabs = g.tabIds.map((id) => profileTabMap.get(id)).filter(Boolean);
    const tabs =
      liveTabs.length > 0
        ? liveTabs.map(serializeTab)
        : (g.savedTabs || []).map((st, idx) => ({
            id: null,
            savedIndex: idx,
            windowId: null,
            title: st.title || st.url || "New Tab",
            url: st.url || "",
            favIconUrl: st.favIconUrl || "",
            active: false,
            discarded: true,
            hidden: true,
            pinned: Boolean(st.pinned),
            audible: false,
            whitelisted: matchesAnyPattern(st.url, state.policy.whitelist),
            blacklisted: matchesAnyPattern(st.url, state.policy.blacklist)
          }));
    const activeWindowId = findWindowWithActiveGroup(g.id);
    return {
      id: g.id,
      name: g.name,
      color: g.color,
      closed: Boolean(g.closed) && activeWindowId === null,
      activeWindowId,
      activeInThisWindow: Number.isFinite(resolvedWinId) && activeWindowId === resolvedWinId,
      activeInOtherWindow:
        activeWindowId !== null && Number.isFinite(resolvedWinId) && activeWindowId !== resolvedWinId,
      tabs,
      savedCount: (g.savedTabs || []).length
    };
  });

  return {
    windowId: resolvedWinId,
    activeGroupId: thisWinActiveGroupId,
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
      const winId = await resolveTargetWindowId(msg.windowId ?? null);
      const groupedIds = getAllGroupedTabIds();
      const winTabs = await browser.tabs.query(Number.isFinite(winId) ? { windowId: winId } : { currentWindow: true });
      const ungrouped = winTabs.filter((t) => !groupedIds.has(t.id));
      const g = createGroupModel(msg.name || "Untitled", state.groups.length);
      g.tabIds = ungrouped.map((t) => t.id);
      g.closed = false;
      state.groups.push(g);
      setActiveGroupId(winId, g.id);
      for (const id of g.tabIds) await tagTabGroup(id, g.id);
      await persistState(true);
      return { ok: true, group: g };
    }

    case "HIBERNATE_UNGROUPED": {
      const winId = await resolveTargetWindowId(msg.windowId ?? null);
      const groupedIds = getAllGroupedTabIds();
      const winTabs = await browser.tabs.query(Number.isFinite(winId) ? { windowId: winId } : { currentWindow: true });
      const now = Date.now();
      const toDiscard = [];
      for (const tab of winTabs) {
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
        for (const [wid, gid] of Object.entries(state.activeGroupByWindow)) {
          if (gid === msg.groupId) delete state.activeGroupByWindow[wid];
        }
        await persistState(true);
      }
      return { ok: true };
    }

    case "SWITCH_GROUP":
      await switchToGroup(msg.groupId ?? null, msg.windowId ?? null);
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
      const winId = await resolveTargetWindowId(msg.windowId ?? null);
      const target = state.groups.find((x) => x.id === msg.groupId);
      if (target) {
        if (getActiveGroupId(winId) !== target.id || target.closed) {
          await switchToGroup(target.id, winId);
        }
        suppressAutoAssign = true;
        try {
          const created = await browser.tabs.create({ windowId: winId, active: true });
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
      const winId = await resolveTargetWindowId(msg.windowId ?? null);
      // Support clicking a saved/unloaded tab in a closed group
      if (msg.tabId == null && msg.groupId) {
        await switchToGroup(msg.groupId, winId);
        const g = state.groups.find((x) => x.id === msg.groupId);
        const targetId = g?.tabIds?.[msg.savedIndex ?? 0] ?? g?.tabIds?.[0];
        if (targetId != null) {
          await browser.tabs.update(targetId, { active: true });
        }
        return { ok: true };
      }
      const tab = await browser.tabs.get(msg.tabId);
      const owner = findGroupByTabId(tab.id);
      if (owner && Number.isFinite(winId) && (owner.closed || getActiveGroupId(winId) !== owner.id)) {
        await switchToGroup(owner.id, winId);
      } else if (tab.hidden) {
        await browser.tabs.show([tab.id]);
      }
      const refreshedTab = await browser.tabs.get(msg.tabId);
      await browser.tabs.update(refreshedTab.id, { active: true });
      await browser.windows.update(refreshedTab.windowId, { focused: true });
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
