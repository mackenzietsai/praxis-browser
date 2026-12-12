#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROFILE="${PRAXIS_PROFILE_DIR:-$ROOT/profiles/dev-profile}"
PORT="${PRAXIS_BIDI_PORT:-9222}"

mkdir -p "$PROFILE/chrome"
cp "$ROOT/config/user.js" "$PROFILE/user.js"
cp "$ROOT/ui/userChrome.css" "$PROFILE/chrome/userChrome.css"
cp "$ROOT/ui/userContent.css" "$PROFILE/chrome/userContent.css"

if [[ "$(uname -s)" == "Darwin" ]]; then
  if [[ -x "$ROOT/.runtime/Firefox.app/Contents/MacOS/firefox" ]]; then
    FIREFOX_BIN="$ROOT/.runtime/Firefox.app/Contents/MacOS/firefox"
  else
    FIREFOX_BIN="/Applications/Firefox.app/Contents/MacOS/firefox"
  fi
else
  FIREFOX_BIN="$(command -v firefox)"
fi

if [[ ! -x "$FIREFOX_BIN" ]]; then
  echo "ERROR: Firefox binary not found at $FIREFOX_BIN" >&2
  exit 1
fi

echo "Launching Praxis Browser (dev-profile on external SSD, BiDi port $PORT)..."
exec "$FIREFOX_BIN" \
  -profile "$PROFILE" \
  --remote-debugging-port="$PORT" \
  --no-remote \
  "$@"
