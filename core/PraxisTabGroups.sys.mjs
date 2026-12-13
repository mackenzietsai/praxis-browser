// Praxis Browser Core — Native Chrome Tab Groups, Workspace Isolation,
// In-Place Hibernation, Multi-Select & Split View Engine (core/PraxisTabGroups.sys.mjs)
// Direct Firefox Chrome Core module (NO WebExtension retrofit).

import {
  DEFAULT_POLICY,
  GROUP_COLORS,
  isInternalUrl,
  extractHost,
  matchesAnyPattern,
  shouldDiscardTab,
  createGroupModel,
  makeTabUid
} from "resource://praxis/praxis-rules.mjs";

const { PlacesUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PlacesUtils.sys.mjs"
);
const { AddonManager } = ChromeUtils.importESModule(
  "resource://gre/modules/AddonManager.sys.mjs"
);
const { AppConstants } = ChromeUtils.importESModule(
  "resource://gre/modules/AppConstants.sys.mjs"
);
const { Sqlite } = ChromeUtils.importESModule(
  "resource://gre/modules/Sqlite.sys.mjs"
);
const { setTimeout, clearTimeout, setInterval } = ChromeUtils.importESModule(
  "resource://gre/modules/Timer.sys.mjs"
);

let SessionStore;
try {
  ({ SessionStore } = ChromeUtils.importESModule(
    "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs"
  ));
} catch {
  ({ SessionStore } = ChromeUtils.importESModule(
    "resource:///modules/SessionStore.sys.mjs"
  ));
}

const SESSION_GROUP_KEY = "praxisGroupId";
const SESSION_UID_KEY = "praxisTabUid";
const SESSION_WIN_ACTIVE_KEY = "praxisActiveGroupId";
const LEGACY_EXT_ID = "tab-groups-engine@praxis-browser.local";
const LEGACY_SESSION_GROUP_KEY = `extension:${LEGACY_EXT_ID}:praxisGroupId`;
const LEGACY_STORAGE_FILE = "praxis-tab-groups.json";
const SYNC_PREF = "praxis.tabgroups.syncState";
const POLICY_PREF = "praxis.tabgroups.policy";
const SIDEBAR_COMMAND_ID = "viewPraxisSidebar";
const SIDEBAR_URL = "chrome://praxis/content/sidebar.html";
const OPTIONS_URL = "chrome://praxis/content/options.html";

class PraxisTabGroupsService {
  #initialized = false;
  #initPromise = null;
  #groups = [];
  #policy = { ...DEFAULT_POLICY };
  #activeGroupByWindow = new WeakMap();
  #tabLastActive = new WeakMap();
  #managedWindows = new Set();
  #sidebars = new Set();
  #suppressAutoAssign = false;
  #suppressBookmarkMirror = false;
  #isQuittingApp = false;
  #saveTimer = null;
  #bookmarkMirrorTimer = null;
  #idleIntervalId = null;
  #reconciling = false;

