// Praxis Browser Core — Pure Group & Hibernation Rules (core/praxis-rules.mjs)
// Deterministic logic shared by PraxisTabGroups.sys.mjs and automated tests.

export const DEFAULT_POLICY = Object.freeze({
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

export const GROUP_COLORS = Object.freeze([
  "#0a84ff",
  "#30d158",
  "#ff9f0a",
  "#ff453a",
  "#bf5af2",
  "#64d2ff",
  "#ffd60a"
]);

export function isInternalUrl(url) {
  if (!url || typeof url !== "string") return true;
  return (
    url.startsWith("about:") ||
    url.startsWith("moz-extension:") ||
    url.startsWith("chrome:") ||
    url.startsWith("resource:") ||
    url.startsWith("view-source:")
  );
}

export function extractHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function matchesSinglePattern(url, rawPattern) {
  if (!url || !rawPattern) return false;
  const pattern = String(rawPattern).trim().toLowerCase();
  if (!pattern) return false;

  const lowerUrl = url.toLowerCase();
  const host = extractHost(lowerUrl);

  if (pattern.includes("://") || pattern.includes("/")) {
    const escaped = pattern
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*");
    return new RegExp(`^${escaped}$`, "i").test(lowerUrl);
  }

  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(2);
    return host === suffix || host.endsWith("." + suffix);
  }

  return host === pattern;
}

export function matchesAnyPattern(url, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  return patterns.some((p) => matchesSinglePattern(url, p));
}

export function shouldDiscardTab(tabInfo, policy, nowMs, lastActiveMs, options = {}) {
  const { forceGroupClose = false, allowActive = false, activeSplitViewIds = null } = options;

  if (!tabInfo || tabInfo.discarded) {
    return { discard: false, reason: "already_discarded" };
  }
  if (!allowActive && tabInfo.active) {
    return { discard: false, reason: "active" };
  }
  if (!forceGroupClose && tabInfo.splitViewId && activeSplitViewIds?.has(tabInfo.splitViewId)) {
    return { discard: false, reason: "active_split_view" };
  }
  if (isInternalUrl(tabInfo.url)) {
    return { discard: false, reason: "internal_url" };
  }
  if (policy.protectPinned && tabInfo.pinned && !forceGroupClose) {
    return { discard: false, reason: "pinned" };
  }
  if (policy.protectAudible && tabInfo.audible) {
    return { discard: false, reason: "audible" };
  }
  if (matchesAnyPattern(tabInfo.url, policy.whitelist)) {
    return { discard: false, reason: "whitelisted" };
  }
  if (forceGroupClose) {
    return { discard: true, reason: "group_closed" };
  }
  if (matchesAnyPattern(tabInfo.url, policy.blacklist)) {
    return { discard: true, reason: "blacklisted" };
  }

  const idleThresholdMs = Math.max(1, Number(policy.idleMinutes || 10)) * 60 * 1000;
  const elapsed = nowMs - (lastActiveMs ?? tabInfo.lastAccessed ?? nowMs);
  if (elapsed >= idleThresholdMs) {
    return { discard: true, reason: "idle_timeout" };
  }
  return { discard: false, reason: "recent" };
}

export function createGroupModel(name, existingCount = 0) {
  const id = "grp_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  return {
    id,
    name: (name || "Untitled").trim() || "Untitled",
    color: GROUP_COLORS[existingCount % GROUP_COLORS.length],
    closed: false,
    savedTabs: []
  };
}

export function makeTabUid() {
  return "ptab_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}
