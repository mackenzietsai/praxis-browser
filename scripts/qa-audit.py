#!/usr/bin/env python3
"""Comprehensive Cross-Platform UI, Theme, Core Tab Groups, Multi-Select & Split View QA Audit.

Runs against the real installed Firefox binary (macOS or Linux) via Marionette
using an isolated temp profile, INCLUDING a full browser restart cycle to prove
Tab Group ownership and workspace isolation survive restarts with zero Retrofit.
"""

import base64
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import time
from pathlib import Path


def save_shot(s: socket.socket, shots_dir: str, cid: int, name: str):
    if not shots_dir:
        return
    res = send_cmd(s, cid, "WebDriver:TakeScreenshot", {"full": True})
    data = res.get("value") if isinstance(res, dict) else res
    if data:
        out = Path(shots_dir) / name
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(base64.b64decode(data))
        print(f"SAVED_SCREENSHOT: {out}")


def parse_rgb(css_color: str):
    m = re.search(r"rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)", css_color or "")
    return tuple(int(x) for x in m.groups()) if m else None


def recv_packet(s: socket.socket):
    buf = b""
    while b":" not in buf:
        buf += s.recv(1)
    n = int(buf[:-1].decode())
    data = b""
    while len(data) < n:
        data += s.recv(n - len(data))
    return json.loads(data.decode())


def send_cmd(s: socket.socket, cid: int, name: str, params: dict):
    payload = json.dumps([0, cid, name, params]).encode()
    s.sendall(f"{len(payload)}:".encode() + payload)
    r = recv_packet(s)
    if r[2]:
        raise RuntimeError(f"{name} error: {r[2]}")
    return r[3]


def pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def launch_browser(ff_bin: str, prof: Path, port: int):
    env = os.environ.copy()
    env["MOZ_REMOTE_ALLOW_SYSTEM_ACCESS"] = "1"
    proc = subprocess.Popen(
        [ff_bin, "-profile", str(prof), "--marionette", "--headless", "--no-remote"],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    s = None
    try:
        for _ in range(80):
            if proc.poll() is not None:
                break
            try:
                s = socket.create_connection(("127.0.0.1", port), timeout=45)
                break
            except Exception:
                time.sleep(0.3)
        assert s, "Marionette did not start"
        recv_packet(s)
        send_cmd(s, 1, "WebDriver:NewSession", {})
        send_cmd(s, 2, "Marionette:SetContext", {"value": "chrome"})
        time.sleep(1.2)
        return proc, s
    except Exception:
        try:
            if s:
                s.close()
        except Exception:
            pass
        try:
            proc.terminate()
            proc.wait(timeout=4)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        raise


def main() -> None:
    is_mac = platform.system() == "Darwin"
    shots_dir = os.environ.get("PRAXIS_QA_SHOTS_DIR", "").strip()
    if is_mac:
        ff_bin = "/Applications/Praxis Browser.app/Contents/MacOS/firefox"
        res_dir = Path("/Applications/Praxis Browser.app/Contents/Resources/praxis")
    else:
        ff_bin = shutil.which("firefox") or "/usr/bin/firefox"
        res_dir = Path.home() / ".local/share/praxis-browser"

    port = pick_free_port()
    prof = Path(f"/tmp/praxis-browser-qa-{int(time.time())}")
    (prof / "chrome").mkdir(parents=True)
    shutil.copy(res_dir / "config/user.js", prof / "user.js")
    shutil.copy(res_dir / "ui/userChrome.css", prof / "chrome/userChrome.css")
    shutil.copy(res_dir / "ui/userContent.css", prof / "chrome/userContent.css")
    with open(prof / "user.js", "a") as f:
        f.write(f'\nuser_pref("marionette.port", {port});\n')
        f.write('user_pref("ui.systemUsesDarkTheme", 1);\n')
        f.write('user_pref("remote.prefs.recommended", false);\n')

    proc, s = launch_browser(ff_bin, prof, port)
    try:
        res = send_cmd(
            s,
            3,
            "WebDriver:ExecuteAsyncScript",
            {
                "script": """
                  const done = arguments[arguments.length - 1];
                  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
                  const { PraxisTabGroups } = ChromeUtils.importESModule("resource://praxis/PraxisTabGroups.sys.mjs");
                  const Rules = ChromeUtils.importESModule("resource://praxis/praxis-rules.mjs");
                  const now = 1700000000000;
                  if (Rules.extractHost("https://A6API.CC/#/market") !== "a6api.cc") throw new Error("extractHost");
                  if (!Rules.matchesSinglePattern("https://sub.notion.so/p", "*.notion.so")) throw new Error("matchesSinglePattern");
                  if (!Rules.matchesAnyPattern("https://www.notion.so/page", ["*.notion.so"])) throw new Error("matchesAnyPattern");
                  if (!Rules.shouldDiscardTab({ id: 1, hidden: true, url: "https://example.com", active: false, pinned: false }, { idleMinutes: 5 }, now, 0).discard) throw new Error("idle tab with lastActiveMs=0 must discard");
                  if (Rules.shouldDiscardTab({ id: 1, hidden: true, url: "https://notion.so/work", active: false, pinned: false }, { idleMinutes: 5, whitelist: ["notion.so"] }, now, 0).discard) throw new Error("whitelisted must not discard");
                  if (Rules.shouldDiscardTab({ id: 1, hidden: true, url: "https://example.com", active: false, pinned: false, splitViewId: "sv1" }, { idleMinutes: 5 }, now, 0, { activeSplitViewIds: new Set(["sv1"]) }).discard) throw new Error("active split view must not discard");
                  const rect = sel => {
                    const e = document.querySelector(sel);
                    if (!e) return null;
                    const r = e.getBoundingClientRect();
                    return { x: Math.round(r.x), y: Math.round(r.y), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height), cy: Math.round(r.y + r.height / 2) };
                  };
                  (async () => {
                   try {
                    await PraxisTabGroups.ensureInitialized();
                    const legacyExt = await AddonManager.getAddonByID("tab-groups-engine@praxis-browser.local");
                    const notionExt = await AddonManager.getAddonByID("notion-guardian@praxis-browser.local");
                    const bridgeExt = await AddonManager.getAddonByID("praxis-agent-bridge@praxis-browser.local");
                    const rightPane = Boolean(document.getElementById("praxis-right-pane"));

                    SidebarController.hide();
                    const btnClosed = rect("#sidebar-button");
                    const tbClosed = rect("#navigator-toolbox");
                    const backClosed = rect("#back-button");
                    const urlClosed = rect("#urlbar");
                    const picker = rect(".searchmode-switcher, #urlbar-searchmode-switcher");
                    const menubar = rect("#toolbar-menubar");

                    await SidebarController.show(PraxisTabGroups.sidebarCommandId);
                    await new Promise(r => setTimeout(r, 400));
                    const sidebarSrc = SidebarController.browser?.currentURI?.spec || "";
                    const btnOpen = rect("#sidebar-button");
                    const sbOpen = rect("#sidebar-box");
                    const tbOpen = rect("#navigator-toolbox");
                    const sp = document.getElementById("sidebar-splitter");
                    const spRect = rect("#sidebar-splitter");
                    sp.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: spRect.x + 2, clientY: 300 }));
                    window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, button: 0, clientX: spRect.x + 102, clientY: 300 }));
                    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: spRect.x + 102, clientY: 300 }));
                    const sbDragged = rect("#sidebar-box");

                    const tExtra = gBrowser.addTab("about:blank", {
                      inBackground: true,
                      forceNotRemote: true,
                      skipAnimation: true,
                      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
                    });
                    const navBg = getComputedStyle(document.getElementById("nav-bar")).backgroundColor;
                    const activeTabBg = getComputedStyle(document.querySelector(".tabbrowser-tab[selected]")).backgroundColor;
                    const activeTabBgImg = getComputedStyle(document.querySelector(".tabbrowser-tab[selected] .tab-background")).backgroundImage;
                    const inactiveTabBg = getComputedStyle(document.querySelector(".tabbrowser-tab:not([selected])")).backgroundColor;
                    const sbBg = getComputedStyle(document.getElementById("sidebar-box")).backgroundColor;
                    const sbShadow = getComputedStyle(document.getElementById("sidebar-box")).boxShadow;
                    const bc = document.querySelector(".browserContainer");
                    const bcRadius = bc ? getComputedStyle(bc).borderTopLeftRadius : "0px";
                    const savedWidthPref = Services.prefs.prefHasUserValue("praxis.sidebar.width")
                      ? Services.prefs.getIntPref("praxis.sidebar.width")
                      : null;

                    // Test Multi-Select visibility in Top Tab Bar AND Sidebar!
                    gBrowser.addToMultiSelectedTabs(gBrowser.tabs[0]);
                    gBrowser.addToMultiSelectedTabs(tExtra);
                    await new Promise(r => setTimeout(r, 120));
                    const msBg = getComputedStyle(tExtra).backgroundColor;
                    const msShadow = getComputedStyle(tExtra).boxShadow;
                    const sbCw = SidebarController.browser?.contentWindow;
                    const sbMultiCount = sbCw?.document?.querySelectorAll(".tab-row.multiselected")?.length || 0;
                    const sbSelPill = sbCw?.document?.getElementById("selection-pill")?.textContent || "";
                    gBrowser.clearMultiSelectedTabs();

                    // Verify Fullscreen cleanly hides fixed sidebar-button & traffic lights
                    document.documentElement.setAttribute("inFullscreen", "true");
                    const btnInFullscreen = getComputedStyle(document.getElementById("sidebar-button")).display;
                    document.documentElement.removeAttribute("inFullscreen");

                    // Verify Customize Toolbar Mode keeps #navigator-toolbox visible and Overflow Menu unclipped
                    gCustomizeMode.setTab(gBrowser.selectedTab);
                    for (let i = 0; i < 20; i++) {
                      if (document.documentElement.hasAttribute("customizing")) break;
                      await new Promise(r => setTimeout(r, 100));
                    }
                    await new Promise(r => setTimeout(r, 200));
                    const custActive = document.documentElement.hasAttribute("customizing");
                    const custToolbox = rect("#navigator-toolbox");
                    const custPalette = rect("#customization-palette-container");
                    const custPanel = rect("#customization-panel-container");
                    const custBack = rect("#back-button");

                    done({
                      platform: AppConstants.platform,
                      winW: window.innerWidth,
                      winH: window.innerHeight,
                      rightPane,
                      legacyRetrofitGone: legacyExt === null,
                      notionActive: Boolean(notionExt?.isActive),
                      bridgeActive: Boolean(bridgeExt?.isActive),
                      sidebarSrc,
                      msBg,
                      msShadow,
                      sbMultiCount,
                      sbSelPill,
                      btnClosed,
                      btnOpen,
                      tbClosed,
                      tbOpen,
                      sbOpen,
                      sbDragged,
                      savedWidthPref,
                      btnInFullscreen,
                      custActive,
                      custToolbox,
                      custPalette,
                      custPanel,
                      custBack,
                      backClosed,
                      urlClosed,
                      picker,
                      menubar,
                      navBg,
                      activeTabBg,
                      activeTabBgImg,
                      inactiveTabBg,
                      sbBg,
                      sbShadow,
                      bcRadius
                    });
                   } catch (e) {
                    done({ scriptError: String(e), stack: e.stack });
                   }
                  })();
                """,
                "args": [],
            },
        )["value"]

        res["toolboxParentAfterExit"] = send_cmd(
            s,
            4,
            "WebDriver:ExecuteAsyncScript",
            {
                "script": """
                  const done = arguments[arguments.length - 1];
                  (async () => {
                    try { gCustomizeMode.exit(); } catch (e) {}
                    for (let i = 0; i < 30; i++) {
                      if (!document.documentElement.hasAttribute("customizing")) break;
                      await new Promise(r => setTimeout(r, 100));
                    }
                    document.getElementById('navigator-toolbox')?.dispatchEvent(new CustomEvent('aftercustomization'));
                    await new Promise(r => setTimeout(r, 150));
                    done(document.getElementById('navigator-toolbox')?.parentElement?.id || null);
                  })();
                """,
                "args": [],
            },
        )["value"]

        sv_res = send_cmd(
            s,
            5,
            "WebDriver:ExecuteAsyncScript",
            {
                "script": """
                  const done = arguments[arguments.length - 1];
                  (async () => {
                    try {
                      let svWrapperBg = null, svWrapperRadius = null, nonSplitActiveBg = null;
                      let svWrapperWidth = 0, singleTabWidth = 0, svPanelOverflow = null, svZoomAfter = 1;
                      const tab0 = gBrowser.tabs[0];
                      const t2 = gBrowser.addTab("https://example.com/", { inBackground: true, skipAnimation: true, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
                      const t3 = gBrowser.addTab("about:blank", { inBackground: true, skipAnimation: true, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
                      await new Promise(r => setTimeout(r, 400));
                      if (typeof gBrowser.addTabSplitView === "function") {
                        const sv = gBrowser.addTabSplitView([tab0, t2]);
                        await new Promise(r => setTimeout(r, 300));
                        const wrap = tab0.closest("tab-split-view-wrapper");
                        if (wrap) {
                          svWrapperBg = getComputedStyle(wrap).backgroundColor;
                          svWrapperRadius = getComputedStyle(wrap).borderTopLeftRadius;
                          svWrapperWidth = Math.round(wrap.getBoundingClientRect().width);
                          singleTabWidth = Math.round(t3.getBoundingClientRect().width);
                        }
                        // Click mousedown on right Split View panel -> must focus t2 -> reduce zoom!
                        const p2 = document.getElementById(t2.linkedPanel);
                        svPanelOverflow = p2 ? getComputedStyle(p2).overflow : null;
                        p2?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
                        await new Promise(r => setTimeout(r, 100));
                        FullZoom.reduce();
                        svZoomAfter = ZoomManager.getZoomForBrowser(t2.linkedBrowser);

                        t3.click();
                        await new Promise(r => setTimeout(r, 200));
                        nonSplitActiveBg = getComputedStyle(t3).backgroundColor;
                        sv?.unsplitTabs?.();
                        await new Promise(r => setTimeout(r, 200));
                      }
                      gBrowser.selectedTab = gBrowser.tabs[0];
                      await new Promise(r => setTimeout(r, 100));
                      const countBeforeClose = gBrowser.tabs.length;
                      const w3BeforeClose = Math.round(gBrowser.tabs[0].getBoundingClientRect().width);
                      gBrowser.removeTab(t3, { animate: true, byMouse: true });
                      await new Promise(r => setTimeout(r, 450));
                      const countAfterClose = gBrowser.tabs.length;
                      const w2AfterClose = Math.round(gBrowser.tabs[0].getBoundingClientRect().width);
                      done({
                        svWrapperBg, svWrapperRadius, svWrapperWidth, singleTabWidth,
                        svPanelOverflow, svZoomAfter, nonSplitActiveBg,
                        countBeforeClose, countAfterClose, w3BeforeClose, w2AfterClose
                      });
                    } catch (e) {
                      done({ scriptError: String(e) });
                    }
                  })();
                """,
                "args": [],
            },
        )["value"]
        res.update(sv_res)
        print(json.dumps(res, indent=2))

        assert res["rightPane"], "Missing #praxis-right-pane"
        assert res["legacyRetrofitGone"], "Legacy tab-groups-engine WebExtension retrofit still installed!"
        assert res["notionActive"] and res["bridgeActive"], f"Extensions inactive: notion={res['notionActive']} bridge={res['bridgeActive']}"
        assert res["sidebarSrc"] == "chrome://praxis/content/sidebar.html", f"Unexpected sidebar source: {res['sidebarSrc']}"
        assert res["msBg"] != res["inactiveTabBg"] or res["msShadow"] != "none", f"Multi-selected tab invisible: bg={res['msBg']} shadow={res['msShadow']}"
        assert res["sbMultiCount"] >= 2 and "2 selected" in res["sbSelPill"], f"Sidebar did not mirror multi-select: count={res['sbMultiCount']} pill={res['sbSelPill']}"
        assert res["btnClosed"] and res["btnClosed"]["w"] > 0, "Sidebar button missing"
        assert res["btnClosed"]["x"] == res["btnOpen"]["x"] and res["btnClosed"]["y"] == res["btnOpen"]["y"], "Sidebar button jumped"
        assert res["sbOpen"]["y"] == 0 and res["sbOpen"]["h"] == res["winH"], "Sidebar not full height"
        assert res["sbDragged"]["w"] >= res["sbOpen"]["w"] + 80, "Drag resize failed"
        assert res["savedWidthPref"] == res["sbDragged"]["w"], f"Sidebar width not persisted: {res['savedWidthPref']}"
        assert res["btnInFullscreen"] == "none", f"Sidebar button leaked in fullscreen: {res['btnInFullscreen']}"
        assert res["tbClosed"]["x"] == 0, "Left gap after sidebar close"
        assert abs(res["urlClosed"]["cy"] - res["backClosed"]["cy"]) <= 3, "URL bar vertically misaligned"
        assert res["picker"] and res["picker"]["w"] > 0, f"Search engine picker hidden: {res['picker']}"
        assert res["sbShadow"] == "none", f"Sidebar shadow present: {res['sbShadow']}"
        assert res["bcRadius"] == "0px", f"Corner curve present: {res['bcRadius']}"
        for name in ("navBg", "sbBg"):
            rgb = parse_rgb(res[name])
            assert rgb and abs(rgb[2] - rgb[0]) <= 4, f"Purple tint detected in {name}: {res[name]}"
        assert res["custActive"], "Customize Mode failed to activate"
        assert res["custToolbox"] and res["custToolbox"]["w"] == res["winW"] and res["custToolbox"]["h"] > 0, f"Customize Mode toolbox hidden: {res['custToolbox']}"
        assert res["custPalette"] and res["custPalette"]["w"] >= 500, f"Customize Mode palette crushed: {res['custPalette']}"
        assert res["custPanel"] and res["custPanel"]["r"] <= res["winW"], f"Customize Mode Overflow Menu clipped: {res['custPanel']}"
        if is_mac:
            assert res["custBack"] and res["custBack"]["x"] >= 110, f"Customize Mode nav-bar overlapped traffic lights: {res['custBack']}"
        assert res["toolboxParentAfterExit"] == "praxis-right-pane", f"Toolbox not restored: {res['toolboxParentAfterExit']}"
        if not is_mac:
            assert res["menubar"] and res["menubar"]["h"] >= 24, f"Linux menubar missing: {res['menubar']}"
        assert res["activeTabBg"] == res["navBg"], f"Active tab does not merge with toolbar: {res['activeTabBg']} != {res['navBg']}"
        assert res["activeTabBgImg"] == "none", f"Active tab gradient leaked: {res['activeTabBgImg']}"
        assert res["inactiveTabBg"] != res["activeTabBg"], f"Inactive tab same color as active tab: {res['inactiveTabBg']}"
        if res["svWrapperBg"]:
            sv_rgb = parse_rgb(res["svWrapperBg"])
            assert sv_rgb and abs(sv_rgb[2] - sv_rgb[0]) <= 4, f"Purple tint on split-view wrapper: {res['svWrapperBg']}"
            assert res["svWrapperRadius"] == "0px", f"Pill top radius on split-view wrapper: {res['svWrapperRadius']}"
            assert res["svWrapperWidth"] >= res["singleTabWidth"] * 1.5, f"Split View tabs crushed in Tab Bar: sv={res['svWrapperWidth']} single={res['singleTabWidth']}"
            assert res["svPanelOverflow"] == "clip", f"Split View panel not clipped: {res['svPanelOverflow']}"
            assert res["svZoomAfter"] < 1.0, f"Split View right-panel zoom failed: {res['svZoomAfter']}"
            assert res["nonSplitActiveBg"] == res["navBg"], f"Non-split tab not highlighted when Split View exists: {res['nonSplitActiveBg']}"
        assert res["countAfterClose"] == res["countBeforeClose"] - 1, f"Closing tab stuck: {res['countBeforeClose']} -> {res['countAfterClose']}"
        assert res["w2AfterClose"] >= res["w3BeforeClose"] + 70, f"Tab-close left blank gap: {res['w3BeforeClose']} -> {res['w2AfterClose']}"

        # 19. Verify New Tab / Home Firefox logo is centered above the search bar (even with sidebar open)
        send_cmd(
            s,
            6,
            "WebDriver:ExecuteScript",
            {
                "script": "gBrowser.selectedTab = gBrowser.tabs[0]; try { ChromeUtils.importESModule('resource:///modules/AboutNewTab.sys.mjs').AboutNewTab.onBrowserReady(); } catch (e) {} if (!document.getElementById('sidebar-box')?.getAttribute('checked')) document.getElementById('sidebar-button')?.click();",
                "args": [],
            },
        )
        time.sleep(0.5)
        send_cmd(s, 7, "Marionette:SetContext", {"value": "content"})
        handles = send_cmd(s, 75, "WebDriver:GetWindowHandles", {})
        send_cmd(s, 76, "WebDriver:SwitchToWindow", {"handle": handles[0], "focus": False})
        send_cmd(s, 8, "WebDriver:Navigate", {"url": "about:home"})
        time.sleep(1.5)
        nt_res = send_cmd(
            s,
            9,
            "WebDriver:ExecuteScript",
            {
                "script": """
                  const wrap = document.querySelector(".logo-and-wordmark");
                  const logo = document.querySelector(".logo-and-wordmark .logo, .logo");
                  const word = document.querySelector(".logo-and-wordmark .wordmark");
                  const search = document.querySelector(".search-wrapper .search-handoff-button, .search-wrapper input, .search-wrapper");
                  const lr = logo?.getBoundingClientRect();
                  const wr = word && getComputedStyle(word).display !== "none" ? word.getBoundingClientRect() : null;
                  const sr = search?.getBoundingClientRect();
                  const left = lr ? lr.x : null;
                  const right = wr ? wr.right : lr?.right;
                  return {
                    newTabLogoJc: wrap ? getComputedStyle(wrap).justifyContent : null,
                    newTabLogoCx: left != null && right != null ? Math.round((left + right) / 2) : null,
                    newTabSearchCx: sr ? Math.round(sr.x + sr.width / 2) : null
                  };
                """,
                "args": [],
            },
        )["value"]
        res.update(nt_res)
        assert res["newTabLogoJc"] == "center", f"New Tab logo not centered: {res['newTabLogoJc']}"
        assert res["newTabLogoCx"] is not None and res["newTabSearchCx"] is not None, f"New Tab logo/search missing: {nt_res}"
        assert abs(res["newTabLogoCx"] - res["newTabSearchCx"]) <= 2, f"New Tab logo off-center: {nt_res}"

        # Visual Screenshot Captures & Sidebar/Options/Light-Mode Audit (Dark Mode + Light Mode)
        if shots_dir:
            send_cmd(s, 100, "Marionette:SetContext", {"value": "chrome"})
            send_cmd(
                s,
                101,
                "WebDriver:ExecuteAsyncScript",
                {
                    "script": """
                      const done = arguments[arguments.length - 1];
                      const { PraxisTabGroups } = ChromeUtils.importESModule("resource://praxis/PraxisTabGroups.sys.mjs");
                      (async () => {
                        if (!document.getElementById("sidebar-box")?.getAttribute("checked")) {
                          await SidebarController.show(PraxisTabGroups.sidebarCommandId);
                        }
                        const p = Services.scriptSecurityManager.getSystemPrincipal();
                        const s1 = gBrowser.addTab("https://example.com/", { inBackground: false, skipAnimation: true, triggeringPrincipal: p });
                        const s2 = gBrowser.addTab("about:robots", { inBackground: true, skipAnimation: true, triggeringPrincipal: p });
                        const m1 = gBrowser.addTab("about:support", { inBackground: true, skipAnimation: true, triggeringPrincipal: p });
                        await new Promise(r => setTimeout(r, 800));
                        let sv = null;
                        if (typeof gBrowser.addTabSplitView === "function") {
                          sv = gBrowser.addTabSplitView([s1, s2]);
                          await new Promise(r => setTimeout(r, 350));
                        }
                        gBrowser.addToMultiSelectedTabs(gBrowser.tabs[0]);
                        gBrowser.addToMultiSelectedTabs(m1);
                        await new Promise(r => setTimeout(r, 250));
                        done({ ctxItem: Boolean(document.getElementById("praxis-context-tab-group") || document.querySelector("[id^='praxis-']")), ok: true });
                      })();
                    """,
                    "args": [],
                },
            )
            save_shot(s, shots_dir, 102, "qa_dark_multiselect_splitview.png")

            # Bookmarks view
            send_cmd(
                s,
                103,
                "WebDriver:ExecuteAsyncScript",
                {
                    "script": """
                      const done = arguments[arguments.length - 1];
                      (async () => {
                        const doc = SidebarController.browser?.contentWindow?.document;
                        const btn = Array.from(doc?.querySelectorAll("button") || []).find(b => /bookmarks/i.test(b.textContent || b.title || b.dataset?.view || ""));
                        btn?.click();
                        await new Promise(r => setTimeout(r, 350));
                        done(Boolean(btn));
                      })();
                    """,
                    "args": [],
                },
            )
            save_shot(s, shots_dir, 104, "qa_dark_bookmarks.png")

            # History view
            send_cmd(
                s,
                105,
                "WebDriver:ExecuteAsyncScript",
                {
                    "script": """
                      const done = arguments[arguments.length - 1];
                      (async () => {
                        const doc = SidebarController.browser?.contentWindow?.document;
                        const btn = Array.from(doc?.querySelectorAll("button") || []).find(b => /history/i.test(b.textContent || b.title || b.dataset?.view || ""));
                        btn?.click();
                        await new Promise(r => setTimeout(r, 350));
                        done(Boolean(btn));
                      })();
                    """,
                    "args": [],
                },
            )
            save_shot(s, shots_dir, 106, "qa_dark_history.png")

            # Options page
            send_cmd(
                s,
                107,
                "WebDriver:ExecuteAsyncScript",
                {
                    "script": """
                      const done = arguments[arguments.length - 1];
                      (async () => {
                        const p = Services.scriptSecurityManager.getSystemPrincipal();
                        const opt = gBrowser.addTab("chrome://praxis/content/options.html", { inBackground: false, skipAnimation: true, triggeringPrincipal: p });
                        gBrowser.selectedTab = opt;
                        await new Promise(r => setTimeout(r, 450));
                        const doc = SidebarController.browser?.contentWindow?.document;
                        const backBtn = doc?.getElementById("subview-back") || Array.from(doc?.querySelectorAll("button") || []).find(b => /tab groups/i.test(b.textContent || ""));
                        backBtn?.click();
                        await new Promise(r => setTimeout(r, 250));
                        done(Boolean(backBtn));
                      })();
                    """,
                    "args": [],
                },
            )
            save_shot(s, shots_dir, 108, "qa_dark_options.png")

            # Light Mode check & screenshot
            send_cmd(
                s,
                109,
                "WebDriver:ExecuteAsyncScript",
                {
                    "script": """
                      const done = arguments[arguments.length - 1];
                      (async () => {
                        Services.prefs.setIntPref("ui.systemUsesDarkTheme", 0);
                        gBrowser.selectedTab = gBrowser.tabs[0];
                        await new Promise(r => setTimeout(r, 450));
                        const navBg = getComputedStyle(document.getElementById("nav-bar")).backgroundColor;
                        const activeTabBg = getComputedStyle(document.querySelector(".tabbrowser-tab[selected]")).backgroundColor;
                        const tabBorder = getComputedStyle(document.querySelector(".tabbrowser-tab[selected]")).borderTopColor;
                        done({ navBg, activeTabBg, tabBorder });
                      })();
                    """,
                    "args": [],
                },
            )
            save_shot(s, shots_dir, 110, "qa_light_ui.png")
            send_cmd(
                s,
                111,
                "WebDriver:ExecuteScript",
                {
                    "script": """
                      Services.prefs.setIntPref("ui.systemUsesDarkTheme", 1);
                      gBrowser.clearMultiSelectedTabs();
                      for (const t of [...gBrowser.tabs].slice(1)) {
                        try { t.splitview?.unsplitTabs?.(); } catch {}
                        try { gBrowser.removeTab(t, { animate: false }); } catch {}
                      }
                    """,
                    "args": [],
                },
            )

        # 20-25. Multi-window Core Tab Groups + Workspace Isolation + A6API Full-Restart Persistence!
        send_cmd(s, 10, "Marionette:SetContext", {"value": "chrome"})
        mw_res = send_cmd(
            s,
            11,
            "WebDriver:ExecuteAsyncScript",
            {
                "script": """
                  const done = arguments[arguments.length - 1];
                  const { PraxisTabGroups } = ChromeUtils.importESModule("resource://praxis/PraxisTabGroups.sys.mjs");
                  (async () => {
                    try {
                      await PraxisTabGroups.ensureInitialized();
                      const win1 = window;
                      const win2 = OpenBrowserWindow();
                      await new Promise(resolve => {
                        const obs = (subject, topic) => {
                          if (subject === win2) {
                            Services.obs.removeObserver(obs, "browser-delayed-startup-finished");
                            resolve();
                          }
                        };
                        Services.obs.addObserver(obs, "browser-delayed-startup-finished");
                      });
                      await new Promise(r => setTimeout(r, 400));

                      const princ = Services.scriptSecurityManager.getSystemPrincipal();
                      let TabStateFlusher = null;
                      try { TabStateFlusher = ChromeUtils.importESModule("resource://gre/modules/sessionstore/TabStateFlusher.sys.mjs").TabStateFlusher; } catch {}
                      const u1 = win1.gBrowser.addTab("about:robots", { inBackground: false, skipAnimation: true, triggeringPrincipal: princ });
                      const g = PraxisTabGroups.createGroup("A6API");
                      const a1 = win1.gBrowser.addTab("https://a6api.cc/#/console/dashboard", { inBackground: false, skipAnimation: true, triggeringPrincipal: princ });
                      const a2 = win1.gBrowser.addTab("https://a6api.cc/#/market", { inBackground: false, skipAnimation: true, triggeringPrincipal: princ });
                      await new Promise(r => setTimeout(r, 1500));
                      if (TabStateFlusher) await TabStateFlusher.flushWindow(win1);
                      await PraxisTabGroups.moveTabsToGroup(win1, [a1, a2], g.id);
                      await PraxisTabGroups.switchToGroup(win1, g.id);
                      await new Promise(r => setTimeout(r, 250));

                      // Strict Workspace Isolation: when A6API is active in win1, u1 MUST be hidden!
                      const u1HiddenDuringGroup = u1.hidden;
                      const a1VisibleDuringGroup = !a1.hidden;

                      // Activate A6API in win2 -> win1 reverts to Ungrouped (a1/a2 move cleanly to win2)
                      await PraxisTabGroups.switchToGroup(win2, g.id);
                      await new Promise(r => setTimeout(r, 250));
                      const win1ActiveAfter = PraxisTabGroups.getActiveGroupId(win1);
                      const win2ActiveAfter = PraxisTabGroups.getActiveGroupId(win2);
                      const liveInWin2 = PraxisTabGroups.getGroupLiveTabs(g.id).filter(x => x.win === win2).length;
                      const liveInWin1 = PraxisTabGroups.getGroupLiveTabs(g.id).filter(x => x.win === win1).length;
                      const u1VisibleAgain = !u1.hidden;

                      // Switch win2 back to Ungrouped -> A6API tabs MUST be hidden, NOT mixed!
                      const w2Ungrouped = win2.gBrowser.tabs[0];
                      await PraxisTabGroups.switchToGroup(win2, null);
                      await new Promise(r => setTimeout(r, 200));
                      const a6TabsHiddenInWin2Ungrouped = PraxisTabGroups.getGroupLiveTabs(g.id).every(x => x.tab.hidden);

                      // Re-open A6API in win2 and flush SessionStore so restart test preserves active A6API + URLs!
                      await PraxisTabGroups.switchToGroup(win2, g.id);
                      if (TabStateFlusher) {
                        await TabStateFlusher.flushWindow(win1);
                        await TabStateFlusher.flushWindow(win2);
                      }
                      await PraxisTabGroups.flushNow(true);
                      await new Promise(r => setTimeout(r, 350));

                      done({
                        gid: g.id,
                        u1HiddenDuringGroup,
                        a1VisibleDuringGroup,
                        win1ActiveAfter,
                        win2ActiveAfter,
                        liveInWin2,
                        liveInWin1,
                        u1VisibleAgain,
                        a6TabsHiddenInWin2Ungrouped
                      });
                    } catch (e) {
                      done({ scriptError: String(e), stack: e.stack });
                    }
                  })();
                """,
                "args": [],
            },
        )["value"]
        assert "scriptError" not in mw_res, f"Core multi-window error: {mw_res}"
        print("CORE_MW_QA:", json.dumps(mw_res, indent=2))
        assert mw_res["u1HiddenDuringGroup"] is True and mw_res["a1VisibleDuringGroup"] is True, f"Workspace leaked ungrouped & group tabs together: {mw_res}"
        assert mw_res["win1ActiveAfter"] is None and mw_res["win2ActiveAfter"] == mw_res["gid"], f"Single-active-window failed: {mw_res}"
        assert mw_res["liveInWin2"] == 2 and mw_res["liveInWin1"] == 0, f"Group split across windows: {mw_res}"
        assert mw_res["u1VisibleAgain"] is True, f"Ungrouped tab did not restore visibility: {mw_res}"
        assert mw_res["a6TabsHiddenInWin2Ungrouped"] is True, f"Group tabs stayed visible in Ungrouped workspace: {mw_res}"

        # 26. ACTUAL FULL RESTART TEST: Quit cleanly and relaunch on the SAME profile!
        send_cmd(
            s,
            12,
            "WebDriver:ExecuteScript",
            {"script": "Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);", "args": []},
        )
        s.close()
        proc.wait(timeout=20)
        time.sleep(1.5)

        proc, s = launch_browser(ff_bin, prof, port)
        restart_res = send_cmd(
            s,
            13,
            "WebDriver:ExecuteAsyncScript",
            {
                "script": """
                  const [gid, done] = [arguments[0], arguments[arguments.length - 1]];
                  const { PraxisTabGroups } = ChromeUtils.importESModule("resource://praxis/PraxisTabGroups.sys.mjs");
                  (async () => {
                    try {
                      await PraxisTabGroups.ensureInitialized();
                      await new Promise(r => setTimeout(r, 400));
                      const a6Group = PraxisTabGroups.groups.find(g => g.id === gid);
                      const live = PraxisTabGroups.getGroupLiveTabs(gid);
                      const liveUrls = live.map(x => PraxisTabGroups.getTabUrl(x.tab)).sort();
                      let ungroupedA6Count = 0;
                      let mixedWinCount = 0;
                      for (const w of PraxisTabGroups.getAllOpenWindows()) {
                        const visibleGids = new Set();
                        for (const t of w.gBrowser.tabs) {
                          if (!t.hidden && !t.pinned) visibleGids.add(PraxisTabGroups.getTabGroupId(t) || "__UNGROUPED__");
                          if (!PraxisTabGroups.getTabGroupId(t) && PraxisTabGroups.getTabUrl(t).includes("a6api.cc")) {
                            ungroupedA6Count++;
                          }
                        }
                        if (visibleGids.size > 1) mixedWinCount++;
                      }
                      done({
                        groupName: a6Group?.name,
                        liveCount: live.length,
                        liveUrls,
                        ungroupedA6Count,
                        mixedWinCount
                      });
                    } catch (e) {
                      done({ scriptError: String(e), stack: e.stack });
                    }
                  })();
                """,
                "args": [mw_res["gid"]],
            },
        )["value"]
        print("RESTART_QA:", json.dumps(restart_res, indent=2))
        assert "scriptError" not in restart_res, f"Restart QA error: {restart_res}"
        assert restart_res["groupName"] == "A6API" and restart_res["liveCount"] == 2, f"A6API group lost tabs after restart: {restart_res}"
        assert all("a6api.cc" in u for u in restart_res["liveUrls"]), f"A6API URLs did not persist across restart: {restart_res}"
        assert restart_res["ungroupedA6Count"] == 0, f"A6API tabs leaked into Ungrouped after restart: {restart_res}"
        assert restart_res["mixedWinCount"] == 0, f"Grouped & Ungrouped tabs mixed in same window after restart: {restart_res}"

        print(f"QA_AUDIT_ALL_PASSED ({res['platform']})!")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        shutil.rmtree(prof, ignore_errors=True)


if __name__ == "__main__":
    main()
