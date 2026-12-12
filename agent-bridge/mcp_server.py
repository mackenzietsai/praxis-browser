#!/usr/bin/env python3
"""Zero-dependency MCP stdio server for Praxis Browser (100% Ego Lite parity)."""

import json
import os
import sys
from typing import Any, Dict

from bidi_client import PraxisBidiClient

PORT = int(os.environ.get("PRAXIS_BIDI_PORT", "9222"))
HOST = os.environ.get("PRAXIS_BIDI_HOST", "127.0.0.1")

TOOLS = [
    {
        "name": "praxis_browser_list_tabs",
        "description": "List real browser tabs in Praxis Browser and show managed Task Space labels.",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "praxis_browser_open",
        "description": "Open a URL in the Praxis Browser Agent Task Space (reuses managed page or creates one).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "target": {"type": "string"},
                "label": {"type": "string"},
            },
            "required": ["target"],
            "additionalProperties": False,
        },
    },
    {
        "name": "praxis_browser_goto",
        "description": "Navigate a managed page in the Praxis Browser Task Space to a URL.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "url": {"type": "string"},
                "label": {"type": "string"},
            },
            "required": ["url"],
            "additionalProperties": False,
        },
    },
    {
        "name": "praxis_browser_snapshot",
        "description": "Return a semantic DOM snapshot with interactive @ref selectors for a managed page.",
        "inputSchema": {
            "type": "object",
            "properties": {"label": {"type": "string"}},
            "additionalProperties": False,
        },
    },
    {
        "name": "praxis_browser_act",
        "description": "Click, fill, or press a key on a managed page (selector accepts CSS or snapshot @ref).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "kind": {"type": "string", "enum": ["click", "fill", "press"]},
                "selector": {"type": "string"},
                "value": {"type": "string"},
                "label": {"type": "string"},
            },
            "required": ["kind", "selector"],
            "additionalProperties": False,
        },
    },
    {
        "name": "praxis_browser_screenshot",
        "description": "Capture a managed page to a PNG under the scratch dir and return its path.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "fullPage": {"type": "boolean"},
                "label": {"type": "string"},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "praxis_browser_close_task_space",
        "description": "Close all managed Agent Task Space tabs cleanly without touching user Tab Groups.",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
]


def handle_tool(client: PraxisBidiClient, name: str, args: Dict[str, Any]) -> Any:
    if name == "praxis_browser_list_tabs":
        return client.list_tabs()
    if name == "praxis_browser_open":
        return client.open_page(args["target"], args.get("label"))
    if name == "praxis_browser_goto":
        return client.goto(args["url"], args.get("label"))
    if name == "praxis_browser_snapshot":
        return client.snapshot(args.get("label"))
    if name == "praxis_browser_act":
        return client.act(args["kind"], args["selector"], args.get("value"), args.get("label"))
    if name == "praxis_browser_screenshot":
        return client.screenshot(bool(args.get("fullPage", False)), args.get("label"))
    if name == "praxis_browser_close_task_space":
        return client.close_task_space()
    raise ValueError(f"Unknown tool: {name}")


def send_response(obj: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main() -> None:
    client = PraxisBidiClient(HOST, PORT)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = json.loads(line)
        req_id = req.get("id")
        method = req.get("method")
        params = req.get("params") or {}

        if method == "initialize":
            send_response({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "praxis-browser-bidi", "version": "1.0.0"},
                },
            })
        elif method == "notifications/initialized":
            continue
        elif method == "tools/list":
            send_response({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}})
        elif method == "tools/call":
            try:
                out = handle_tool(client, params["name"], params.get("arguments") or {})
                send_response({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(out, ensure_ascii=False)}]
                    },
                })
            except Exception as exc:
                send_response({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "isError": True,
                        "content": [{"type": "text", "text": str(exc)}],
                    },
                })
        elif req_id is not None:
            send_response({
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32601, "message": f"Method not found: {method}"},
            })


if __name__ == "__main__":
    main()
