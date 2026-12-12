#!/usr/bin/env bash
set -euo pipefail
rm -rf "/Applications/Praxis Browser.app" "$HOME/.local/share/praxis-browser" "$HOME/.local/bin/praxis-browser" "$HOME/.local/share/applications/praxis-browser.desktop"
echo "Uninstalled Praxis Browser overlay from local user paths (user profiles preserved)."
