// Praxis Agent Bridge — Zero-Flag WebExtension (background.js)
// Connects to local bridge_daemon.py on ws://127.0.0.1:9223/ext so MCP tools can
// inspect and drive real logged-in Praxis Browser tabs without --remote-debugging-port.

const BRIDGE_WS_URL = "ws://127.0.0.1:9223/ext";

// label -> { tabId, openedBy: "agent" | "attached" }
const managedTabs = new Map();
let activeLabel = null;
let ws = null;
let reconnectTimer = null;

function scheduleReconnect(delayMs = 1500) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectBridge();
  }, delayMs);
}

function connectBridge() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  try {
    ws = new WebSocket(BRIDGE_WS_URL);
  } catch {
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    try {
      ws.send(JSON.stringify({ type: "hello", agent: "praxis-agent-bridge", version: "1.0.0" }));
    } catch {}
  };

  ws.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!msg || msg.id == null || !msg.tool) return;
    try {
      const result = await handleTool(msg.tool, msg.args || {});
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ id: msg.id, result }));
      }
    } catch (err) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ id: msg.id, error: err?.message || String(err) }));
      }
    }
  };

  ws.onerror = () => {
    try { ws.close(); } catch {}
  };

  ws.onclose = () => {
    ws = null;
    scheduleReconnect();
  };
}

browser.tabs.onRemoved.addListener((tabId) => {
  for (const [lbl, entry] of managedTabs.entries()) {
    if (entry.tabId === tabId) {
      managedTabs.delete(lbl);
      if (activeLabel === lbl) activeLabel = null;
    }
  }
});

async function listTabs() {
  const all = await browser.tabs.query({});
  const byTabId = new Map();
  for (const [lbl, entry] of managedTabs.entries()) {
    byTabId.set(entry.tabId, { label: lbl, openedBy: entry.openedBy });
  }
  return {
    space: "praxis-agent-bridge",
    tabs: all.map((t) => {
      const m = byTabId.get(t.id);
      return {
        tabId: t.id,
        windowId: t.windowId,
        label: m ? m.label : null,
        openedBy: m ? m.openedBy : "user",
        title: t.title || "",
        url: t.url || "",
        active: Boolean(t.active),
        discarded: Boolean(t.discarded),
        hidden: Boolean(t.hidden),
      };
    }),
  };
}

async function resolveTab(label, createIfMissing = false) {
  const lbl = label || activeLabel || "default";
  const existing = managedTabs.get(lbl);
  if (existing) {
    try {
      const tab = await browser.tabs.get(existing.tabId);
      if (tab) {
        activeLabel = lbl;
        return tab;
      }
    } catch {
      managedTabs.delete(lbl);
    }
  }
  if (!createIfMissing) {
    throw new Error(`No managed page for label '${lbl}'. Call praxis_browser_open first.`);
  }
  const created = await browser.tabs.create({ url: "about:blank", active: false });
  managedTabs.set(lbl, { tabId: created.id, openedBy: "agent" });
  activeLabel = lbl;
  return created;
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = async () => {
      if (done) return;
      done = true;
      browser.tabs.onUpdated.removeListener(onUpd);
      clearTimeout(timer);
      const t = await browser.tabs.get(tabId).catch(() => null);
      resolve(t);
    };
    const onUpd = (id, info) => {
      if (id === tabId && info.status === "complete") finish();
    };
    browser.tabs.onUpdated.addListener(onUpd);
    const timer = setTimeout(finish, timeoutMs);
  });
}

async function openPage(target, label) {
  const lbl = label || activeLabel || "default";
  if (typeof target === "string" && target.startsWith("tab:")) {
    const tabId = Number(target.slice(4));
    const tab = await browser.tabs.get(tabId);
    managedTabs.set(lbl, { tabId: tab.id, openedBy: "attached" });
    activeLabel = lbl;
    return { tabId: tab.id, label: lbl, url: tab.url || "", title: tab.title || "" };
  }
  const tab = await resolveTab(lbl, true);
  const url = target === "new" ? "about:blank" : target;
  if (url && url !== "about:blank") {
    const waiter = waitForTabComplete(tab.id);
    await browser.tabs.update(tab.id, { url });
    const updated = await waiter;
    return {
      tabId: tab.id,
      label: lbl,
      url: updated?.url || url,
      title: updated?.title || "",
    };
  }
  return { tabId: tab.id, label: lbl, url: tab.url || "about:blank", title: tab.title || "" };
}

