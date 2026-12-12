#!/usr/bin/env python3
"""Zero-dependency Python 3 WebDriver BiDi client for Praxis Browser.

Speaks RFC 6455 WebSocket + W3C WebDriver BiDi directly to Firefox
(--remote-debugging-port=9222) with zero external packages.
"""

import base64
import hashlib
import json
import os
import socket
import struct
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional


class WebSocketError(RuntimeError):
    pass


class SimpleWebSocket:
    """Minimal synchronous RFC 6455 client for local loopback WebDriver BiDi."""

    def __init__(self, host: str, port: int, path: str = "/session", timeout: float = 30.0):
        self.sock = socket.create_connection((host, port), timeout=timeout)
        self.sock.settimeout(timeout)
        self._handshake(host, port, path)

    def _handshake(self, host: str, port: int, path: str) -> None:
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("ascii"))

        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise WebSocketError("Connection closed during WebSocket handshake")
            buf += chunk
        header_bytes, rest = buf.split(b"\r\n\r\n", 1)
        self._leftover = rest
        status_line = header_bytes.split(b"\r\n", 1)[0].decode("ascii", errors="replace")
        if " 101 " not in status_line:
            raise WebSocketError(f"WebSocket handshake failed: {status_line}")

    def _recv_exact(self, n: int) -> bytes:
        out = bytearray()
        if self._leftover:
            take = min(n, len(self._leftover))
            out.extend(self._leftover[:take])
            self._leftover = self._leftover[take:]
        while len(out) < n:
            chunk = self.sock.recv(n - len(out))
            if not chunk:
                raise WebSocketError("WebSocket connection closed unexpectedly")
            out.extend(chunk)
        return bytes(out)

    def send_text(self, text: str) -> None:
        payload = text.encode("utf-8")
        mask = os.urandom(4)
        header = bytearray([0x81])  # FIN + text frame
        length = len(payload)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        header.extend(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(bytes(header) + masked)

    def _send_pong(self, payload: bytes) -> None:
        mask = os.urandom(4)
        header = bytearray([0x8A, 0x80 | len(payload)]) + bytearray(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(bytes(header) + masked)

    def recv_text(self) -> str:
        fragments: List[bytes] = []
        while True:
            b1, b2 = self._recv_exact(2)
            fin = bool(b1 & 0x80)
            opcode = b1 & 0x0F
            masked = bool(b2 & 0x80)
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._recv_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._recv_exact(8))[0]
            mask_key = self._recv_exact(4) if masked else b""
            data = self._recv_exact(length)
            if masked:
                data = bytes(b ^ mask_key[i % 4] for i, b in enumerate(data))

            if opcode == 0x8:  # close
                raise WebSocketError("WebSocket closed by remote peer")
            if opcode == 0x9:  # ping
                self._send_pong(data)
                continue
            if opcode == 0xA:  # pong
                continue
            fragments.append(data)
            if fin:
                return b"".join(fragments).decode("utf-8")

    def close(self) -> None:
        try:
            self.sock.close()
        except Exception:
            pass


SNAPSHOT_JS = r"""() => {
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
    ).trim().replace(/\s+/g, ' ').slice(0, 120);
    interactive.push({
      ref,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || el.type || el.tagName.toLowerCase(),
      label,
      href: el.href || undefined
    });
    if (idx > 250) break;
  }
  const text = (document.body?.innerText || '').trim().replace(/\n{3,}/g, '\n\n').slice(0, 8000);
  return JSON.stringify({
    url: location.href,
    title: document.title,
    elements: interactive,
    text
  });
}"""

ACT_JS = r"""(kind, selector, value) => {
  const el = selector.startsWith('@e')
    ? document.querySelector(`[data-praxis-ref="${selector}"]`)
    : document.querySelector(selector);
  if (!el) return JSON.stringify({ ok: false, error: `Element not found: ${selector}` });
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (kind === 'click') {
    el.focus();
    el.click();
    return JSON.stringify({ ok: true, kind, selector });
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
    return JSON.stringify({ ok: true, kind, selector });
  }
  if (kind === 'press') {
    el.focus();
    const key = value || 'Enter';
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
    return JSON.stringify({ ok: true, kind, selector, key });
  }
  return JSON.stringify({ ok: false, error: `Unsupported kind: ${kind}` });
}"""


class PraxisBidiClient:
    """High-level WebDriver BiDi driver with Ego Lite Task Space semantics."""

    def __init__(self, host: str = "127.0.0.1", port: int = 9222):
        self.host = host
        self.port = port
        self.ws: Optional[SimpleWebSocket] = None
        self._cmd_id = 0
        self.session_id: Optional[str] = None
        # label -> browsingContext id (Task Space managed tabs)
        self.managed_tabs: Dict[str, str] = {}
        self.active_label: str = "default"

    def connect(self) -> Dict[str, Any]:
        if self.ws is None:
            self.ws = SimpleWebSocket(self.host, self.port, "/session")
            res = self.call("session.new", {"capabilities": {}})
            self.session_id = res.get("sessionId")
            return res
        return {"sessionId": self.session_id}

    def close(self) -> None:
        if self.ws is not None:
            try:
                self.call("session.end", {})
            except Exception:
                pass
            self.ws.close()
            self.ws = None
            self.session_id = None

    def call(self, method: str, params: Dict[str, Any]) -> Dict[str, Any]:
        if self.ws is None:
            self.connect()
        self._cmd_id += 1
        req_id = self._cmd_id
        self.ws.send_text(json.dumps({"id": req_id, "method": method, "params": params}))
        while True:
            raw = self.ws.recv_text()
            msg = json.loads(raw)
            if msg.get("id") == req_id:
                if msg.get("type") == "error":
                    raise RuntimeError(f"BiDi {method} error: {msg.get('error')} - {msg.get('message')}")
                return msg.get("result", {})

    def list_tabs(self) -> List[Dict[str, Any]]:
        res = self.call("browsingContext.getTree", {})
        tabs = []
        for ctx in res.get("contexts", []):
            cid = ctx["context"]
            label = next((k for k, v in self.managed_tabs.items() if v == cid), None)
            tabs.append({
                "context": cid,
                "url": ctx.get("url", ""),
                "managedLabel": label,
            })
        return tabs

    def _resolve_context(self, label: Optional[str] = None, create_if_missing: bool = False) -> str:
        lbl = label or self.active_label or "default"
        live_tabs = self.list_tabs()
        live_ids = {t["context"] for t in live_tabs}
        if lbl in self.managed_tabs and self.managed_tabs[lbl] in live_ids:
            self.active_label = lbl
            return self.managed_tabs[lbl]
        if not create_if_missing:
            raise RuntimeError(f"No managed page for label '{lbl}'. Call praxis_browser_open first.")
        create_params: Dict[str, Any] = {"type": "tab", "background": True}
        if live_tabs:
            create_params["referenceContext"] = live_tabs[0]["context"]
        created = self.call("browsingContext.create", create_params)
        cid = created["context"]
        self.managed_tabs[lbl] = cid
        self.active_label = lbl
        return cid

    def open_page(self, target: str, label: Optional[str] = None) -> Dict[str, Any]:
        cid = self._resolve_context(label, create_if_missing=True)
        nav = self.call("browsingContext.navigate", {
            "context": cid,
            "url": target,
            "wait": "complete",
        })
        return {"context": cid, "label": label or self.active_label, "url": nav.get("url", target)}

    def goto(self, url: str, label: Optional[str] = None) -> Dict[str, Any]:
        cid = self._resolve_context(label, create_if_missing=True)
        nav = self.call("browsingContext.navigate", {
            "context": cid,
            "url": url,
            "wait": "complete",
        })
        return {"context": cid, "label": label or self.active_label, "url": nav.get("url", url)}

    def snapshot(self, label: Optional[str] = None) -> Dict[str, Any]:
        cid = self._resolve_context(label, create_if_missing=False)
        res = self.call("script.callFunction", {
            "functionDeclaration": SNAPSHOT_JS,
            "target": {"context": cid},
            "awaitPromise": False,
        })
        raw = res.get("result", {}).get("value", "{}")
        return json.loads(raw)

    def act(self, kind: str, selector: str, value: Optional[str] = None, label: Optional[str] = None) -> Dict[str, Any]:
        cid = self._resolve_context(label, create_if_missing=False)
        res = self.call("script.callFunction", {
            "functionDeclaration": ACT_JS,
            "target": {"context": cid},
            "arguments": [
                {"type": "string", "value": kind},
                {"type": "string", "value": selector},
                {"type": "string", "value": value or ""},
            ],
            "awaitPromise": False,
        })
        raw = res.get("result", {}).get("value", "{}")
        return json.loads(raw)

    def screenshot(self, full_page: bool = False, label: Optional[str] = None, out_dir: Optional[str] = None) -> Dict[str, Any]:
        cid = self._resolve_context(label, create_if_missing=False)
        params: Dict[str, Any] = {"context": cid}
        if full_page:
            params["origin"] = "document"
        res = self.call("browsingContext.captureScreenshot", params)
        png_bytes = base64.b64decode(res["data"])
        target_dir = Path(out_dir or os.environ.get("TMPDIR", tempfile.gettempdir())) / "praxis-browser-shots"
        target_dir.mkdir(parents=True, exist_ok=True)
        fname = f"shot_{int(time.time() * 1000)}.png"
        out_path = target_dir / fname
        out_path.write_bytes(png_bytes)
        return {"path": str(out_path), "bytes": len(png_bytes)}

    def close_task_space(self) -> Dict[str, Any]:
        closed = []
        for lbl, cid in list(self.managed_tabs.items()):
            try:
                self.call("browsingContext.close", {"context": cid})
                closed.append(lbl)
            except Exception:
                pass
            self.managed_tabs.pop(lbl, None)
        return {"closed": closed}

    def install_unpacked_extension(self, path: str) -> Dict[str, Any]:
        return self.call("webExtension.install", {
            "extensionData": {"type": "path", "path": str(Path(path).resolve())}
        })
