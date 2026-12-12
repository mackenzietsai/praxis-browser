#!/usr/bin/env bash
set -euo pipefail

# Installs ONLY the verified finished dist/ artifacts to macOS built-in disk.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
INSTALL_DIR="$HOME/.local/share/praxis-browser"
BIN_DIR="$HOME/.local/bin"

if [[ ! -d "$DIST/extensions" ]]; then
  echo "ERROR: Run scripts/build.sh first to generate dist/." >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR" "$BIN_DIR"
rm -rf "$INSTALL_DIR"/*
cp -R "$DIST"/* "$INSTALL_DIR/"

# Create clean praxis-browser launcher (uses Firefox.app with Praxis profile + BiDi port 9222)
cat > "$BIN_DIR/praxis-browser" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
INSTALL_DIR="$HOME/.local/share/praxis-browser"
PROFILE_DIR="$HOME/Library/Application Support/PraxisBrowser/default"
PORT="${PRAXIS_BIDI_PORT:-9222}"

mkdir -p "$PROFILE_DIR/chrome"
cp "$INSTALL_DIR/config/user.js" "$PROFILE_DIR/user.js"
cp "$INSTALL_DIR/ui/userChrome.css" "$PROFILE_DIR/chrome/userChrome.css"
cp "$INSTALL_DIR/ui/userContent.css" "$PROFILE_DIR/chrome/userContent.css"

exec /Applications/Firefox.app/Contents/MacOS/firefox \
  -profile "$PROFILE_DIR" \
  --remote-debugging-port="$PORT" \
  "$@"
EOF
chmod +x "$BIN_DIR/praxis-browser"

echo "Installed finished Praxis Browser product to $INSTALL_DIR and $BIN_DIR/praxis-browser"
echo "MCP Server command: /usr/bin/python3 $INSTALL_DIR/agent-bridge/mcp_server.py"
