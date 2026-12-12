#!/usr/bin/env bash
set -euo pipefail

# Installs ONLY the verified finished dist/ + clean Firefox 162.0 runtime as a
# 100% self-contained /Applications/Praxis Browser.app bundle.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
RUNTIME_APP="$ROOT/.runtime/Firefox.app"
TARGET_APP="/Applications/Praxis Browser.app"
REAL_HOME="$(dscl . -read /Users/"$(id -un)" NFSHomeDirectory | awk '{print $2}')"
BIN_DIR="$REAL_HOME/.local/bin"

if [[ ! -d "$DIST/extensions/tab-groups-engine" ]]; then
  echo "ERROR: Run scripts/build.sh first to generate dist/." >&2
  exit 1
fi
if [[ ! -d "$RUNTIME_APP" ]]; then
  echo "ERROR: Clean Firefox runtime not found at $RUNTIME_APP." >&2
  exit 1
fi

# 1. Deploy standalone /Applications/Praxis Browser.app using clean Firefox 162.0
rm -rf "$TARGET_APP"
ditto "$RUNTIME_APP" "$TARGET_APP"
xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true

# 2. Bundle finished dist/ assets directly inside the .app (immune to $HOME overrides)
mkdir -p "$TARGET_APP/Contents/Resources/praxis" "$TARGET_APP/Contents/Resources/distribution" "$TARGET_APP/Contents/Resources/defaults/pref"
cp -R "$DIST"/* "$TARGET_APP/Contents/Resources/praxis/"
cp "$DIST/config/policies.json" "$TARGET_APP/Contents/Resources/distribution/policies.json"
cp "$DIST/config/autoconfig.js" "$TARGET_APP/Contents/Resources/defaults/pref/autoconfig.js"
cp "$DIST/config/praxis-autoconfig.cfg" "$TARGET_APP/Contents/Resources/praxis-autoconfig.cfg"

# 3. Wrap launcher so Finder/Spotlight/Dock launch applies UI/config, starts BiDi, and auto-loads extensions
cat > "$TARGET_APP/Contents/MacOS/praxis-launcher" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
APP_MACOS="$(cd "$(dirname "$0")" && pwd)"
PRAXIS_RES="$(cd "$APP_MACOS/../Resources/praxis" && pwd)"
PROFILE_DIR="$HOME/Library/Application Support/PraxisBrowser/default"
PORT="${PRAXIS_BIDI_PORT:-9222}"

mkdir -p "$PROFILE_DIR/chrome"
cp "$PRAXIS_RES/config/user.js" "$PROFILE_DIR/user.js"
cp "$PRAXIS_RES/ui/userChrome.css" "$PROFILE_DIR/chrome/userChrome.css"
cp "$PRAXIS_RES/ui/userContent.css" "$PROFILE_DIR/chrome/userContent.css"

# Auto-load bundled Tab Groups & Notion Guardian extensions once BiDi is listening
PRAXIS_BIDI_PORT="$PORT" /usr/bin/python3 "$PRAXIS_RES/agent-bridge/bootstrap_extensions.py" "$PRAXIS_RES/extensions" >/dev/null 2>&1 &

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
codesign --force --deep --sign - "$TARGET_APP" >/dev/null 2>&1 || true

# 4. CLI convenience shim in real user home
mkdir -p "$BIN_DIR"
cat > "$BIN_DIR/praxis-browser" <<'EOF'
#!/usr/bin/env bash
exec "/Applications/Praxis Browser.app/Contents/MacOS/praxis-launcher" "$@"
EOF
chmod +x "$BIN_DIR/praxis-browser"

echo "Deployed self-contained Praxis Browser to: $TARGET_APP"
echo "Bundled assets: $TARGET_APP/Contents/Resources/praxis"
echo "CLI launcher:   $BIN_DIR/praxis-browser"
echo "MCP Server:     /usr/bin/python3 \"$TARGET_APP/Contents/Resources/praxis/agent-bridge/mcp_server.py\""
