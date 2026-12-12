#!/usr/bin/env bash
set -euo pipefail

# Installs ONLY the verified finished dist/ artifacts to Fedora / Linux.
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [[ -d "$SCRIPT_DIR/extensions" ]]; then
  DIST="$SCRIPT_DIR"
else
  DIST="$(cd "$SCRIPT_DIR/.." && pwd)/dist"
fi

INSTALL_DIR="$HOME/.local/share/praxis-browser"
BIN_DIR="$HOME/.local/bin"
DESKTOP_DIR="$HOME/.local/share/applications"

if [[ ! -d "$DIST/extensions/tab-groups-engine" ]]; then
  echo "ERROR: Finished dist/ payload not found at $DIST" >&2
  exit 1
fi

# 1. Copy finished user-level payload
mkdir -p "$INSTALL_DIR" "$BIN_DIR" "$DESKTOP_DIR"
rm -rf "$INSTALL_DIR"/*
cp -R "$DIST"/* "$INSTALL_DIR/"

# 2. Install Firefox AutoConfig & Enterprise Policy into system Firefox dir
FF_DIR=""
for cand in /usr/lib64/firefox /usr/lib/firefox /opt/firefox; do
  if [[ -d "$cand" ]]; then
    FF_DIR="$cand"
    break
  fi
done

if [[ -n "$FF_DIR" ]]; then
  sudo mkdir -p "$FF_DIR/defaults/pref" "$FF_DIR/distribution"
  sudo cp "$INSTALL_DIR/config/autoconfig.js" "$FF_DIR/defaults/pref/autoconfig.js"
  sudo cp "$INSTALL_DIR/config/praxis-autoconfig.cfg" "$FF_DIR/praxis-autoconfig.cfg"
  sudo cp "$INSTALL_DIR/config/policies.json" "$FF_DIR/distribution/policies.json"
  echo "Installed AutoConfig & policies into $FF_DIR"
else
  echo "WARNING: System Firefox directory not found; skipping AutoConfig install." >&2
fi

# 3. Create clean praxis-browser launcher (NO --remote-debugging-port -> navigator.webdriver === false)
cat > "$BIN_DIR/praxis-browser" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
INSTALL_DIR="$HOME/.local/share/praxis-browser"
PROFILE_DIR="$HOME/.config/praxis-browser/default"

mkdir -p "$PROFILE_DIR/chrome"
cp "$INSTALL_DIR/config/user.js" "$PROFILE_DIR/user.js"
cp "$INSTALL_DIR/ui/userChrome.css" "$PROFILE_DIR/chrome/userChrome.css"
cp "$INSTALL_DIR/ui/userContent.css" "$PROFILE_DIR/chrome/userContent.css"

exec firefox \
  -profile "$PROFILE_DIR" \
  --class "PraxisBrowser" \
  "$@"
EOF
chmod +x "$BIN_DIR/praxis-browser"

# 4. GNOME Desktop Entry
cat > "$DESKTOP_DIR/praxis-browser.desktop" <<EOF
[Desktop Entry]
Name=Praxis Browser
Comment=Safari-clean Firefox with Persistent Tab Groups & Unload Whitelist
Exec=$BIN_DIR/praxis-browser %u
Icon=firefox
Terminal=false
Type=Application
Categories=Network;WebBrowser;
StartupWMClass=PraxisBrowser
EOF
update-desktop-database "$DESKTOP_DIR" 2>/dev/null || true

echo "Installed Praxis Browser (Linux) to $INSTALL_DIR"
echo "Launcher: $BIN_DIR/praxis-browser"
echo "Desktop entry: $DESKTOP_DIR/praxis-browser.desktop"
