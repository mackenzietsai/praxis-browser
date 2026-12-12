#!/usr/bin/env bash
set -euo pipefail

# Installs ONLY the verified finished dist/ artifacts to Fedora Linux built-in disk.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
INSTALL_DIR="$HOME/.local/share/praxis-browser"
BIN_DIR="$HOME/.local/bin"
DESKTOP_DIR="$HOME/.local/share/applications"

if [[ ! -d "$DIST/extensions" ]]; then
  echo "ERROR: Run scripts/build.sh first to generate dist/." >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR" "$BIN_DIR" "$DESKTOP_DIR"
rm -rf "$INSTALL_DIR"/*
cp -R "$DIST"/* "$INSTALL_DIR/"

cat > "$BIN_DIR/praxis-browser" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
INSTALL_DIR="$HOME/.local/share/praxis-browser"
PROFILE_DIR="$HOME/.config/praxis-browser/default"
PORT="${PRAXIS_BIDI_PORT:-9222}"

mkdir -p "$PROFILE_DIR/chrome"
cp "$INSTALL_DIR/config/user.js" "$PROFILE_DIR/user.js"
cp "$INSTALL_DIR/ui/userChrome.css" "$PROFILE_DIR/chrome/userChrome.css"
cp "$INSTALL_DIR/ui/userContent.css" "$PROFILE_DIR/chrome/userContent.css"

PRAXIS_BIDI_PORT="$PORT" python3 "$INSTALL_DIR/agent-bridge/bootstrap_extensions.py" "$INSTALL_DIR/extensions" >/dev/null 2>&1 &

exec firefox \
  -profile "$PROFILE_DIR" \
  --remote-debugging-port="$PORT" \
  --no-remote \
  "$@"
EOF
chmod +x "$BIN_DIR/praxis-browser"

cat > "$DESKTOP_DIR/praxis-browser.desktop" <<EOF
[Desktop Entry]
Name=Praxis Browser
Comment=Minimal Firefox with Persistent Tab Groups & Agent Bridge
Exec=$BIN_DIR/praxis-browser %u
Icon=firefox
Terminal=false
Type=Application
Categories=Network;WebBrowser;
EOF

echo "Installed finished Praxis Browser product to $INSTALL_DIR and $BIN_DIR/praxis-browser"
echo "MCP Server command: python3 $INSTALL_DIR/agent-bridge/mcp_server.py"
