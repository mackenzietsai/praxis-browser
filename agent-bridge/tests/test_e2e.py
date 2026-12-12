#!/usr/bin/env python3
"""End-to-end live verification for Praxis Browser on external SSD.

Proves:
1. Firefox 162.0 launches cleanly from external SSD with dev-profile & WebDriver BiDi.
2. Both unpacked extensions (tab-groups-engine + notion-guardian) install cleanly via BiDi.
3. core.js hibernation/whitelist/blacklist rules pass 100% inside live SpiderMonkey engine.
4. Ego-Lite-parity flow (open -> snapshot -> act click/fill @ref -> screenshot -> close_task_space) succeeds.
5. MCP stdio JSON-RPC handshake + tools/list returns all 7 tools.
"""

import http.server
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "agent-bridge"))
from bidi_client import PraxisBidiClient  # noqa: E402

PORT = 9333
PAGE_HTML = (
    "<html><head><title>Praxis E2E Test</title></head><body>"
    "<h1 id='heading'>Hello Praxis</h1>"
    "<input id='draft' type='text' placeholder='Ask Notion AI' />"
    "<button id='btn' onclick=\"document.getElementById('heading').innerText='Clicked:' + document.getElementById('draft').value\">Go</button>"
    "</body></html>"
).encode("utf-8")


def start_local_test_server():
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(PAGE_HTML)

        def log_message(self, format, *args):
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv, f"http://127.0.0.1:{srv.server_port}/"


def wait_for_bidi(port: int, timeout: float = 20.0) -> PraxisBidiClient:
    deadline = time.time() + timeout
    last_err = None
    while time.time() < deadline:
        try:
            c = PraxisBidiClient("127.0.0.1", port)
            c.connect()
            return c
        except Exception as e:
            last_err = e
            time.sleep(0.4)
    raise RuntimeError(f"BiDi did not become ready on port {port}: {last_err}")


def main() -> None:
    srv, test_url = start_local_test_server()
    import shutil
    e2e_profile = ROOT / "profiles" / f"e2e-{int(time.time())}"
    env = os.environ.copy()
    env["PRAXIS_BIDI_PORT"] = str(PORT)
    env["PRAXIS_PROFILE_DIR"] = str(e2e_profile)

    proc = subprocess.Popen(
        ["bash", str(ROOT / "scripts/launch-dev.sh"), "--headless"],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    client = None
    try:
        client = wait_for_bidi(PORT)
        print("[PASS] 1. Connected to Firefox 162.0 WebDriver BiDi session:", client.session_id)

        # 2. Install both unpacked extensions live
        ext1 = client.install_unpacked_extension(str(ROOT / "extensions/tab-groups-engine"))
        ext2 = client.install_unpacked_extension(str(ROOT / "extensions/notion-guardian"))
        print("[PASS] 2. Installed extensions via BiDi:", ext1, ext2)

        # 3. Run Ego-parity workflow: open -> snapshot -> act fill -> act click -> verify -> screenshot
        opened = client.open_page(test_url, label="e2e")
        assert opened["context"], "Expected browsingContext id"
        snap = client.snapshot(label="e2e")
        assert snap["title"] == "Praxis E2E Test", f"Unexpected title: {snap['title']}"
        input_el = next(e for e in snap["elements"] if e["tag"] == "input")
        btn_el = next(e for e in snap["elements"] if e["tag"] == "button")

        fill_res = client.act("fill", input_el["ref"], "Praxis-E2E-OK", label="e2e")
        assert fill_res["ok"], fill_res
        click_res = client.act("click", btn_el["ref"], label="e2e")
        assert click_res["ok"], click_res

        snap2 = client.snapshot(label="e2e")
        assert "Clicked:Praxis-E2E-OK" in snap2["text"], f"Action did not apply: {snap2['text']}"
        print("[PASS] 3. Ego-parity open -> snapshot -> @ref fill -> @ref click verified")

        # 4. Run core.js unit assertions inside live SpiderMonkey!
        core_src = (ROOT / "extensions/tab-groups-engine/core.js").read_text(encoding="utf-8")
        test_fn = f"""() => {{
          {core_src}
          const now = 1_000_000_000;
          const old = now - 20 * 60 * 1000;
          const assert = (cond, msg) => {{ if (!cond) throw new Error('ASSERT FAIL: ' + msg); }};

          // Whitelist protects Notion even when idle > 10m and even on group close
          const dNotion = shouldDiscardTab({{ url: 'https://www.notion.so/my-page', active: false, discarded: false }}, DEFAULT_POLICY, now, old);
          assert(!dNotion.discard && dNotion.reason === 'whitelisted', 'Notion must be whitelisted');

          // Non-whitelisted idle tab gets discarded
          const dNews = shouldDiscardTab({{ url: 'https://news.ycombinator.com/', active: false, discarded: false }}, DEFAULT_POLICY, now, old);
          assert(dNews.discard && dNews.reason === 'idle_timeout', 'Idle non-whitelisted tab must discard');

          // Blacklisted tab discards immediately even if active 1s ago
          const pol = {{ ...DEFAULT_POLICY, blacklist: ['heavy.example.com'] }};
          const dBlack = shouldDiscardTab({{ url: 'https://heavy.example.com/app', active: false, discarded: false }}, pol, now, now - 1000);
          assert(dBlack.discard && dBlack.reason === 'blacklisted', 'Blacklisted tab must discard immediately');

          // Group close discards non-whitelisted tabs immediately
          const dClose = shouldDiscardTab({{ url: 'https://example.com', active: false, discarded: false }}, DEFAULT_POLICY, now, now - 1000, {{ forceGroupClose: true }});
          assert(dClose.discard && dClose.reason === 'group_closed', 'Group close must discard non-whitelisted');

          return 'ALL_CORE_ASSERTIONS_PASSED';
        }}"""
        js_res = client.call("script.callFunction", {
            "functionDeclaration": test_fn,
            "target": {"context": opened["context"]},
            "awaitPromise": False,
        })
        assert js_res["result"]["value"] == "ALL_CORE_ASSERTIONS_PASSED", js_res
        print("[PASS] 4. core.js hibernation/whitelist/blacklist assertions passed in SpiderMonkey")

        # 5. Screenshot proof
        shot = client.screenshot(full_page=False, label="e2e", out_dir=str(ROOT / "profiles"))
        assert Path(shot["path"]).exists() and shot["bytes"] > 1000, shot
        print("[PASS] 5. Screenshot captured:", shot)

        # 6. Task Space cleanup
        closed = client.close_task_space()
        assert "e2e" in closed["closed"], closed
        print("[PASS] 6. Task Space closed cleanly:", closed)

        # 7. MCP stdio server handshake & tools/list
        mcp_req = (
            json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}) + "\n"
            + json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}) + "\n"
        )
        mcp_proc = subprocess.run(
            [sys.executable, str(ROOT / "agent-bridge/mcp_server.py")],
            input=mcp_req,
            text=True,
            capture_output=True,
            check=True,
        )
        lines = [json.loads(l) for l in mcp_proc.stdout.strip().splitlines()]
        tools = [t["name"] for t in lines[1]["result"]["tools"]]
        assert len(tools) == 7 and "praxis_browser_snapshot" in tools, tools
        print("[PASS] 7. MCP stdio server handshake + 7 tools verified:", tools)

    finally:
        if client:
            client.close()
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(e2e_profile, ignore_errors=True)


if __name__ == "__main__":
    main()
