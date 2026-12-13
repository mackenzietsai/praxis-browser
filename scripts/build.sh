#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"

rm -rf "$DIST"
mkdir -p "$DIST/extensions" "$DIST/ui" "$DIST/config" "$DIST/agent-bridge"

# Package all bundled extensions as .xpi archives AND clean unpacked folders
(cd "$ROOT/extensions/tab-groups-engine" && zip -qr "$DIST/extensions/tab-groups-engine.xpi" manifest.json core.js background.js sidebar options)
(cd "$ROOT/extensions/notion-guardian" && zip -qr "$DIST/extensions/notion-guardian.xpi" manifest.json content.js)
(cd "$ROOT/extensions/praxis-agent-bridge" && zip -qr "$DIST/extensions/praxis-agent-bridge.xpi" manifest.json background.js)

mkdir -p "$DIST/extensions/tab-groups-engine" "$DIST/extensions/notion-guardian" "$DIST/extensions/praxis-agent-bridge"
cp -R "$ROOT/extensions/tab-groups-engine/manifest.json" \
      "$ROOT/extensions/tab-groups-engine/core.js" \
      "$ROOT/extensions/tab-groups-engine/background.js" \
      "$ROOT/extensions/tab-groups-engine/sidebar" \
      "$ROOT/extensions/tab-groups-engine/options" \
      "$DIST/extensions/tab-groups-engine/"
cp -R "$ROOT/extensions/notion-guardian/manifest.json" \
      "$ROOT/extensions/notion-guardian/content.js" \
      "$DIST/extensions/notion-guardian/"
cp -R "$ROOT/extensions/praxis-agent-bridge/manifest.json" \
      "$ROOT/extensions/praxis-agent-bridge/background.js" \
      "$DIST/extensions/praxis-agent-bridge/"

# Copy clean finished runtime assets only (zero dev/test/profile files)
cp "$ROOT/ui/userChrome.css" "$ROOT/ui/userContent.css" "$DIST/ui/"
cp "$ROOT/config/user.js" "$ROOT/config/policies.json" "$ROOT/config/autoconfig.js" "$ROOT/config/praxis-autoconfig.cfg" "$DIST/config/"
cp "$ROOT/agent-bridge/bidi_client.py" "$ROOT/agent-bridge/bridge_daemon.py" "$ROOT/agent-bridge/mcp_server.py" "$ROOT/agent-bridge/bootstrap_extensions.py" "$DIST/agent-bridge/"
chmod +x "$DIST/agent-bridge/bridge_daemon.py" "$DIST/agent-bridge/mcp_server.py" "$DIST/agent-bridge/bootstrap_extensions.py"

# Build portable Linux finished-product tarball (contains ONLY dist/ + Linux installer)
STAGE="$ROOT/dist/.linux-stage"
mkdir -p "$STAGE/praxis-browser-linux"
cp -R "$DIST/extensions" "$DIST/ui" "$DIST/config" "$DIST/agent-bridge" "$STAGE/praxis-browser-linux/"
cp "$ROOT/scripts/install-linux.sh" "$ROOT/scripts/uninstall.sh" "$STAGE/praxis-browser-linux/"
chmod +x "$STAGE/praxis-browser-linux/install-linux.sh" "$STAGE/praxis-browser-linux/uninstall.sh"
tar -czf "$DIST/praxis-browser-linux.tar.gz" -C "$STAGE" praxis-browser-linux
rm -rf "$STAGE"

echo "Built Praxis Browser dist bundle at: $DIST"
ls -lh "$DIST/praxis-browser-linux.tar.gz" "$DIST/extensions/" "$DIST/ui/" "$DIST/config/" "$DIST/agent-bridge/"