  get policy() {
    return { ...this.#policy };
  }

  get groups() {
    return this.#groups;
  }

  get sidebarCommandId() {
    return SIDEBAR_COMMAND_ID;
  }

  // -------------------------------------------------------------------------
  // Tab Metadata Helpers (Synchronous on Firefox Chrome <tab> + SessionStore)
  // -------------------------------------------------------------------------

  getTabGroupId(tab) {
    if (!tab) return null;
    if (tab._praxisGroupId !== undefined) {
      return tab._praxisGroupId || null;
    }
    const attr = tab.getAttribute?.("praxis-group-id");
    if (attr) {
      tab._praxisGroupId = attr;
      return attr;
    }
    try {
      let val = SessionStore.getCustomTabValue(tab, SESSION_GROUP_KEY);
      if (!val) {
        const rawLegacy = SessionStore.getCustomTabValue(tab, LEGACY_SESSION_GROUP_KEY);
        if (rawLegacy) {
          val = rawLegacy.replace(/^"|"$/g, "");
          if (val) {
            SessionStore.setCustomTabValue(tab, SESSION_GROUP_KEY, val);
            SessionStore.deleteCustomTabValue(tab, LEGACY_SESSION_GROUP_KEY);
          }
        }
      }
      tab._praxisGroupId = val || "";
      if (val) tab.setAttribute("praxis-group-id", val);
      return val || null;
    } catch {
      return null;
    }
  }

  setTabGroupId(tab, groupId) {
    if (!tab) return;
    const val = groupId ? String(groupId) : "";
    tab._praxisGroupId = val;
    if (val) {
      tab.setAttribute("praxis-group-id", val);
      try {
        SessionStore.setCustomTabValue(tab, SESSION_GROUP_KEY, val);
        if (!SessionStore.getCustomTabValue(tab, SESSION_UID_KEY)) {
          SessionStore.setCustomTabValue(tab, SESSION_UID_KEY, makeTabUid());
        }
      } catch {}
    } else {
      tab.removeAttribute("praxis-group-id");
      try {
        SessionStore.deleteCustomTabValue(tab, SESSION_GROUP_KEY);
        SessionStore.deleteCustomTabValue(tab, LEGACY_SESSION_GROUP_KEY);
      } catch {}
    }
  }

  getTabUid(tab) {
    if (!tab) return null;
    try {
      let uid = SessionStore.getCustomTabValue(tab, SESSION_UID_KEY);
      if (!uid) {
        uid = makeTabUid();
        SessionStore.setCustomTabValue(tab, SESSION_UID_KEY, uid);
      }
      return uid;
    } catch {
      return makeTabUid();
    }
  }

  getActiveGroupId(win) {
    if (!win) return null;
    if (this.#activeGroupByWindow.has(win)) {
      return this.#activeGroupByWindow.get(win) || null;
    }
    try {
      const saved = SessionStore.getCustomWindowValue(win, SESSION_WIN_ACTIVE_KEY);
      if (saved && this.#groups.some((g) => g.id === saved)) {
        this.#activeGroupByWindow.set(win, saved);
        return saved;
      }
    } catch {}
    return null;
  }

  setActiveGroupId(win, groupId) {
    if (!win) return;
    const val = groupId ? String(groupId) : null;
    this.#activeGroupByWindow.set(win, val);
    try {
      SessionStore.setCustomWindowValue(win, SESSION_WIN_ACTIVE_KEY, val || "");
    } catch {}
  }

  isTabDiscarded(tab) {
    if (!tab) return false;
    return Boolean(
      tab.hasAttribute("pending") ||
      tab.hasAttribute("discarded") ||
      !tab.linkedPanel
    );
  }

  getTabUrl(tab) {
    if (!tab) return "";
    try {
      if (tab.linkedPanel && tab.linkedBrowser?.currentURI?.spec) {
        return tab.linkedBrowser.currentURI.spec;
      }
      const lazyUrl = SessionStore.getLazyTabValue(tab, "url");
      if (lazyUrl) return lazyUrl;
      return tab.linkedBrowser?.currentURI?.spec || "";
    } catch {
      return "";
    }
  }

  getTabTitle(tab) {
    if (!tab) return "New Tab";
    try {
      return (
        tab.label ||
        tab.getAttribute("label") ||
        SessionStore.getLazyTabValue(tab, "title") ||
        this.getTabUrl(tab) ||
        "New Tab"
      );
    } catch {
      return "New Tab";
    }
  }

  getTabFavicon(tab) {
    if (!tab) return "";
    const img = tab.getAttribute("image");
    if (img) return img;
    const url = this.getTabUrl(tab);
    if (url && (url.startsWith("http://") || url.startsWith("https://"))) {
      return `page-icon:${url}`;
    }
    return "";
  }

  getAllOpenWindows() {
    const wins = [];
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win.closed) continue;
      const root = win.document?.documentElement;
      if (root?.getAttribute("chromehidden") || root?.getAttribute("popup-window") === "true") {
        continue;
      }
      wins.push(win);
    }
    return wins;
  }

  getGroupLiveTabs(groupId) {
    const result = [];
    for (const win of this.getAllOpenWindows()) {
      const gb = win.gBrowser;
      if (!gb?.tabs) continue;
      for (const tab of gb.tabs) {
        if (this.getTabGroupId(tab) === groupId) {
          result.push({ win, tab });
        }
      }
    }
    return result;
  }

  findWindowWithActiveGroup(groupId, excludeWin = null) {
    for (const win of this.getAllOpenWindows()) {
      if (win === excludeWin) continue;
      if (this.getActiveGroupId(win) === groupId) {
        return win;
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Disk & Sync Persistence
  // -------------------------------------------------------------------------

  #stateFilePath() {
    const file = Services.dirsvc.get("ProfD", Ci.nsIFile);
    file.append(LEGACY_STORAGE_FILE);
    return file.path;
  }

  async ensureInitialized() {
    if (this.#initialized) return;
    if (this.#initPromise) return this.#initPromise;
    this.#initPromise = this.#doInitialize();
    return this.#initPromise;
  }

  async #doInitialize() {
    this.#initialized = true;
    this.#loadPolicyFromPref();
    await this.#loadGroupsFromDisk();
    this.#setupAppObservers();
    this.#startIdleSweepTimer();

    // Wait for Firefox SessionStore to restore all windows & tabs BEFORE touching membership!
    try {
      await SessionStore.promiseAllWindowsRestored;
    } catch {}

    await this.#migrateLegacyExtensionAndTabs();
    this.#reconcileAllWindowsAfterRestore();
    this.scheduleSave(false);
    this.notifySidebars();
  }

  #loadPolicyFromPref() {
    try {
      const raw = Services.prefs.getStringPref(POLICY_PREF, "");
      if (raw) {
        this.#policy = { ...DEFAULT_POLICY, ...JSON.parse(raw) };
      }
    } catch {}
  }

  #savePolicyToPref() {
    try {
      Services.prefs.setStringPref(POLICY_PREF, JSON.stringify(this.#policy));
    } catch {}
  }

  async #loadGroupsFromDisk() {
    const path = this.#stateFilePath();
    try {
      if (await IOUtils.exists(path)) {
        const data = await IOUtils.readJSON(path);
        if (Array.isArray(data?.groups)) {
          this.#groups = data.groups.map((g, i) => ({
            id: g.id || createGroupModel(g.name, i).id,
            name: (g.name || "Untitled").trim() || "Untitled",
            color: g.color || GROUP_COLORS[i % GROUP_COLORS.length],
            closed: Boolean(g.closed),
            savedTabs: Array.isArray(g.savedTabs) ? g.savedTabs : []
          }));
        }
        if (data?.policy) {
          this.#policy = { ...DEFAULT_POLICY, ...data.policy };
        }
        return;
      }
    } catch (e) {
      Cu.reportError(e);
    }

    // Fallback: Firefox Sync pref
    try {
      const syncRaw = Services.prefs.getStringPref(SYNC_PREF, "");
      if (syncRaw) {
        const parsed = JSON.parse(syncRaw);
        if (Array.isArray(parsed?.groups)) {
          this.#groups = parsed.groups.map((g, i) => ({
            id: g.id,
            name: g.name || "Untitled",
            color: g.color || GROUP_COLORS[i % GROUP_COLORS.length],
            closed: true,
            savedTabs: Array.isArray(g.savedTabs) ? g.savedTabs : []
          }));
        }
      }
    } catch {}
  }

  async #migrateLegacyExtensionAndTabs() {
    // 1. Ensure any group IDs already tagged in SessionStore tabs exist in #groups
    const knownIds = new Set(this.#groups.map((g) => g.id));
    const discoveredFromSession = new Map();

    for (const win of this.getAllOpenWindows()) {
      for (const tab of win.gBrowser?.tabs || []) {
        const gid = this.getTabGroupId(tab);
        if (gid && !knownIds.has(gid)) {
          if (!discoveredFromSession.has(gid)) discoveredFromSession.set(gid, []);
          discoveredFromSession.get(gid).push(tab);
        }
      }
    }

    // 2. Also migrate legacy WebExtension storage-sync-v2.sqlite & bookmarks if no groups loaded yet
    if (this.#groups.length === 0) {
      await this.#importFromLegacySyncDb();
    }
    if (this.#groups.length === 0) {
      await this.#importFromBookmarksFolderIfNeeded();
    }

    if (discoveredFromSession.size > 0) {
      for (const [gid, tabs] of discoveredFromSession.entries()) {
        const model = createGroupModel("Recovered Group", this.#groups.length);
        model.id = gid;
        model.closed = false;
        model.savedTabs = this.#serializeTabsForSave(tabs);
        this.#groups.push(model);
        knownIds.add(gid);
      }
    }

    // 3. Uninstall legacy WebExtension retrofit so it NEVER races again
    try {
      const legacyAddon = await AddonManager.getAddonByID(LEGACY_EXT_ID);
      if (legacyAddon) {
        await legacyAddon.uninstall();
      }
    } catch {}
  }

  async #importFromLegacySyncDb() {
    try {
      const dbFile = Services.dirsvc.get("ProfD", Ci.nsIFile);
      dbFile.append("storage-sync-v2.sqlite");
      if (!dbFile.exists()) return;
      const conn = await Sqlite.openConnection({ path: dbFile.path, readOnly: true });
      try {
        const rows = await conn.execute(
          "SELECT data FROM storage_sync_data WHERE ext_id = :extId",
          { extId: LEGACY_EXT_ID }
        );
        if (rows?.length) {
          const parsed = JSON.parse(rows[0].getResultByName("data") || "{}");
          const legacyPolicy = parsed?.praxis_policy_v1;
          if (legacyPolicy) {
            this.#policy = { ...DEFAULT_POLICY, ...legacyPolicy };
          }
          const legacyGroups = parsed?.praxis_groups_sync_v1?.groups;
          if (Array.isArray(legacyGroups) && legacyGroups.length > 0) {
            this.#groups = legacyGroups.map((g, i) => ({
              id: g.id || createGroupModel(g.name, i).id,
              name: (g.name || "Untitled").trim() || "Untitled",
              color: g.color || GROUP_COLORS[i % GROUP_COLORS.length],
              closed: true,
              savedTabs: Array.isArray(g.savedTabs)
                ? g.savedTabs.map((st) => ({
                    uid: makeTabUid(),
                    url: st.url,
                    title: st.title || st.url,
                    favIconUrl: st.favIconUrl || (st.url ? `page-icon:${st.url}` : ""),
                    pinned: Boolean(st.pinned)
                  }))
                : []
            }));
          }
        }
      } finally {
        await conn.close();
      }
    } catch (e) {
      Cu.reportError(e);
    }
  }

  async #importFromBookmarksFolderIfNeeded() {
    try {
      const rootName = this.#policy.bookmarkRootName || "Praxis Tab Groups";
      const found = await PlacesUtils.bookmarks.search({ title: rootName });
      const rootFolder = found.find((b) => b.type === PlacesUtils.bookmarks.TYPE_FOLDER);
      if (!rootFolder) return;
      const tree = await PlacesUtils.promiseBookmarksTree(rootFolder.guid);
      for (const child of tree?.children || []) {
        if (child.typeCode !== PlacesUtils.bookmarks.TYPE_FOLDER) continue;
        const model = createGroupModel(child.title, this.#groups.length);
        model.closed = true;
        model.savedTabs = (child.children || [])
          .filter((c) => c.uri && !isInternalUrl(c.uri))
          .map((c) => ({
            uid: makeTabUid(),
            url: c.uri,
            title: c.title || c.uri,
            favIconUrl: `page-icon:${c.uri}`,
            pinned: false
          }));
        this.#groups.push(model);
      }
    } catch (e) {
      Cu.reportError(e);
    }
  }

  #serializeTabsForSave(tabs) {
    const out = [];
    for (const t of tabs) {
      const url = this.getTabUrl(t);
      if (!url || isInternalUrl(url)) continue;
      out.push({
        uid: this.getTabUid(t),
        url,
        title: this.getTabTitle(t),
        favIconUrl: this.getTabFavicon(t),
        pinned: Boolean(t.pinned)
      });
    }
    return out;
  }

  scheduleSave(syncRemote = true) {
    if (this.#saveTimer) {
      clearTimeout(this.#saveTimer);
    }
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = null;
      this.flushNow(syncRemote).catch((err) => Cu.reportError(err));
    }, 180);
  }

  async flushNow(syncRemote = true) {
    this.#refreshSavedTabsFromLive();
    const payload = {
      version: 2,
      updatedAt: Date.now(),
      policy: this.#policy,
      groups: this.#groups
    };
    const path = this.#stateFilePath();
    try {
      await IOUtils.writeJSON(path, payload, { tmpPath: `${path}.tmp` });
    } catch (e) {
      Cu.reportError(e);
    }
    this.#savePolicyToPref();

    if (syncRemote) {
      try {
        const compact = {
          updatedAt: payload.updatedAt,
          groups: this.#groups.map((g) => ({
            id: g.id,
            name: g.name,
            color: g.color,
            savedTabs: (g.savedTabs || []).map((st) => ({
              uid: st.uid,
              url: st.url,
              title: st.title,
              pinned: Boolean(st.pinned)
            }))
          }))
        };
        Services.prefs.setStringPref(SYNC_PREF, JSON.stringify(compact));
      } catch {}

      if (this.#policy.mirrorToBookmarks) {
        this.#scheduleBookmarkMirror();
      }
    }
  }

  #refreshSavedTabsFromLive() {
    for (const g of this.#groups) {
      const live = this.getGroupLiveTabs(g.id);
      if (live.length > 0) {
        const serialized = this.#serializeTabsForSave(live.map((x) => x.tab));
        if (serialized.length > 0 || !g.closed) {
          g.savedTabs = serialized;
        }
        g.closed = false;
      } else {
        g.closed = true;
      }
    }
  }

  #scheduleBookmarkMirror() {
    if (this.#suppressBookmarkMirror) return;
    if (this.#bookmarkMirrorTimer) clearTimeout(this.#bookmarkMirrorTimer);
    this.#bookmarkMirrorTimer = setTimeout(() => {
      this.#bookmarkMirrorTimer = null;
      this.#mirrorGroupsToBookmarks().catch((err) => Cu.reportError(err));
    }, 800);
  }

  async #mirrorGroupsToBookmarks() {
    const rootName = this.#policy.bookmarkRootName || "Praxis Tab Groups";
    const found = await PlacesUtils.bookmarks.search({ title: rootName });
    let root = found.find((b) => b.type === PlacesUtils.bookmarks.TYPE_FOLDER);
    if (!root) {
      root = await PlacesUtils.bookmarks.insert({
        parentGuid: PlacesUtils.bookmarks.menuGuid,
        type: PlacesUtils.bookmarks.TYPE_FOLDER,
        title: rootName
      });
    }
    const tree = await PlacesUtils.promiseBookmarksTree(root.guid);
    const existingByTitle = new Map();
    for (const ch of tree?.children || []) {
      if (ch.typeCode === PlacesUtils.bookmarks.TYPE_FOLDER) {
        existingByTitle.set(ch.title, ch);
      }
    }
    const keepGuids = new Set();

    for (const g of this.#groups) {
      let folder = existingByTitle.get(g.name);
      if (!folder) {
        const inserted = await PlacesUtils.bookmarks.insert({
          parentGuid: root.guid,
          type: PlacesUtils.bookmarks.TYPE_FOLDER,
          title: g.name
        });
        folder = { guid: inserted.guid, children: [] };
      }
      keepGuids.add(folder.guid);

      const oldUrls = (folder.children || []).map((c) => c.uri);
      const newTabs = (g.savedTabs || []).filter((t) => !isInternalUrl(t.url));
      const newUrls = newTabs.map((t) => t.url);
      if (JSON.stringify(oldUrls) !== JSON.stringify(newUrls)) {
        for (const oldChild of folder.children || []) {
          await PlacesUtils.bookmarks.remove(oldChild.guid).catch(() => {});
        }
        for (const t of newTabs) {
          await PlacesUtils.bookmarks.insert({
            parentGuid: folder.guid,
            type: PlacesUtils.bookmarks.TYPE_BOOKMARK,
            url: t.url,
            title: t.title || t.url
          }).catch(() => {});
        }
      }
    }

    for (const ch of tree?.children || []) {
      if (ch.typeCode === PlacesUtils.bookmarks.TYPE_FOLDER && !keepGuids.has(ch.guid)) {
        await PlacesUtils.bookmarks.remove(ch.guid).catch(() => {});
      }
    }
  }

  // -------------------------------------------------------------------------
  // Startup Reconciliation & Strict Workspace Isolation
  // -------------------------------------------------------------------------

  #reconcileAllWindowsAfterRestore() {
    this.#reconciling = true;
    try {
      const groupSet = new Set(this.#groups.map((g) => g.id));
      const windows = this.getAllOpenWindows();

      // Clean orphan hidden blank/newtab tabs left behind by legacy addon,
      // and ensure every group lives in at most ONE window.
      const groupPrimaryWin = new Map();

      for (const win of windows) {
        const gb = win.gBrowser;
        if (!gb?.tabs) continue;
        const selectedGid = this.getTabGroupId(gb.selectedTab);
        const visibleSelectedGid = selectedGid && groupSet.has(selectedGid) ? selectedGid : null;
        if (visibleSelectedGid && !groupPrimaryWin.has(visibleSelectedGid)) {
          groupPrimaryWin.set(visibleSelectedGid, win);
        }
      }

      for (const win of windows) {
        const gb = win.gBrowser;
        if (!gb?.tabs) continue;
        for (const tab of [...gb.tabs]) {
          let gid = this.getTabGroupId(tab);
          if (gid && !groupSet.has(gid)) {
            this.setTabGroupId(tab, null);
            gid = null;
          }
          if (!gid && tab.hidden) {
            const u = this.getTabUrl(tab);
            if (!u || isInternalUrl(u)) {
              if (gb.tabs.length > 1) {
                gb.removeTab(tab, { animate: false, skipPermitUnload: true });
                continue;
              }
            }
          }
          if (gid) {
            if (!groupPrimaryWin.has(gid)) {
              groupPrimaryWin.set(gid, win);
            } else if (groupPrimaryWin.get(gid) !== win) {
              // Move split-window group tab cleanly into the group's primary window
              const targetWin = groupPrimaryWin.get(gid);
              this.#suppressAutoAssign = true;
              try {
                if (gb.tabs.length === 1) {
                  gb.addTrustedTab("about:newtab", { inBackground: true });
                }
                const adopted = targetWin.gBrowser.adoptTab(tab, {
                  tabIndex: targetWin.gBrowser.tabs.length,
                  selectTab: false
                });
                this.setTabGroupId(adopted, gid);
              } catch (e) {
                Cu.reportError(e);
              } finally {
                this.#suppressAutoAssign = false;
              }
            }
          }
        }
      }

      // Enforce workspace isolation on EVERY window independently
      const claimedActiveGroups = new Set();
      for (const win of windows) {
        const gb = win.gBrowser;
        if (!gb?.tabs) continue;
        const selGid = this.getTabGroupId(gb.selectedTab);
        let targetGid = selGid && groupSet.has(selGid) ? selGid : null;
        if (targetGid && claimedActiveGroups.has(targetGid)) {
          targetGid = null;
        }
        if (targetGid) claimedActiveGroups.add(targetGid);
        this.setActiveGroupId(win, targetGid);
        this.#applyWindowWorkspaceVisibility(win, targetGid);
      }

      this.#refreshSavedTabsFromLive();
    } finally {
      this.#reconciling = false;
    }
  }

  #ensureWindowHasVisibleTab(win, excludeSet = new Set()) {
    const gb = win.gBrowser;
    const visible = Array.from(gb.tabs).filter((t) => !t.hidden && !excludeSet.has(t));
    if (visible.length > 0) {
      if (!visible.some((t) => t.selected)) {
        gb.selectedTab = visible.find((t) => !this.isTabDiscarded(t)) || visible[0];
      }
      return gb.selectedTab;
    }
    this.#suppressAutoAssign = true;
    try {
      const blank = gb.addTrustedTab("about:newtab", { inBackground: false });
      this.setTabGroupId(blank, null);
      gb.selectedTab = blank;
      return blank;
    } finally {
      this.#suppressAutoAssign = false;
    }
  }

  #applyWindowWorkspaceVisibility(win, activeGroupId) {
    const gb = win?.gBrowser;
    if (!gb?.tabs) return;
    this.#reconciling = true;
    try {
      const allTabs = Array.from(gb.tabs);
      const showSet = new Set();
      const hideList = [];

      for (const t of allTabs) {
        const gid = this.getTabGroupId(t);
        const matches = activeGroupId ? gid === activeGroupId : !gid;
        if (matches || t.pinned) {
          showSet.add(t);
        } else {
          hideList.push(t);
        }
      }

      for (const t of showSet) {
        if (t.hidden) gb.showTab(t);
      }

      // Guarantee selected tab belongs to the visible workspace BEFORE hiding others
      if (!showSet.has(gb.selectedTab)) {
        const candidates = Array.from(showSet).filter((t) => !t.pinned);
        const pool = candidates.length > 0 ? candidates : Array.from(showSet);
        if (pool.length > 0) {
          gb.selectedTab = pool.find((t) => !this.isTabDiscarded(t)) || pool[0];
        } else {
          this.#suppressAutoAssign = true;
          try {
            const tab = gb.addTrustedTab("about:newtab", { inBackground: false });
            this.setTabGroupId(tab, activeGroupId);
            gb.selectedTab = tab;
          } finally {
            this.#suppressAutoAssign = false;
          }
        }
      }

      for (const t of hideList) {
        if (t !== gb.selectedTab && !t.pinned && !t.hidden) {
          gb.hideTab(t, "praxis-workspace");
        }
      }
    } finally {
      this.#reconciling = false;
    }
  }

  // -------------------------------------------------------------------------
  // Public Core Operations (Called directly by Sidebar & Tab Context Menu)
  // -------------------------------------------------------------------------

  async switchToGroup(win, groupId) {
    if (!win?.gBrowser) return;
    const gb = win.gBrowser;
    const prevGroupId = this.getActiveGroupId(win);

    if (prevGroupId && prevGroupId !== groupId) {
      await this.closeGroupInPlace(prevGroupId, false, win);
    }

    if (!groupId) {
      this.setActiveGroupId(win, null);
      this.#applyWindowWorkspaceVisibility(win, null);
      this.scheduleSave(false);
      this.notifySidebars();
      return;
    }

    const group = this.#groups.find((g) => g.id === groupId);
    if (!group) return;

    // Enforce Safari Single-Active-Window Invariant:
    // If active or living in another window, return that window to Ungrouped and adopt tabs here.
    const ownerWins = new Set();
    const otherActiveWin = this.findWindowWithActiveGroup(groupId, win);
    if (otherActiveWin) ownerWins.add(otherActiveWin);

    const tabsInOtherWins = [];
    for (const { win: w, tab } of this.getGroupLiveTabs(groupId)) {
      if (w !== win) {
        ownerWins.add(w);
        tabsInOtherWins.push(tab);
      }
    }

    for (const ow of ownerWins) {
      this.setActiveGroupId(ow, null);
      this.#applyWindowWorkspaceVisibility(ow, null);
    }

    if (tabsInOtherWins.length > 0) {
      this.#suppressAutoAssign = true;
      try {
        for (const otherTab of tabsInOtherWins) {
          const adopted = gb.adoptTab(otherTab, {
            tabIndex: gb.tabs.length,
            selectTab: false
          });
          this.setTabGroupId(adopted, groupId);
        }
      } finally {
        this.#suppressAutoAssign = false;
      }
    }

    // Materialize saved tabs cleanly if group had 0 live tabs (closed/synced)
    let liveTabs = this.getGroupLiveTabs(groupId).filter((x) => x.win === win).map((x) => x.tab);
    if (liveTabs.length === 0 && (group.savedTabs || []).length > 0) {
      this.#suppressAutoAssign = true;
      try {
        for (const st of group.savedTabs) {
          if (!st?.url || isInternalUrl(st.url)) continue;
          const created = gb.addTrustedTab(st.url, {
            inBackground: true,
            skipAnimation: true,
            createLazyBrowser: true,
            lazyTabTitle: st.title || st.url
          });
          this.setTabGroupId(created, groupId);
          if (st.uid) {
            try { SessionStore.setCustomTabValue(created, SESSION_UID_KEY, st.uid); } catch {}
          }
          if (st.favIconUrl && !st.favIconUrl.startsWith("page-icon:")) {
            created.setAttribute("image", st.favIconUrl);
          }
          liveTabs.push(created);
        }
      } finally {
        this.#suppressAutoAssign = false;
      }
    }

    // Empty group gets one clean tab
    if (liveTabs.length === 0) {
      this.#suppressAutoAssign = true;
      try {
        const created = gb.addTrustedTab("about:newtab", { inBackground: false });
        this.setTabGroupId(created, groupId);
        liveTabs.push(created);
      } finally {
        this.#suppressAutoAssign = false;
      }
    }

    group.closed = false;
    this.setActiveGroupId(win, groupId);
    this.#applyWindowWorkspaceVisibility(win, groupId);
    this.scheduleSave(false);
    this.notifySidebars();
  }

  async closeGroupInPlace(groupId, forceDiscardWhitelisted = false, onlyFromWin = null) {
    const group = this.#groups.find((g) => g.id === groupId);
    if (!group) return;

    const liveEntries = this.getGroupLiveTabs(groupId);
    const affectedWins = new Set();
    for (const { win } of liveEntries) affectedWins.add(win);
    if (onlyFromWin) affectedWins.add(onlyFromWin);

    this.#refreshSavedTabsFromLive();
    this.#reconciling = true;
    try {
      for (const win of affectedWins) {
        if (this.getActiveGroupId(win) === groupId) {
          this.setActiveGroupId(win, null);
        }
        this.#applyWindowWorkspaceVisibility(win, this.getActiveGroupId(win));
      }

      const now = Date.now();
      for (const { tab } of liveEntries) {
        if (tab.pinned) continue;
        const win = tab.ownerGlobal;
        const gb = win?.gBrowser;
        if (!gb) continue;
        if (!tab.hidden && tab !== gb.selectedTab) {
          gb.hideTab(tab, "praxis-close-group");
        }
        if (forceDiscardWhitelisted) {
          if (!this.isTabDiscarded(tab) && !isInternalUrl(this.getTabUrl(tab))) {
            gb.discardBrowser(tab, { forceDiscard: true });
          }
        } else {
          const info = this.#buildDiscardInfo(tab);
          const d = shouldDiscardTab(info, this.#policy, now, this.#tabLastActive.get(tab), {
            forceGroupClose: true,
            allowActive: false
          });
          if (d.discard) {
            gb.discardBrowser(tab, { forceDiscard: true });
          }
        }
      }
    } finally {
      this.#reconciling = false;
    }

    group.closed = true;
    this.scheduleSave(true);
    this.notifySidebars();
  }

  createGroup(name = "Untitled") {
    const g = createGroupModel(name, this.#groups.length);
    this.#groups.push(g);
    this.scheduleSave(true);
    this.notifySidebars();
    return g;
  }

  async createGroupFromTabs(win, tabs, name = "Untitled") {
    const cleanTabs = (tabs || []).filter((t) => t && !t.pinned);
    const g = createGroupModel(name, this.#groups.length);
    g.closed = false;
    this.#groups.push(g);

    for (const tab of cleanTabs) {
      this.setTabGroupId(tab, g.id);
    }
    this.setActiveGroupId(win, g.id);
    this.#applyWindowWorkspaceVisibility(win, g.id);
    g.savedTabs = this.#serializeTabsForSave(cleanTabs);
    this.scheduleSave(true);
    this.notifySidebars();
    return g;
  }

  renameGroup(groupId, name) {
    const g = this.#groups.find((x) => x.id === groupId);
    const trimmed = String(name || "").trim();
    if (g && trimmed) {
      g.name = trimmed;
      this.scheduleSave(true);
      this.notifySidebars();
    }
  }

  deleteGroup(groupId, closeTabs = false) {
    const idx = this.#groups.findIndex((x) => x.id === groupId);
    if (idx === -1) return;
    const live = this.getGroupLiveTabs(groupId);
    for (const { win, tab } of live) {
      this.setTabGroupId(tab, null);
      if (closeTabs) {
        if (win.gBrowser.tabs.length === 1) {
          win.gBrowser.addTrustedTab("about:newtab", { inBackground: false });
        }
        win.gBrowser.removeTab(tab, { animate: false });
      }
    }
    this.#groups.splice(idx, 1);
    for (const win of this.getAllOpenWindows()) {
      if (this.getActiveGroupId(win) === groupId) {
        this.setActiveGroupId(win, null);
        this.#applyWindowWorkspaceVisibility(win, null);
      }
    }
    this.scheduleSave(true);
    this.notifySidebars();
  }

  async moveTabsToGroup(win, tabs, targetGroupId) {
    const list = (tabs || []).filter(Boolean);
    if (!list.length) return;
    const targetGroup = targetGroupId ? this.#groups.find((g) => g.id === targetGroupId) : null;
    if (targetGroupId && !targetGroup) return;

    this.#reconciling = true;
    try {
      for (const tab of list) {
        if (tab.pinned) continue;
        this.setTabGroupId(tab, targetGroupId || null);
        const ownerWin = tab.ownerGlobal;
        const gb = ownerWin?.gBrowser;
        if (!gb) continue;
        if (targetGroup && targetGroup.closed) {
          if (tab.selected) {
            this.#ensureWindowHasVisibleTab(ownerWin, new Set(list));
          }
          if (!tab.hidden) gb.hideTab(tab, "praxis-move-closed");
          const d = shouldDiscardTab(this.#buildDiscardInfo(tab), this.#policy, Date.now(), 0, {
            forceGroupClose: true,
            allowActive: true
          });
          if (d.discard) gb.discardBrowser(tab, { forceDiscard: true });
        } else if (!targetGroupId) {
          if (this.getActiveGroupId(ownerWin) === null && tab.hidden) {
            gb.showTab(tab);
          }
        }
      }
      if (win) {
        this.#applyWindowWorkspaceVisibility(win, this.getActiveGroupId(win));
      }
    } finally {
      this.#reconciling = false;
    }

    this.scheduleSave(true);
    this.notifySidebars();
  }

  async createTabInGroup(win, groupId) {
    if (!win?.gBrowser) return;
    if (this.getActiveGroupId(win) !== groupId) {
      await this.switchToGroup(win, groupId);
    }
    this.#suppressAutoAssign = true;
    try {
      const tab = win.gBrowser.addTrustedTab("about:newtab", { inBackground: false });
      this.setTabGroupId(tab, groupId);
      win.gBrowser.selectedTab = tab;
    } finally {
      this.#suppressAutoAssign = false;
    }
    this.scheduleSave(true);
    this.notifySidebars();
  }

  async activateTab(win, tab, groupId = null, savedIndex = null) {
    if (!win?.gBrowser) return;
    if (!tab && groupId) {
      await this.switchToGroup(win, groupId);
      const live = this.getGroupLiveTabs(groupId).filter((x) => x.win === win);
      const pick = live[savedIndex ?? 0]?.tab || live[0]?.tab;
      if (pick) win.gBrowser.selectedTab = pick;
      win.focus();
      return;
    }
    if (!tab) return;
    const ownerGid = this.getTabGroupId(tab);
    if (ownerGid) {
      if (this.getActiveGroupId(win) !== ownerGid) {
        await this.switchToGroup(win, ownerGid);
      }
      const updatedWin = this.getGroupLiveTabs(ownerGid).find((x) => x.tab === tab)?.win || win;
      if (tab.hidden) updatedWin.gBrowser.showTab(tab);
      updatedWin.gBrowser.selectedTab = tab;
      updatedWin.focus();
    } else {
      const targetWin = tab.ownerGlobal || win;
      if (this.getActiveGroupId(targetWin) !== null) {
        await this.switchToGroup(targetWin, null);
      }
      if (tab.hidden) targetWin.gBrowser.showTab(tab);
      targetWin.gBrowser.selectedTab = tab;
      targetWin.focus();
    }
    this.notifySidebars();
  }

  unloadTabs(tabs, manual = true) {
    const list = (tabs || []).filter((t) => t && !this.isTabDiscarded(t) && !isInternalUrl(this.getTabUrl(t)));
    if (!list.length) return 0;

    let count = 0;
    const now = Date.now();
    for (const tab of list) {
      const win = tab.ownerGlobal;
      const gb = win?.gBrowser;
      if (!gb) continue;
      if (!manual) {
        const d = shouldDiscardTab(this.#buildDiscardInfo(tab), this.#policy, now, this.#tabLastActive.get(tab));
        if (!d.discard) continue;
      }
      if (tab.selected) {
        const exclude = new Set(list);
        const fallback = Array.from(gb.tabs).find((x) => !x.hidden && !exclude.has(x));
        if (fallback) {
          gb.selectedTab = fallback;
        } else {
          this.#ensureWindowHasVisibleTab(win, exclude);
        }
      }
      if (gb.discardBrowser(tab, { forceDiscard: true })) {
        count++;
      }
    }
    if (count > 0) this.notifySidebars();
    return count;
  }

  closeTabs(win, tabs) {
    const list = (tabs || []).filter(Boolean);
    if (!list.length) return;
    for (const tab of list) {
      const w = tab.ownerGlobal || win;
      const gb = w?.gBrowser;
      if (!gb) continue;
      const gid = this.getTabGroupId(tab);
      if (gid) {
        // Explicit tab close: clear tag and remove from savedTabs
        this.setTabGroupId(tab, null);
        const uid = this.getTabUid(tab);
        const url = this.getTabUrl(tab);
        const g = this.#groups.find((x) => x.id === gid);
        if (g && Array.isArray(g.savedTabs)) {
          g.savedTabs = g.savedTabs.filter((st) => st.uid !== uid && st.url !== url);
        }
      }
      if (gb.tabs.length <= 1) {
        this.#suppressAutoAssign = true;
        try {
          const fallback = gb.addTrustedTab("about:newtab", { inBackground: false });
          this.setTabGroupId(fallback, this.getActiveGroupId(w));
        } finally {
          this.#suppressAutoAssign = false;
        }
      }
      gb.removeTab(tab, { animate: false });
    }
    this.scheduleSave(true);
    this.notifySidebars();
  }

  createSplitViewFromTabs(win, tabs) {
    const clean = (tabs || []).filter((t) => t && !t.pinned);
    if (clean.length < 2 || !win?.gBrowser?.addTabSplitView) return false;
    const pair = clean.slice(0, 2);
    // If tabs span different groups, unify into the active workspace's group
    const activeGid = this.getActiveGroupId(win);
    for (const t of pair) {
      if (this.getTabGroupId(t) !== activeGid) {
        this.setTabGroupId(t, activeGid);
      }
    }
    win.gBrowser.clearMultiSelectedTabs();
    win.gBrowser.addTabSplitView(pair, { trigger: "menu_open" });
    win.gBrowser.selectedTab = pair[0];
    this.scheduleSave(true);
    this.notifySidebars();
    return true;
  }

  separateSplitView(tab) {
    const sv = tab?.splitview;
    if (!sv) return;
    sv.unsplitTabs("menu_separate");
    this.notifySidebars();
  }

  reverseSplitView(tab) {
    const sv = tab?.splitview;
    if (!sv) return;
    sv.reverseTabs("menu_reverse");
    this.notifySidebars();
  }

  toggleWhitelistDomain(url) {
    const host = extractHost(url);
    if (!host) return false;
    const exists = this.#policy.whitelist.includes(host);
    if (exists) {
      this.#policy.whitelist = this.#policy.whitelist.filter((p) => p !== host);
    } else {
      this.#policy.whitelist = [...this.#policy.whitelist, host];
    }
    this.scheduleSave(true);
    this.notifySidebars();
    return !exists;
  }

  updatePolicy(nextPolicy) {
    this.#policy = { ...DEFAULT_POLICY, ...nextPolicy };
    this.scheduleSave(true);
    this.notifySidebars();
  }

  hibernateAllIdle() {
    const now = Date.now();
    const activeSplitViewIds = new Set();
    const candidates = [];
    for (const win of this.getAllOpenWindows()) {
      for (const tab of win.gBrowser?.tabs || []) {
        if (tab.selected && tab.splitview) {
          activeSplitViewIds.add(tab.splitview.splitViewId);
        }
        candidates.push(tab);
      }
    }
    let count = 0;
    for (const tab of candidates) {
      const info = this.#buildDiscardInfo(tab);
      const d = shouldDiscardTab(info, this.#policy, now, this.#tabLastActive.get(tab), {
        activeSplitViewIds
      });
      if (d.discard) {
        if (tab.ownerGlobal?.gBrowser?.discardBrowser(tab, { forceDiscard: true })) {
          count++;
        }
      }
    }
    if (count > 0) this.notifySidebars();
    return count;
  }

  #buildDiscardInfo(tab) {
    const url = this.getTabUrl(tab);
    return {
      url,
      discarded: this.isTabDiscarded(tab),
      active: Boolean(tab.selected),
      pinned: Boolean(tab.pinned),
      audible: tab.hasAttribute("soundplaying"),
      splitViewId: tab.splitview?.splitViewId || null,
      lastAccessed: this.#tabLastActive.get(tab) || Date.now()
    };
  }

  // -------------------------------------------------------------------------
  // UI Snapshot for Native Chrome Sidebar
  // -------------------------------------------------------------------------

  buildWindowSnapshot(win) {
    const gb = win?.gBrowser;
    const activeGroupId = this.getActiveGroupId(win);
    const activeWindows = this.getAllOpenWindows();

    const serializeTab = (tab, targetWin) => {
      const url = this.getTabUrl(tab);
      return {
        uid: this.getTabUid(tab),
        tab,
        isCurrentWindow: targetWin === win,
        title: this.getTabTitle(tab),
        url,
        favIconUrl: this.getTabFavicon(tab),
        active: Boolean(targetWin === win && tab.selected),
        multiselected: Boolean(targetWin === win && tab.multiselected),
        splitViewId: tab.splitview?.splitViewId || null,
        discarded: this.isTabDiscarded(tab),
        hidden: Boolean(tab.hidden),
        pinned: Boolean(tab.pinned),
        audible: tab.hasAttribute("soundplaying"),
        whitelisted: matchesAnyPattern(url, this.#policy.whitelist),
        blacklisted: matchesAnyPattern(url, this.#policy.blacklist)
      };
    };

    // Ungrouped workspace belongs strictly to THIS window
    const ungroupedTabs = [];
    for (const t of gb?.tabs || []) {
      if (!this.getTabGroupId(t)) {
        ungroupedTabs.push(serializeTab(t, win));
      }
    }

    // Tab Groups are profile-wide (identical list across every window!)
    const groups = this.#groups.map((g) => {
      const liveEntries = this.getGroupLiveTabs(g.id);
      const activeWin = activeWindows.find((w) => this.getActiveGroupId(w) === g.id) || null;
      const tabs =
        liveEntries.length > 0
          ? liveEntries.map(({ win: w, tab }) => serializeTab(tab, w))
          : (g.savedTabs || []).map((st, idx) => ({
              uid: st.uid || `saved_${idx}`,
              tab: null,
              savedIndex: idx,
              isCurrentWindow: false,
              title: st.title || st.url || "New Tab",
              url: st.url || "",
              favIconUrl: st.favIconUrl || (st.url ? `page-icon:${st.url}` : ""),
              active: false,
              multiselected: false,
              splitViewId: null,
              discarded: true,
              hidden: true,
              pinned: Boolean(st.pinned),
              audible: false,
              whitelisted: matchesAnyPattern(st.url, this.#policy.whitelist),
              blacklisted: matchesAnyPattern(st.url, this.#policy.blacklist)
            }));

      return {
        id: g.id,
        name: g.name,
        color: g.color,
        closed: Boolean(g.closed) && !activeWin,
        activeInThisWindow: activeWin === win,
        activeInOtherWindow: Boolean(activeWin && activeWin !== win),
        tabs
      };
    });

    return {
      activeGroupId,
      policy: this.policy,
      ungroupedTabs,
      groups
    };
  }

  // -------------------------------------------------------------------------
  // Window & Sidebar Lifecycle Hooks
  // -------------------------------------------------------------------------

  registerSidebarRefresh(fn) {
    this.#sidebars.add(fn);
    return () => this.#sidebars.delete(fn);
  }

  notifySidebars() {
    for (const fn of [...this.#sidebars]) {
      try {
        fn();
      } catch {}
    }
  }

  openOptions(win) {
    const gb = win?.gBrowser;
    if (!gb) return;
    for (const tab of gb.tabs) {
      if (this.getTabUrl(tab) === OPTIONS_URL) {
        gb.selectedTab = tab;
        return;
      }
    }
    this.#suppressAutoAssign = true;
    try {
      const tab = gb.addTrustedTab(OPTIONS_URL, { inBackground: false });
      gb.selectedTab = tab;
    } finally {
      this.#suppressAutoAssign = false;
    }
  }

  initWindow(win) {
    if (!win) return;
    const root = win.document?.documentElement;
    if (root?.getAttribute("chromehidden") || root?.getAttribute("popup-window") === "true") return;

    this.ensureInitialized().catch((err) => Cu.reportError(err));
    this.#registerNativeSidebar(win);
    if (win.gBrowser?.tabContainer && !win._praxisEventsBound) {
      this.#managedWindows.add(win);
      this.#bindWindowEvents(win);
      this.#bindTabContextMenu(win);
      this.#bindSplitViewAndZoomFixes(win);
      this.notifySidebars();
    }
  }

  #registerNativeSidebar(win) {
    const sc = win.SidebarController;
    if (!sc || sc._praxisRegistered) return;
    sc._praxisRegistered = true;

    const entry = sc.makeSidebar({
      name: "praxis",
      elementId: "sidebar-switcher-praxis",
      url: SIDEBAR_URL,
      iconUrl: "chrome://browser/skin/tabbrowser/tab-groups.svg"
    }, SIDEBAR_COMMAND_ID);

    const sidebars = sc.sidebars;
    sidebars.set(SIDEBAR_COMMAND_ID, entry);
    sc.DEFAULT_SIDEBAR_ID = SIDEBAR_COMMAND_ID;

    if (!sc.lastOpenedId || !sc._sidebars.has(sc.lastOpenedId) || sc.lastOpenedId.includes(LEGACY_EXT_ID)) {
      sc.lastOpenedId = SIDEBAR_COMMAND_ID;
    }

    // Re-point #sidebar-button click & View -> Sidebar fallback to native Praxis Sidebar
    const box = win.document.getElementById("sidebar-box");
    const cmdAttr = box?.getAttribute("sidebarcommand") || "";
    const isChecked = box?.getAttribute("checked") === "true";
    if (!cmdAttr || cmdAttr.includes(LEGACY_EXT_ID) || cmdAttr === "viewBookmarksSidebar") {
      box?.setAttribute("sidebarcommand", SIDEBAR_COMMAND_ID);
      if (isChecked) {
        sc.showInitially(SIDEBAR_COMMAND_ID, "restored");
      }
    }
  }

  #bindWindowEvents(win) {
    const gb = win.gBrowser;
    const tc = gb?.tabContainer;
    if (!tc || win._praxisEventsBound) return;
    win._praxisEventsBound = true;

    const onTabOpen = (e) => {
      const tab = e.target;
      this.#tabLastActive.set(tab, Date.now());
      if (this.#suppressAutoAssign || this.#reconciling) return;
      const winGroupId = this.getActiveGroupId(win);
      if (e.detail?.adoptedTab) {
        // User manually dragged a tab from another window into this window:
        // adopt this window's workspace so a Tab Group never splits across 2 windows.
        this.setTabGroupId(tab, winGroupId);
        this.scheduleSave(true);
        this.notifySidebars();
        return;
      }
      if (tab.hasAttribute("praxis-group-id") || this.getTabGroupId(tab)) return;
      if (winGroupId) {
        this.setTabGroupId(tab, winGroupId);
        this.scheduleSave(true);
      }
      this.notifySidebars();
    };

    const onTabSelect = (e) => {
      const tab = e.target;
      this.#tabLastActive.set(tab, Date.now());
      if (this.#reconciling) return;

      const ownerGid = this.getTabGroupId(tab);
      const currentWinGid = this.getActiveGroupId(win);
      if (ownerGid !== currentWinGid) {
        // Switching to a tab in another workspace (e.g. clicking a pinned/notification tab or tab bar)
        this.switchToGroup(win, ownerGid).catch((err) => Cu.reportError(err));
        return;
      }
      this.notifySidebars();
    };

    const onTabClose = (e) => {
      const closingTab = e.target;
      try { closingTab?.setAttribute("praxis-closing", "true"); } catch {}
      win.setTimeout(() => {
        try {
          if (closingTab?.closing && closingTab.parentNode && typeof gb._endRemoveTab === "function") {
            gb._endRemoveTab(closingTab);
          }
        } catch {}
        try { tc._unlockTabSizing?.(); } catch {}
      }, 50);

      if (this.#isQuittingApp || win._praxisWindowClosing) return;
      const gid = this.getTabGroupId(closingTab);
      if (gid) {
        const uid = this.getTabUid(closingTab);
        const url = this.getTabUrl(closingTab);
        this.setTabGroupId(closingTab, null);
        const g = this.#groups.find((x) => x.id === gid);
        if (g && Array.isArray(g.savedTabs)) {
          g.savedTabs = g.savedTabs.filter((st) => st.uid !== uid && st.url !== url);
        }
        this.scheduleSave(true);
      }
      this.notifySidebars();
    };

    const onTabChange = (e) => {
      if (e.type === "TabAttrModified") {
        const changed = e.detail?.changed || [];
        if (!changed.some((k) => ["label", "image", "selected", "multiselected", "pending", "discarded", "soundplaying", "pinned", "hidden"].includes(k))) {
          return;
        }
      }
      this.notifySidebars();
    };

    tc.addEventListener("TabOpen", onTabOpen);
    tc.addEventListener("TabSelect", onTabSelect);
    tc.addEventListener("TabMultiSelect", onTabChange);
    tc.addEventListener("TabClose", onTabClose);
    tc.addEventListener("TabAttrModified", onTabChange);
    tc.addEventListener("TabPinned", onTabChange);
    tc.addEventListener("TabUnpinned", onTabChange);
    tc.addEventListener("TabMove", onTabChange);
    tc.addEventListener("SplitViewCreated", onTabChange);
    tc.addEventListener("SplitViewRemoved", onTabChange);
    tc.addEventListener("SSTabRestored", () => {
      // Re-read synchronous SessionStore group attribute once tab restores
      this.notifySidebars();
    });

    // Window Close Guard: warn ONLY if closing this window hides meaningful ungrouped tabs behind an active Group
    if (!win._praxisCloseGuardBound && typeof win.WindowIsClosing === "function") {
      win._praxisCloseGuardBound = true;
      win._praxisCountHiddenUngroupedTabs = () => this.#countHiddenMeaningfulUngroupedTabs(win);
      const origWindowIsClosing = win.WindowIsClosing.bind(win);
      win.WindowIsClosing = (event) => {
        if (!this.#isQuittingApp) {
          const hiddenCount = this.#countHiddenMeaningfulUngroupedTabs(win);
          if (hiddenCount > 0) {
            const flags =
              Services.prompt.BUTTON_POS_0 * Services.prompt.BUTTON_TITLE_IS_STRING +
              Services.prompt.BUTTON_POS_1 * Services.prompt.BUTTON_TITLE_CANCEL +
              Services.prompt.BUTTON_POS_1_DEFAULT;
            const choice = Services.prompt.confirmEx(
              win,
              "Close Window?",
              `This window has ${hiddenCount} ungrouped ${hiddenCount === 1 ? "tab" : "tabs"} hidden in the background while viewing a Tab Group.\n\nClosing this window will permanently close those ungrouped tabs. Your Tab Groups will remain saved.`,
              flags,
              "Close Window",
              null,
              null,
              null,
              {}
            );
            if (choice !== 0) {
              try { event?.preventDefault?.(); } catch {}
              return false;
            }
          }
        }
        win._praxisWindowClosing = true;
        const allowed = origWindowIsClosing(event);
        if (!allowed) win._praxisWindowClosing = false;
        return allowed;
      };
    }

    win.addEventListener("unload", () => {
      this.#managedWindows.delete(win);
      this.flushNow(false).catch(() => {});
    }, { once: true });
  }

  #countHiddenMeaningfulUngroupedTabs(win) {
    try {
      const gb = win.gBrowser;
      if (!gb?.tabs || !gb.selectedTab) return 0;
      if (!this.getTabGroupId(gb.selectedTab)) return 0;
      let count = 0;
      for (const tab of gb.tabs) {
        if (!tab.hidden) continue;
        if (this.getTabGroupId(tab)) continue;
        const u = this.getTabUrl(tab);
        if (!u || isInternalUrl(u)) continue;
        count++;
      }
      return count;
    } catch {
      return 0;
    }
  }

  #bindTabContextMenu(win) {
    const doc = win.document;
    const menu = doc.getElementById("tabContextMenu");
    if (!menu || menu._praxisMenuBound) return;
    menu._praxisMenuBound = true;

    const sep = doc.createXULElement("menuseparator");
    sep.id = "praxis-tabctx-sep";

    const miUnload = doc.createXULElement("menuitem");
    miUnload.id = "praxis-tabctx-unload";
    miUnload.addEventListener("command", () => {
      const ctxTabs = win.TabContextMenu?.contextTabs || [win.gBrowser.selectedTab];
      this.unloadTabs(ctxTabs, true);
    });

    const miWhitelist = doc.createXULElement("menuitem");
    miWhitelist.id = "praxis-tabctx-whitelist";
    miWhitelist.addEventListener("command", () => {
      const ctxTab = win.TabContextMenu?.contextTab || win.gBrowser.selectedTab;
      this.toggleWhitelistDomain(this.getTabUrl(ctxTab));
    });

    const moveMenu = doc.createXULElement("menu");
    moveMenu.id = "praxis-tabctx-movegroup";
    moveMenu.setAttribute("label", "Move to Praxis Tab Group");
    const movePopup = doc.createXULElement("menupopup");
    moveMenu.appendChild(movePopup);

    menu.append(sep, miUnload, miWhitelist, moveMenu);

    menu.addEventListener("popupshowing", () => {
      const ctxTab = win.TabContextMenu?.contextTab || win.gBrowser.selectedTab;
      const ctxTabs = win.TabContextMenu?.contextTabs || [ctxTab];
      const count = ctxTabs.length;
      const unloadable = ctxTabs.filter((t) => !this.isTabDiscarded(t) && !isInternalUrl(this.getTabUrl(t)));
      miUnload.hidden = unloadable.length === 0;
      miUnload.setAttribute("label", count > 1 ? `Unload ${unloadable.length} Tabs (0 RAM)` : "Unload Tab (0 RAM)");

      const url = this.getTabUrl(ctxTab);
      const host = extractHost(url);
      miWhitelist.hidden = !host;
      const isWL = host && matchesAnyPattern(url, this.#policy.whitelist);
      miWhitelist.setAttribute("label", isWL ? `Remove ${host} from Never-Unload Whitelist` : `Never-Unload Whitelist ${host}`);

      while (movePopup.firstChild) movePopup.firstChild.remove();
      const miNew = doc.createXULElement("menuitem");
      miNew.setAttribute("label", count > 1 ? `New Tab Group with ${count} Tabs` : "New Tab Group");
      miNew.addEventListener("command", () => {
        this.createGroupFromTabs(win, ctxTabs, "Untitled");
      });
      movePopup.appendChild(miNew);

      const currentGid = this.getTabGroupId(ctxTab);
      if (this.#groups.length > 0) {
        movePopup.appendChild(doc.createXULElement("menuseparator"));
        for (const g of this.#groups) {
          if (g.id === currentGid && ctxTabs.every((t) => this.getTabGroupId(t) === g.id)) continue;
          const item = doc.createXULElement("menuitem");
          item.setAttribute("label", g.name);
          item.addEventListener("command", () => {
            this.moveTabsToGroup(win, ctxTabs, g.id);
          });
          movePopup.appendChild(item);
        }
      }
      if (currentGid) {
        movePopup.appendChild(doc.createXULElement("menuseparator"));
        const miUngroup = doc.createXULElement("menuitem");
        miUngroup.setAttribute("label", "Move to Ungrouped Tabs");
        miUngroup.addEventListener("command", () => {
          this.moveTabsToGroup(win, ctxTabs, null);
        });
        movePopup.appendChild(miUngroup);
      }
    });
  }

  #bindSplitViewAndZoomFixes(win) {
    // 1. Clicking ANYWHERE inside a Split View panel (even pointer-events:none hero videos/layers)
    //    must immediately activate that panel's tab so Cmd-/Cmd+ zooms that exact panel!
    const tabpanels = win.document.getElementById("tabbrowser-tabpanels");
    if (tabpanels && !tabpanels._praxisSplitFocusBound) {
      tabpanels._praxisSplitFocusBound = true;
      tabpanels.addEventListener("mousedown", (e) => {
        const panel = e.target?.closest?.(".split-view-panel");
        if (!panel) return;
        const tab = Array.from(win.gBrowser.tabs).find((t) => t.linkedPanel === panel.id);
        if (tab && tab !== win.gBrowser.selectedTab) {
          win.gBrowser.selectedTab = tab;
        }
      }, true);
    }

    // 2. When focus is inside the Praxis Sidebar, forward Cmd - / Cmd + / Cmd 0 cleanly to the active webpage!
    const sidebarBox = win.document.getElementById("sidebar-box");
    if (sidebarBox && !sidebarBox._praxisZoomForwardBound) {
      sidebarBox._praxisZoomForwardBound = true;
      sidebarBox.addEventListener("keydown", (e) => {
        const accel = AppConstants.platform === "macosx" ? e.metaKey : e.ctrlKey;
        if (!accel || e.altKey) return;
        if (e.key === "-" || e.key === "_") {
          e.preventDefault();
          win.FullZoom?.reduce?.();
        } else if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          win.FullZoom?.enlarge?.();
        } else if (e.key === "0") {
          e.preventDefault();
          win.FullZoom?.reset?.();
          win.FullZoom?.resetScalingZoom?.();
        }
      }, true);
    }
  }

  #setupAppObservers() {
    Services.obs.addObserver({
      observe: (_subject, topic) => {
        if (topic === "quit-application-requested") {
          this.#isQuittingApp = true;
          this.flushNow(false).catch(() => {});
          const win = Services.wm.getMostRecentWindow("navigator:browser");
          win?.setTimeout(() => { this.#isQuittingApp = false; }, 1500);
        } else if (topic === "quit-application-granted") {
          this.#isQuittingApp = true;
          this.flushNow(true).catch(() => {});
        }
      }
    }, "quit-application-requested");
    Services.obs.addObserver({
      observe: () => {
        this.#isQuittingApp = true;
        this.flushNow(true).catch(() => {});
      }
    }, "quit-application-granted");
  }

  #startIdleSweepTimer() {
    if (this.#idleIntervalId) return;
    const win = Services.wm.getMostRecentWindow("navigator:browser");
    if (win) {
      this.#idleIntervalId = win.setInterval(() => {
        this.hibernateAllIdle();
      }, 60 * 1000);
    }
  }
}

export const PraxisTabGroups = new PraxisTabGroupsService();
