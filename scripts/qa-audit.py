#!/usr/bin/env python3
"""Automated 10-point cross-platform UI & Theme QA Audit for Praxis Browser.

Runs against the real installed Firefox binary (macOS or Linux) via Marionette
chrome context using an isolated temp profile. Proves zero purple tint, search
engine picker visibility, fixed-spot sidebar toggle, full-height sidebar,
drag-resize, clean 0px collapse, URL bar alignment, and active extensions.
"""

import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path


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


def main() -> None:
    is_mac = platform.system() == "Darwin"
    if is_mac:
        ff_bin = "/Applications/Praxis Browser.app/Contents/MacOS/firefox"
        res_dir = Path("/Applications/Praxis Browser.app/Contents/Resources/praxis")
    else:
        ff_bin = shutil.which("firefox") or "/usr/bin/firefox"
        res_dir = Path.home() / ".local/share/praxis-browser"

    port = 2860 if is_mac else 2861
    prof = Path(f"/tmp/praxis-browser-qa-{int(time.time())}")
    (prof / "chrome").mkdir(parents=True)
    shutil.copy(res_dir / "config/user.js", prof / "user.js")
    shutil.copy(res_dir / "ui/userChrome.css", prof / "chrome/userChrome.css")
    shutil.copy(res_dir / "ui/userContent.css", prof / "chrome/userContent.css")
    with open(prof / "user.js", "a") as f:
        f.write(f'\nuser_pref("marionette.port", {port});\n')
        f.write('user_pref("ui.systemUsesDarkTheme", 1);\n')
        f.write('user_pref("remote.prefs.recommended", false);\n')

    env = os.environ.copy()
    env["MOZ_REMOTE_ALLOW_SYSTEM_ACCESS"] = "1"
    proc = subprocess.Popen(
        [ff_bin, "-profile", str(prof), "--marionette", "--headless", "--no-remote"],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        s = None
        for _ in range(45):
            try:
                s = socket.create_connection(("127.0.0.1", port), timeout=20)
                break
            except Exception:
                time.sleep(0.3)
        assert s, "Marionette did not start"
        recv_packet(s)
        send_cmd(s, 1, "WebDriver:NewSession", {})
        send_cmd(s, 2, "Marionette:SetContext", {"value": "chrome"})
        time.sleep(1.0)

        res = send_cmd(
            s,
            3,
            "WebDriver:ExecuteAsyncScript",
            {
                "script": """
                  const done = arguments[arguments.length - 1];
                  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
                  const rect = sel => {
                    const e = document.querySelector(sel);
                    if (!e) return null;
                    const r = e.getBoundingClientRect();
                    return { x: Math.round(r.x), y: Math.round(r.y), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height), cy: Math.round(r.y + r.height / 2) };
                  };
                  (async () => {
                   try {
                    const a1 = await AddonManager.getAddonByID("tab-groups-engine@praxis-browser.local");
                    const a2 = await AddonManager.getAddonByID("notion-guardian@praxis-browser.local");
                    const rightPane = Boolean(document.getElementById("praxis-right-pane"));

                    SidebarController.hide();
                    const btnClosed = rect("#sidebar-button");
                    const tbClosed = rect("#navigator-toolbox");
                    const backClosed = rect("#back-button");
                    const urlClosed = rect("#urlbar");
                    const picker = rect(".searchmode-switcher, #urlbar-searchmode-switcher");
                    const menubar = rect("#toolbar-menubar");

                    SidebarController.show("viewBookmarksSidebar");
                    const btnOpen = rect("#sidebar-button");
                    const sbOpen = rect("#sidebar-box");
                    const tbOpen = rect("#navigator-toolbox");
                    const sp = document.getElementById("sidebar-splitter");
                    const spRect = rect("#sidebar-splitter");
                    sp.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: spRect.x + 2, clientY: 300 }));
                    window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, button: 0, clientX: spRect.x + 102, clientY: 300 }));
                    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: spRect.x + 102, clientY: 300 }));
                    const sbDragged = rect("#sidebar-box");

                    gBrowser.addTab("about:blank", {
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
                      ext1: Boolean(a1?.isActive),
                      ext2: Boolean(a2?.isActive),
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
            "WebDriver:ExecuteScript",
            {
                "script": "try { gCustomizeMode.exit(); } catch (e) {} document.getElementById('navigator-toolbox')?.dispatchEvent(new CustomEvent('aftercustomization')); return document.getElementById('navigator-toolbox')?.parentElement?.id || null;",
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
                      const t2 = gBrowser.addTab("about:blank", { inBackground: true, skipAnimation: true, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
                      const t3 = gBrowser.addTab("about:blank", { inBackground: true, skipAnimation: true, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
                      await new Promise(r => setTimeout(r, 200));
                      if (typeof gBrowser.addTabSplitView === "function") {
                        const sv = gBrowser.addTabSplitView([gBrowser.tabs[0], t2]);
                        await new Promise(r => setTimeout(r, 200));
                        const wrap = gBrowser.tabs[0].closest("tab-split-view-wrapper");
                        if (wrap) {
                          svWrapperBg = getComputedStyle(wrap).backgroundColor;
                          svWrapperRadius = getComputedStyle(wrap).borderTopLeftRadius;
                        }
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
                      done({ svWrapperBg, svWrapperRadius, nonSplitActiveBg, countBeforeClose, countAfterClose, w3BeforeClose, w2AfterClose });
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
        assert res["ext1"] and res["ext2"], f"Extensions inactive: {res['ext1']}, {res['ext2']}"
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
        assert res["custToolbox"] and res["custToolbox"]["w"] == res["winW"] and res["custToolbox"]["h"] > 0, f"Customize Mode toolbox hidden/wrong width: {res['custToolbox']}"
        assert res["custPalette"] and res["custPalette"]["w"] >= 500, f"Customize Mode palette crushed: {res['custPalette']}"
        assert res["custPanel"] and res["custPanel"]["r"] <= res["winW"], f"Customize Mode Overflow Menu clipped: {res['custPanel']}"
        if is_mac:
            assert res["custBack"] and res["custBack"]["x"] >= 110, f"Customize Mode nav-bar overlapped traffic lights: {res['custBack']}"
        assert res["toolboxParentAfterExit"] == "praxis-right-pane", f"Toolbox not restored to praxis-right-pane: {res['toolboxParentAfterExit']}"
        if not is_mac:
            assert res["menubar"] and res["menubar"]["h"] >= 24, f"Linux menubar missing: {res['menubar']}"
        assert res["activeTabBg"] == res["navBg"], f"Active tab does not merge with toolbar: {res['activeTabBg']} != {res['navBg']}"
        assert res["activeTabBgImg"] == "none", f"Active tab gradient leaked: {res['activeTabBgImg']}"
        assert res["inactiveTabBg"] != res["activeTabBg"], f"Inactive tab same color as active tab: {res['inactiveTabBg']}"
        if res["svWrapperBg"]:
            sv_rgb = parse_rgb(res["svWrapperBg"])
            assert sv_rgb and abs(sv_rgb[2] - sv_rgb[0]) <= 4, f"Purple tint on split-view wrapper: {res['svWrapperBg']}"
            assert res["svWrapperRadius"] == "0px", f"Pill top radius on split-view wrapper: {res['svWrapperRadius']}"
            assert res["nonSplitActiveBg"] == res["navBg"], f"Non-split tab not highlighted when Split View exists: {res['nonSplitActiveBg']}"
        assert res["countAfterClose"] == res["countBeforeClose"] - 1, f"Closing tab stuck in gBrowser.tabs: {res['countBeforeClose']} -> {res['countAfterClose']}"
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
        assert abs(res["newTabLogoCx"] - res["newTabSearchCx"]) <= 2, f"New Tab logo off-center: logo={res['newTabLogoCx']} search={res['newTabSearchCx']}"

        # 20-23. Multi-window profile-wide Tab Groups, Single-Active-Window safety,
        # zero auto-grouping of ungrouped tabs, and Safari window-close guard + preservation
        send_cmd(s, 10, "Marionette:SetContext", {"value": "chrome"})
        ext_sidebar_url = send_cmd(
            s,
            11,
            "WebDriver:ExecuteScript",
            {
                "script": "return WebExtensionPolicy.getByID('tab-groups-engine@praxis-browser.local')?.getURL('sidebar/sidebar.html') || null;",
                "args": [],
            },
        )["value"]
        assert ext_sidebar_url, "Could not resolve tab-groups-engine sidebar URL"

        send_cmd(s, 12, "Marionette:SetContext", {"value": "content"})
        send_cmd(s, 13, "WebDriver:Navigate", {"url": ext_sidebar_url})
        time.sleep(0.8)
        mw_part1 = send_cmd(
            s,
            14,
            "WebDriver:ExecuteAsyncScript",
            {
                "script": """
                  const done = arguments[arguments.length - 1];
                  (async () => {
                    let step = "init";
                    try {
                      step = "windows.create(win1/win2)";
                      const win1Obj = await browser.windows.create({ url: "https://example.net/" });
                      const win1Id = win1Obj.id;
                      const win2 = await browser.windows.create({ url: "https://example.org/" });
                      const win2Id = win2.id;
                      await new Promise(r => setTimeout(r, 800));

                      // Create a named Tab Group in win1 and put 2 real URL tabs into it
                      step = "CREATE_GROUP";
                      const createdGroup = await browser.runtime.sendMessage({ type: "CREATE_GROUP", name: "SafariSyncTest", windowId: win1Id });
                      const gid = createdGroup.group.id;
                      step = "tabs.create(grpTab)";
                      const grpTab = await browser.tabs.create({ windowId: win1Id, url: "https://example.com/", title: "Example Group Tab", active: false, discarded: true });
                      const grpTab2 = await browser.tabs.create({ windowId: win1Id, url: "https://example.com/2", title: "Example Group Tab 2", active: false, discarded: true });
                      step = "MOVE_TAB_TO_GROUP";
                      await browser.runtime.sendMessage({ type: "MOVE_TAB_TO_GROUP", tabId: grpTab.id, targetGroupId: gid, windowId: win1Id });
                      await browser.runtime.sendMessage({ type: "MOVE_TAB_TO_GROUP", tabId: grpTab2.id, targetGroupId: gid, windowId: win1Id });
                      step = "SWITCH_GROUP(win1)";
                      await browser.runtime.sendMessage({ type: "SWITCH_GROUP", groupId: gid, windowId: win1Id });
                      await new Promise(r => setTimeout(r, 300));

                      // Test 20: Both win1 and win2 see SafariSyncTest with its tabs
                      step = "GET_STATE(before)";
                      const st1Before = await browser.runtime.sendMessage({ type: "GET_STATE", windowId: win1Id });
                      const st2Before = await browser.runtime.sendMessage({ type: "GET_STATE", windowId: win2Id });
                      const g1Before = st1Before.groups.find(g => g.id === gid);
                      const g2Before = st2Before.groups.find(g => g.id === gid);

                      // Test 21: Activate SafariSyncTest in win2 -> ALL 2 tabs move to win2, win1 deactivates (0 group tabs in win1)!
                      step = "SWITCH_GROUP(win2)";
                      await browser.runtime.sendMessage({ type: "SWITCH_GROUP", groupId: gid, windowId: win2Id });
                      await new Promise(r => setTimeout(r, 400));
                      step = "GET_STATE(after)";
                      const st1After = await browser.runtime.sendMessage({ type: "GET_STATE", windowId: win1Id });
                      const st2After = await browser.runtime.sendMessage({ type: "GET_STATE", windowId: win2Id });
                      const g1After = st1After.groups.find(g => g.id === gid);
                      const g2After = st2After.groups.find(g => g.id === gid);
                      const win2GroupTabsInWin2 = (g2After?.tabs || []).filter(t => t.windowId === win2Id && !t.hidden).length;
                      const win1GroupTabsInWin1 = (g2After?.tabs || []).filter(t => t.windowId === win1Id).length;

                      // Test 24: Manually dragging/moving 1 tab from win2's group to win1 (ungrouped)
                      // MUST detach it from SafariSyncTest (never split a group across 2 windows!)
                      step = "tabs.move(tearOff)";
                      await browser.tabs.move(grpTab2.id, { windowId: win1Id, index: -1 });
                      await new Promise(r => setTimeout(r, 350));
                      const st1AfterMove = await browser.runtime.sendMessage({ type: "GET_STATE", windowId: win1Id });
                      const gAfterMove = st1AfterMove.groups.find(g => g.id === gid);
                      const movedTabBecameUngrouped = st1AfterMove.ungroupedTabs.some(t => t.id === grpTab2.id);
                      const groupStillSingleWindow = (gAfterMove?.tabs || []).every(t => t.windowId === win2Id) && (gAfterMove?.tabs?.length === 1);

                      // Test 22: Opening a new tab in win1 (which is viewing ungrouped Tabs) stays UNGROUPED
                      step = "tabs.create(newWin1Tab)";
                      const groupCountBefore = st1After.groups.length;
                      const newWin1Tab = await browser.tabs.create({ windowId: win1Id, url: "about:blank", active: false });
                      await new Promise(r => setTimeout(r, 250));
                      step = "GET_STATE(afterNewTab)";
                      const st1AfterNewTab = await browser.runtime.sendMessage({ type: "GET_STATE", windowId: win1Id });
                      const newTabInUngrouped = st1AfterNewTab.ungroupedTabs.some(t => t.id === newWin1Tab.id);
                      const newTabHijackedToGroup = st1AfterNewTab.groups.some(g => g.tabs.some(t => t.id === newWin1Tab.id));

                      done({
                        win1Id,
                        win2Id,
                        gid,
                        g1BeforeActive: g1Before?.activeInThisWindow,
                        g2BeforeTabCount: g2Before?.tabs?.length ?? 0,
                        g2BeforeOtherWin: g2Before?.activeInOtherWindow,
                        g1AfterActive: g1After?.activeInThisWindow,
                        g1AfterGroupId: st1After.activeGroupId,
                        g2AfterActive: g2After?.activeInThisWindow,
                        g2AfterGroupId: st2After.activeGroupId,
                        win2GroupTabsInWin2,
                        win1GroupTabsInWin1,
                        movedTabBecameUngrouped,
                        groupStillSingleWindow,
                        newTabInUngrouped,
                        newTabHijackedToGroup,
                        groupCountBefore
                      });
                    } catch (e) {
                      done({ scriptError: step + ": " + String(e) + " " + (e?.stack || "") });
                    }
                  })();
                """,
                "args": [],
            },
        )["value"]
        if "scriptError" in mw_part1:
            send_cmd(s, 99, "Marionette:SetContext", {"value": "chrome"})
            errs = send_cmd(s, 100, "WebDriver:ExecuteScript", {"script": "return Services.console.getMessageArray().slice(-15).map(m => m.message);", "args": []})["value"]
            print("CONSOLE_ERRORS:", json.dumps(errs, indent=2))
        assert "scriptError" not in mw_part1, f"Multi-window part1 error: {mw_part1.get('scriptError')}"

        # Check Safari window-close guard in chrome context on win2 (currently viewing SafariSyncTest with hidden example.org)
        send_cmd(s, 15, "Marionette:SetContext", {"value": "chrome"})
        hidden_count_group = send_cmd(
            s,
            16,
            "WebDriver:ExecuteScript",
            {
                "script": """
                  const wins = [...Services.wm.getEnumerator("navigator:browser")];
                  const w2 = wins.find(w => [...(w.gBrowser?.tabs || [])].some(t => (t.linkedBrowser?.currentURI?.spec || "").includes("example.org")));
                  return w2 && typeof w2._praxisCountHiddenUngroupedTabs === "function"
                    ? w2._praxisCountHiddenUngroupedTabs()
                    : -1;
                """,
                "args": [],
            },
        )["value"]

        # Switch win2 to ungrouped Tabs and check guard count == 0, then back to group and close win2
        send_cmd(s, 17, "Marionette:SetContext", {"value": "content"})
        send_cmd(
            s,
            18,
            "WebDriver:ExecuteAsyncScript",
            {
                "script": """
                  const [win2Id, done] = [arguments[0], arguments[arguments.length - 1]];
                  (async () => {
                    await browser.runtime.sendMessage({ type: "SWITCH_GROUP", groupId: null, windowId: win2Id });
                    await new Promise(r => setTimeout(r, 250));
                    done(true);
                  })();
                """,
                "args": [mw_part1["win2Id"]],
            },
        )
        send_cmd(s, 19, "Marionette:SetContext", {"value": "chrome"})
        hidden_count_ungrouped = send_cmd(
            s,
            20,
            "WebDriver:ExecuteScript",
            {
                "script": """
                  const wins = [...Services.wm.getEnumerator("navigator:browser")];
                  const w2 = wins.find(w => [...(w.gBrowser?.tabs || [])].some(t => (t.linkedBrowser?.currentURI?.spec || "").includes("example.org")));
                  return w2 && typeof w2._praxisCountHiddenUngroupedTabs === "function"
                    ? w2._praxisCountHiddenUngroupedTabs()
                    : -1;
                """,
                "args": [],
            },
        )["value"]

        send_cmd(s, 21, "Marionette:SetContext", {"value": "content"})
        mw_part2 = send_cmd(
            s,
            22,
            "WebDriver:ExecuteAsyncScript",
            {
                "script": """
                  const [win1Id, win2Id, gid, done] = [arguments[0], arguments[1], arguments[2], arguments[arguments.length - 1]];
                  (async () => {
                    await browser.runtime.sendMessage({ type: "SWITCH_GROUP", groupId: gid, windowId: win2Id });
                    await new Promise(r => setTimeout(r, 250));
                    await browser.windows.remove(win2Id);
                    await new Promise(r => setTimeout(r, 500));
                    const st1AfterWin2Close = await browser.runtime.sendMessage({ type: "GET_STATE", windowId: win1Id });
                    const gAfterWin2Close = st1AfterWin2Close.groups.find(g => g.id === gid);
                    done({
                      groupCountAfterWin2Close: st1AfterWin2Close.groups.length,
                      preservedClosed: gAfterWin2Close?.closed,
                      preservedSavedCount: gAfterWin2Close?.savedCount ?? 0,
                      preservedTabCount: gAfterWin2Close?.tabs?.length ?? 0
                    });
                  })();
                """,
                "args": [mw_part1["win1Id"], mw_part1["win2Id"], mw_part1["gid"]],
            },
        )["value"]

        mw_res = {
            **mw_part1,
            **mw_part2,
            "hiddenUngroupedWhenViewingGroup": hidden_count_group,
            "hiddenUngroupedWhenViewingUngrouped": hidden_count_ungrouped,
        }
        res.update(mw_res)
        print("MULTI_WINDOW_QA:", json.dumps(mw_res, indent=2))
        assert mw_res["g1BeforeActive"] is True, f"Group not active in win1: {mw_res}"
        assert mw_res["g2BeforeTabCount"] >= 1 and mw_res["g2BeforeOtherWin"] is True, f"Win2 did not see win1's group tabs: {mw_res}"
        assert mw_res["g2AfterActive"] is True and mw_res["g1AfterActive"] is False and mw_res["g1AfterGroupId"] is None, f"Single-active-window safety failed: {mw_res}"
        assert mw_res["win2GroupTabsInWin2"] == 2 and mw_res["win1GroupTabsInWin1"] == 0, f"Atomic Tab Group split across windows: {mw_res}"
        assert mw_res["movedTabBecameUngrouped"] is True and mw_res["groupStillSingleWindow"] is True, f"Manual cross-window tab drag split group: {mw_res}"
        assert mw_res["newTabInUngrouped"] is True and mw_res["newTabHijackedToGroup"] is False, f"Ungrouped tab was auto-hijacked into group: {mw_res}"
        assert mw_res["hiddenUngroupedWhenViewingGroup"] >= 1, f"Window-close guard missed hidden ungrouped tab: {mw_res}"
        assert mw_res["hiddenUngroupedWhenViewingUngrouped"] == 0, f"Window-close guard fired while viewing ungrouped tabs: {mw_res}"
        assert mw_res["groupCountAfterWin2Close"] == mw_res["groupCountBefore"], f"Ungrouped tabs were auto-saved into a new group on window close: {mw_res}"
        assert mw_res["preservedClosed"] is True and mw_res["preservedSavedCount"] >= 1 and mw_res["preservedTabCount"] >= 1, f"Named Tab Group lost tabs on window close: {mw_res}"
        print(f"QA_AUDIT_24_OF_24_PASSED ({res['platform']})!")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        shutil.rmtree(prof, ignore_errors=True)


if __name__ == "__main__":
    main()
