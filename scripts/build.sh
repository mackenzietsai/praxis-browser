#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"

rm -rf "$DIST"
mkdir -p "$DIST/extensions" "$DIST/ui" "$DIST/config" "$DIST/agent-bridge"

# Package both extensions as standard .xpi archives
(cd "$ROOT/extensions/tab-groups-engine" && zip -qr "$DIST/extensions/tab-groups-engine.xpi" manifest.json core.js background.js sidebar options)
(cd "$ROOT/extensions/notion-guardian" && zip -qr "$DIST/extensions/notion-guardian.xpi" manifest.json content.js)

# Copy clean finished runtime assets only (zero dev/test/profile files)
cp "$ROOT/ui/userChrome.css" "$ROOT/ui/userContent.css" "$DIST/ui/"
cp "$ROOT/config/user.js" "$ROOT/config/policies.json" "$DIST/config/"
cp "$ROOT/agent-bridge/bidi_client.py" "$ROOT/agent-bridge/mcp_server.py" "$DIST/agent-bridge/"
chmod +x "$DIST/agent-bridge/mcp_server.py"

echo "Built Praxis Browser dist bundle at: $DIST"
ls -lh "$DIST/extensions/" "$DIST/ui/" "$DIST/config/" "$DIST/agent-bridge/"
