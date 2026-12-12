// Praxis Tab Groups Engine — Background Orchestrator (background.js)
// Enforces true in-place hibernation (browser.tabs.discard + browser.tabs.hide)
// with ZERO remove/recreate on group close/reopen.

const STORAGE_LOCAL_KEY = "praxis_groups_local_v1";
const STORAGE_SYNC_KEY = "praxis_groups_sync_v1";
const POLICY_SYNC_KEY = "praxis_policy_v1";
const IDLE_ALARM_NAME = "praxis_idle_hibernate_tick";

let state = {
  activeGroupId: null, // null = Ungrouped workspace
  groups: [],
  policy: { ...DEFAULT_POLICY }
};

// tabId -> last active timestamp (ms)
const tabLastActive = new Map();
let syncTimer = null;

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
    // Fresh machine bootstrap from Mozilla Account Sync
    state.groups = syncGroups.map((g) => ({
      ...g,
      closed: true,
      tabIds: []
    }));
    state.activeGroupId = null;
  }

  await reconcileLiveTabs();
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

  // Prune stale tabIds that no longer exist in this browser session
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

    // Only rewrite bookmark children when URL list changed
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

  // Remove stale group folders that were deleted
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
    const blank = await browser.tabs.create({ windowId, active: true });
    return blank.id;
  }
  const activeTab = visible.find((t) => t.active);
  if (!activeTab) {
    await browser.tabs.update(visible[0].id, { active: true });
  }
  return visible[0].id;
}

/**
 * Close/Sleep a Tab Group IN-PLACE:
 * 1. Switch focus away from tabs in this group (so they can be hidden & discarded).
 * 2. Hide all tabs in the group (browser.tabs.hide) — ZERO removal.
 * 3. Discard non-whitelisted tabs (browser.tabs.discard) — 0 RAM, history intact.
 */
async function closeGroupInPlace(groupId, forceDiscardWhitelisted = false) {
  const group = state.groups.find((g) => g.id === groupId);
  if (!group) return;

  const groupTabIdSet = new Set(group.tabIds);
  const allTabs = await browser.tabs.query({});
  const groupTabs = allTabs.filter((t) => groupTabIdSet.has(t.id));

  if (groupTabs.length > 0) {
    const winId = groupTabs[0].windowId;
    // Move active focus off this group before hiding/discarding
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

/**
 * Reopen / Switch to a Tab Group IN-PLACE:
 * - Hides & hibernates previously active group (if any).
 * - Shows this group's existing tabs via browser.tabs.show() — ZERO recreation,
 *   tabs stay discarded (0 RAM) until the user explicitly clicks one!
 * - Only materializes discarded stubs if synced from another device with 0 local tabs.
 */
async function switchToGroup(groupId) {
  if (state.activeGroupId && state.activeGroupId !== groupId) {
    await closeGroupInPlace(state.activeGroupId, false);
  }

  if (groupId === null) {
    // Show all ungrouped tabs
    const groupedIds = getAllGroupedTabIds();
    const allTabs = await browser.tabs.query({});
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
    for (const saved of group.savedTabs) {
      if (isInternalUrl(saved.url)) continue;
      const created = await browser.tabs.create({
        url: saved.url,
        title: saved.title || saved.url,
        active: false,
        discarded: true
      });
      group.tabIds.push(created.id);
    }
  }

  if (group.tabIds.length > 0) {
    await browser.tabs.show(group.tabIds);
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
  const toDiscard = [];

  for (const tab of allTabs) {
    const decision = shouldDiscardTab(
      tab,
      state.policy,
      now,
      tabLastActive.get(tab.id)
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

browser.tabs.onActivated.addListener(({ tabId }) => {
  tabLastActive.set(tabId, Date.now());
  // If user clicked a tab belonging to a group, keep activeGroupId synced
  const owner = findGroupByTabId(tabId);
  if (owner && owner.id !== state.activeGroupId) {
    state.activeGroupId = owner.id;
    owner.closed = false;
  }
  // Instant-unload check for blacklisted tabs we just left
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

browser.tabs.onRemoved.addListener((tabId) => {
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

async function buildUiSnapshot() {
  const allTabs = await browser.tabs.query({});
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
      return await buildUiSnapshot();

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
      const g = createGroupModel(msg.name || `Group (${ungrouped.length})`, state.groups.length);
      g.tabIds = ungrouped.map((t) => t.id);
      g.closed = false;
      state.groups.push(g);
      state.activeGroupId = g.id;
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
        // Unhide any hidden tabs before removing group wrapper (or close if requested)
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
          if (target.closed) {
            await browser.tabs.hide([tabId]);
            const tab = await browser.tabs.get(tabId);
            const decision = shouldDiscardTab(tab, state.policy, Date.now(), 0, {
              forceGroupClose: true
            });
            if (decision.discard) await browser.tabs.discard([tabId]);
          }
        }
      } else {
        await browser.tabs.show([tabId]);
      }
      await persistState(true);
      return { ok: true };
    }

    case "CREATE_TAB_IN_GROUP": {
      const target = state.groups.find((x) => x.id === msg.groupId);
      if (target) {
        if (target.closed) await switchToGroup(target.id);
        const created = await browser.tabs.create({ active: true });
        target.tabIds.push(created.id);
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

    case "CLOSE_TAB":
      await browser.tabs.remove(msg.tabId);
      return { ok: true };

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
      title: "Hibernate Tab (0 RAM)",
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
