#!/usr/bin/env python3
"""Zero-dependency local bridge daemon for Praxis Browser Route 3 (WebExtension).

Listens on 127.0.0.1:9223 (configurable via PRAXIS_BRIDGE_PORT):
- GET /ext   -> WebSocket upgrade for praxis-agent-bridge WebExtension
- POST /rpc  -> JSON-RPC style tool dispatch from mcp_server.py
- GET /health -> status JSON (extensionConnected: true/false)
"""

import base64
import hashlib
import http.server
import json
import os
import socket
import struct
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, Optional

HOST = os.environ.get("PRAXIS_BRIDGE_HOST", "127.0.0.1")
PORT = int(os.environ.get("PRAXIS_BRIDGE_PORT", "9223"))
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

_lock = threading.Lock()
_ext_sock: Optional[socket.socket] = None
_ext_write_lock = threading.Lock()
_pending: Dict[int, Dict[str, Any]] = {}
_next_id = 1


def _ws_send_text(sock: socket.socket, text: str) -> None:
    payload = text.encode("utf-8")
    header = bytearray([0x81])  # FIN + text frame (server->client is unmasked)
    n = len(payload)
    if n < 126:
        header.append(n)
    elif n < 65536:
        header.append(126)
        header.extend(struct.pack("!H", n))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", n))
    with _ext_write_lock:
        sock.sendall(bytes(header) + payload)


def _ws_send_pong(sock: socket.socket, payload: bytes) -> None:
    header = bytearray([0x8A, len(payload)])
    with _ext_write_lock:
        sock.sendall(bytes(header) + payload)


def _recv_exact(sock: socket.socket, n: int) -> bytes:
    out = bytearray()
    while len(out) < n:
        chunk = sock.recv(n - len(out))
        if not chunk:
            raise EOFError("WebSocket closed")
        out.extend(chunk)
    return bytes(out)


def _ws_recv_frame(sock: socket.socket) -> Optional[str]:
    while True:
        hdr = _recv_exact(sock, 2)
        opcode = hdr[0] & 0x0F
        masked = (hdr[1] & 0x80) != 0
        ln = hdr[1] & 0x7F
        if ln == 126:
            ln = struct.unpack("!H", _recv_exact(sock, 2))[0]
        elif ln == 127:
            ln = struct.unpack("!Q", _recv_exact(sock, 8))[0]
        mask = _recv_exact(sock, 4) if masked else b""
        data = bytearray(_recv_exact(sock, ln))
        if masked:
            for i in range(ln):
                data[i] ^= mask[i % 4]
        if opcode == 0x8:
            return None
        if opcode == 0x9:
            _ws_send_pong(sock, bytes(data))
            continue
        if opcode == 0xA:
            continue
        if opcode in (0x1, 0x0):
            return bytes(data).decode("utf-8")


def _ext_reader_loop(sock: socket.socket) -> None:
    global _ext_sock
    try:
        while True:
            msg_text = _ws_recv_frame(sock)
            if msg_text is None:
                break
            try:
                msg = json.loads(msg_text)
            except Exception:
                continue
            req_id = msg.get("id")
            if req_id is None:
                continue
            with _lock:
                slot = _pending.get(req_id)
                if slot is not None:
                    slot["response"] = msg
                    slot["event"].set()
    except Exception:
        pass
    finally:
        with _lock:
            if _ext_sock is sock:
                _ext_sock = None
        try:
            sock.close()
        except Exception:
            pass


def call_extension(tool: str, args: Dict[str, Any], timeout: float = 30.0) -> Any:
    global _next_id
    with _lock:
        sock = _ext_sock
        if sock is None:
            raise RuntimeError(
                "Praxis Browser WebExtension (praxis-agent-bridge) is not connected on 127.0.0.1:"
                f"{PORT}. Launch or restart Praxis Browser to connect."
            )
        req_id = _next_id
        _next_id += 1
        ev = threading.Event()
        slot = {"event": ev, "response": None}
        _pending[req_id] = slot

    try:
        _ws_send_text(sock, json.dumps({"id": req_id, "tool": tool, "args": args}))
        if not ev.wait(timeout):
            raise TimeoutError(f"Timed out waiting for extension response ({tool})")
        resp = slot["response"] or {}
        if "error" in resp:
            raise RuntimeError(resp["error"])
        result = resp.get("result")
        if tool == "praxis_browser_screenshot" and isinstance(result, dict) and "dataUrl" in result:
            data_url = result["dataUrl"]
            b64 = data_url.split(",", 1)[1] if "," in data_url else data_url
            png_bytes = base64.b64decode(b64)
            target_dir = Path(os.environ.get("TMPDIR", tempfile.gettempdir())) / "praxis-browser-shots"
            target_dir.mkdir(parents=True, exist_ok=True)
            out_path = target_dir / f"shot_{int(time.time() * 1000)}.png"
            out_path.write_bytes(png_bytes)
            return {"path": str(out_path), "bytes": len(png_bytes), "tabId": result.get("tabId")}
        return result
    finally:
        with _lock:
            _pending.pop(req_id, None)


class BridgeHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def do_GET(self) -> None:
        global _ext_sock
        if self.path == "/health":
            with _lock:
                connected = _ext_sock is not None
            body = json.dumps({"ok": True, "extensionConnected": connected, "port": PORT}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == "/ext" and self.headers.get("Upgrade", "").lower() == "websocket":
            key = self.headers.get("Sec-WebSocket-Key", "").strip()
            accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode("ascii")).digest()).decode("ascii")
            self.send_response(101, "Switching Protocols")
            self.send_header("Upgrade", "websocket")
            self.send_header("Connection", "Upgrade")
            self.send_header("Sec-WebSocket-Accept", accept)
            self.end_headers()

            sock = self.connection
            sock.settimeout(None)
            with _lock:
                old = _ext_sock
                _ext_sock = sock
            if old is not None and old is not sock:
                try:
                    old.close()
                except Exception:
                    pass
            _ext_reader_loop(sock)
            return

        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self) -> None:
        if self.path != "/rpc":
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        ln = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(ln) if ln > 0 else b"{}"
        try:
            req = json.loads(raw.decode("utf-8"))
            out = call_extension(req["tool"], req.get("args") or {})
            body = json.dumps({"ok": True, "result": out}, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
        except Exception as exc:
            body = json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False).encode("utf-8")
            self.send_response(500)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main() -> None:
    server = http.server.ThreadingHTTPServer((HOST, PORT), BridgeHandler)
    server.daemon_threads = True
    server.serve_forever()


if __name__ == "__main__":
    main()
