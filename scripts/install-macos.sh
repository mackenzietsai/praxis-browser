#!/usr/bin/env bash
set -euo pipefail

# Installs ONLY the verified finished dist/ + clean Firefox 162.0 runtime as /Applications/Praxis Browser.app
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
RUNTIME_APP="$ROOT/.runtime/Firefox.app"
TARGET_APP="/Applications/Praxis Browser.app"
INSTALL_DIR="$HOME/.local/share/praxis-browser"
BIN_DIR="$HOME/.local/bin"

if [[ ! -d "$DIST/extensions/tab-groups-engine" ]]; then
  echo "ERROR: Run scripts/build.sh first to generate dist/." >&2
  exit 1
fi
if [[ ! -d "$RUNTIME_APP" ]]; then
  echo "ERROR: Clean Firefox runtime not found at $RUNTIME_APP." >&2
  exit 1
fi

# 1. Install finished dist assets to ~/.local/share/praxis-browser
mkdir -p "$INSTALL_DIR" "$BIN_DIR"
rm -rf "$INSTALL_DIR"/*
cp -R "$DIST"/* "$INSTALL_DIR/"

# 2. Deploy standalone /Applications/Praxis Browser.app using clean Firefox 162.0
rm -rf "$TARGET_APP"
ditto "$RUNTIME_APP" "$TARGET_APP"
xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true

# Embed policies.json inside the app distribution directory
mkdir -p "$TARGET_APP/Contents/Resources/distribution"
cp "$INSTALL_DIR/config/policies.json" "$TARGET_APP/Contents/Resources/distribution/policies.json"

# Wrap launcher so clicking Praxis Browser.app applies user.js/userChrome.css, starts BiDi, and auto-loads extensions
cat > "$TARGET_APP/Contents/MacOS/praxis-launcher" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
APP_MACOS="$(cd "$(dirname "$0")" && pwd)"
INSTALL_DIR="$HOME/.local/share/praxis-browser"
PROFILE_DIR="$HOME/Library/Application Support/PraxisBrowser/default"
PORT="${PRAXIS_BIDI_PORT:-9222}"

mkdir -p "$PROFILE_DIR/chrome"
cp "$INSTALL_DIR/config/user.js" "$PROFILE_DIR/user.js"
cp "$INSTALL_DIR/ui/userChrome.css" "$PROFILE_DIR/chrome/userChrome.css"
cp "$INSTALL_DIR/ui/userContent.css" "$PROFILE_DIR/chrome/userContent.css"

# Auto-load bundled Tab Groups & Notion Guardian extensions once BiDi is listening
PRAXIS_BIDI_PORT="$PORT" /usr/bin/python3 "$INSTALL_DIR/agent-bridge/bootstrap_extensions.py" "$INSTALL_DIR/extensions" >/dev/null 2>&1 &

exec "$APP_MACOS/firefox" \
  -profile "$PROFILE_DIR" \
  --remote-debugging-port="$PORT" \
  --no-remote \
  "$@"
EOF
chmod +x "$TARGET_APP/Contents/MacOS/praxis-launcher"

# Update Info.plist display name & executable entry
/usr/libexec/PlistBuddy -c "Set :CFBundleExecutable praxis-launcher" "$TARGET_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleName Praxis Browser" "$TARGET_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Praxis Browser" "$TARGET_APP/Contents/Info.plist" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string Praxis Browser" "$TARGET_APP/Contents/Info.plist"
# Re-sign ad-hoc so macOS LaunchServices launches the customized bundle cleanly
codesign --force --deep --sign - "$TARGET_APP" >/dev/null 2>&1 || true

# 3. CLI convenience shim
cat > "$BIN_DIR/praxis-browser" <<'EOF'
#!/usr/bin/env bash
exec "/Applications/Praxis Browser.app/Contents/MacOS/praxis-launcher" "$@"
EOF
chmod +x "$BIN_DIR/praxis-browser"

echo "Deployed finished Praxis Browser to: $TARGET_APP"
echo "Runtime assets: $INSTALL_DIR"
echo "CLI launcher:   $BIN_DIR/praxis-browser"
echo "MCP Server:     /usr/bin/python3 $INSTALL_DIR/agent-bridge/mcp_server.py"
