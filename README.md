# Praxis Browser

Custom cross-platform Firefox (Gecko) Overlay Distribution built for macOS (Apple Silicon M1) and Fedora Linux, with native Mozilla Account Sync to iPhone/iPad Firefox.

## Core Capabilities
1. **Safari-Clean UI** (`ui/userChrome.css`, `ui/userContent.css`) — minimal top toolbar, left vertical Tab Groups sidebar, no horizontal tab clutter.
2. **True Persistent Tab Groups (`extensions/tab-groups-engine/`)** — in-place hibernation (`browser.tabs.discard` + `browser.tabs.hide`, zero remove/recreate), Back/Forward history preserved, 0 RAM when closed, lazy load on click, automatic Mozilla Account Sync + mobile bookmark folder mirror (`Praxis Tab Groups/`).
3. **Aggressive Auto-Hibernate + Whitelist / Blacklist** — default idle discard, deterministic never-unload whitelist (e.g., `*.notion.so`, `*.notion.site`, pinned/audible/editing tabs), instant-unload blacklist, and manual Hibernate Tab/Group.
4. **Notion Draft Guardian (`extensions/notion-guardian/`)** — real-time local backup & one-click restore for unsent Notion AI prompts and editor drafts.
5. **Ego Lite Parity Agent Bridge (`agent-bridge/`)** — zero-dependency Python 3 MCP server speaking Firefox WebDriver BiDi directly to your real logged-in profile (`praxis_browser_list_tabs`, `open`, `goto`, `snapshot`, `act`, `screenshot`, Task Space isolation).

## Storage Rule
All source, dev profiles, downloads, and build outputs live strictly on `an external workspace volume (praxis-browser/)`. Only the verified finished package in `dist/` is installed to built-in disks via `scripts/install-macos.sh` or `scripts/install-linux.sh`.
