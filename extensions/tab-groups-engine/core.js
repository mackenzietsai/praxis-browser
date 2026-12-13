// Praxis Tab Groups Engine — Pure Core Logic (core.js)
// Deterministic, side-effect-free functions for pattern matching, hibernation
// policy evaluation, and group state transitions.

const DEFAULT_POLICY = Object.freeze({
  idleMinutes: 10,
  whitelist: [
    "*.notion.so",
    "notion.so",
    "*.notion.site",
    "localhost",
    "127.0.0.1"
  ],
  blacklist: [],
  protectPinned: true,
  protectAudible: true,
  mirrorToBookmarks: true,
  bookmarkRootName: "Praxis Tab Groups"
});

const GROUP_COLORS = [
  "#0a84ff",
  "#30d158",
  "#ff9f0a",
  "#ff453a",
  "#bf5af2",
  "#64d2ff",
  "#ffd60a"
];

function isInternalUrl(url) {
  if (!url || typeof url !== "string") return true;
  return (
    url.startsWith("about:") ||
    url.startsWith("moz-extension:") ||
    url.startsWith("chrome:") ||
    url.startsWith("view-source:")
  );
}

function extractHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function matchesSinglePattern(url, rawPattern) {
  if (!url || !rawPattern) return false;
  const pattern = String(rawPattern).trim().toLowerCase();
  if (!pattern) return false;

  const lowerUrl = url.toLowerCase();
  const host = extractHost(lowerUrl);

  // Full URL prefix or wildcard match if pattern includes scheme or slash
  if (pattern.includes("://") || pattern.includes("/")) {
    const escaped = pattern
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*");
    return new RegExp(`^${escaped}$`, "i").test(lowerUrl);
  }

  // Host wildcard: *.notion.so matches notion.so and www.notion.so
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(2);
    return host === suffix || host.endsWith("." + suffix);
  }

  // Exact host match
  return host === pattern;
}

function matchesAnyPattern(url, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  return patterns.some((p) => matchesSinglePattern(url, p));
}

function shouldDiscardTab(tab, policy, nowMs, lastActiveMs, options = {}) {
  const { forceGroupClose = false, allowActive = false, activeSplitViewIds = null } = options;

  if (!tab || tab.discarded) {
    return { discard: false, reason: "already_discarded" };
  }
  if (!allowActive && tab.active) {
    return { discard: false, reason: "active" };
  }
  if (!forceGroupClose && tab.splitViewId && tab.splitViewId > 0 && activeSplitViewIds?.has(tab.splitViewId)) {
    return { discard: false, reason: "active_split_view" };
  }
  if (isInternalUrl(tab.url)) {
    return { discard: false, reason: "internal_url" };
  }
  if (policy.protectPinned && tab.pinned && !forceGroupClose) {
    return { discard: false, reason: "pinned" };
  }
  if (policy.protectAudible && tab.audible) {
    return { discard: false, reason: "audible" };
  }
  if (matchesAnyPattern(tab.url, policy.whitelist)) {
    return { discard: false, reason: "whitelisted" };
  }
  if (forceGroupClose) {
    return { discard: true, reason: "group_closed" };
  }
  if (matchesAnyPattern(tab.url, policy.blacklist)) {
    return { discard: true, reason: "blacklisted" };
  }

  const idleThresholdMs = Math.max(1, Number(policy.idleMinutes || 10)) * 60 * 1000;
  const elapsed = nowMs - (lastActiveMs || tab.lastAccessed || nowMs);
  if (elapsed >= idleThresholdMs) {
    return { discard: true, reason: "idle_timeout" };
  }
  return { discard: false, reason: "recent" };
}

function createGroupModel(name, existingCount = 0) {
  const id = "grp_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  return {
    id,
    name: (name || "New Group").trim(),
    color: GROUP_COLORS[existingCount % GROUP_COLORS.length],
    closed: false,
    tabIds: [],
    savedTabs: [] // synced metadata snapshot: [{ url, title, favIconUrl, pinned }]
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    DEFAULT_POLICY,
    GROUP_COLORS,
    isInternalUrl,
    extractHost,
    matchesSinglePattern,
    matchesAnyPattern,
    shouldDiscardTab,
    createGroupModel
  };
}