async function gotoUrl(url, label) {
  const lbl = label || activeLabel || "default";
  const tab = await resolveTab(lbl, true);
  const waiter = waitForTabComplete(tab.id);
  await browser.tabs.update(tab.id, { url });
  const updated = await waiter;
  return {
    tabId: tab.id,
    label: lbl,
    url: updated?.url || url,
    title: updated?.title || "",
  };
}

const SNAPSHOT_SCRIPT = `(() => {
  const interactive = [];
  const nodes = document.querySelectorAll(
    'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [contenteditable="true"]'
  );
  let idx = 1;
  for (const el of nodes) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const style = window.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') continue;
    const ref = '@e' + idx++;
    el.setAttribute('data-praxis-ref', ref);
    const label = (
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      el.innerText ||
      el.value ||
      el.getAttribute('title') ||
      ''
    ).trim().replace(/\\s+/g, ' ').slice(0, 120);
    interactive.push({
      ref,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || el.type || el.tagName.toLowerCase(),
      label,
      href: el.href || undefined
    });
    if (idx > 250) break;
  }
  const text = (document.body?.innerText || '').trim().replace(/\\n{3,}/g, '\\n\\n').slice(0, 8000);
  return {
    url: location.href,
    title: document.title,
    webdriver: Boolean(navigator.webdriver),
    elements: interactive,
    text
  };
})()`;

async function snapshotPage(label) {
  const tab = await resolveTab(label, false);
  const [res] = await browser.tabs.executeScript(tab.id, { code: SNAPSHOT_SCRIPT });
  return res || {};
}

async function actOnPage(kind, selector, value, label) {
  const tab = await resolveTab(label, false);
  const code = `((kind, selector, value) => {
    const el = selector.startsWith('@e')
      ? document.querySelector('[data-praxis-ref="' + selector.replace(/"/g, '\\\\"') + '"]')
      : document.querySelector(selector);
    if (!el) return { ok: false, error: 'Element not found: ' + selector };
    el.scrollIntoView({ block: 'center', inline: 'center' });
    if (kind === 'click') {
      el.focus();
      el.click();
      return { ok: true, kind, selector };
    }
    if (kind === 'fill') {
      el.focus();
      if ('value' in el) {
        el.value = value ?? '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (el.isContentEditable) {
        el.innerText = value ?? '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return { ok: true, kind, selector };
    }
    if (kind === 'press') {
      el.focus();
      const key = value || 'Enter';
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
      return { ok: true, kind, selector, key };
    }
    return { ok: false, error: 'Unsupported kind: ' + kind };
  })(${JSON.stringify(kind)}, ${JSON.stringify(selector)}, ${JSON.stringify(value || "")})`;
  const [res] = await browser.tabs.executeScript(tab.id, { code });
  return res || { ok: false, error: "No result from executeScript" };
}

async function screenshotPage(label) {
  const tab = await resolveTab(label, false);
  let dataUrl = null;
  if (typeof browser.tabs.captureTab === "function") {
    dataUrl = await browser.tabs.captureTab(tab.id, { format: "png" });
  } else {
    if (!tab.active) {
      await browser.tabs.update(tab.id, { active: true });
      await new Promise((r) => setTimeout(r, 350));
    }
    dataUrl = await browser.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  }
  return { dataUrl, tabId: tab.id };
}

async function closeTaskSpace() {
  const closed = [];
  const toRemove = [];
  for (const [lbl, entry] of managedTabs.entries()) {
    closed.push(lbl);
    if (entry.openedBy === "agent") {
      toRemove.push(entry.tabId);
    }
    managedTabs.delete(lbl);
  }
  activeLabel = null;
  if (toRemove.length > 0) {
    await browser.tabs.remove(toRemove).catch(() => {});
  }
  return { closed };
}

async function handleTool(tool, args) {
  switch (tool) {
    case "praxis_browser_list_tabs":
      return await listTabs();
    case "praxis_browser_open":
      return await openPage(args.target, args.label);
    case "praxis_browser_goto":
      return await gotoUrl(args.url, args.label);
    case "praxis_browser_snapshot":
      return await snapshotPage(args.label);
    case "praxis_browser_act":
      return await actOnPage(args.kind, args.selector, args.value, args.label);
    case "praxis_browser_screenshot":
      return await screenshotPage(args.label);
    case "praxis_browser_close_task_space":
      return await closeTaskSpace();
    default:
      throw new Error(`Unknown tool: ${tool}`);
  }
}

connectBridge();
