#!/usr/bin/env python3
"""Wait for Praxis Browser WebDriver BiDi port, install bundled extensions, and release session."""

import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bidi_client import PraxisBidiClient  # noqa: E402


def main() -> None:
    port = int(os.environ.get("PRAXIS_BIDI_PORT", "9222"))
    ext_dir = Path(sys.argv[1]).resolve()
    deadline = time.time() + 25.0

    client = None
    while time.time() < deadline:
        try:
            client = PraxisBidiClient("127.0.0.1", port)
            client.connect()
            break
        except Exception:
            time.sleep(0.3)

    if client is None or not client.session_id:
        return

    try:
        for name in ("notion-guardian", "praxis-agent-bridge"):
            target = ext_dir / name
            if target.is_dir():
                try:
                    client.install_unpacked_extension(str(target))
                except Exception:
                    pass
    finally:
        client.close()


if __name__ == "__main__":
    main()
