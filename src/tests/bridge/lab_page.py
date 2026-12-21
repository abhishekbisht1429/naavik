"""The renderer conformance pages (`bridge-ui/lab`, `vite.lab.config.ts`),
built for a test into a folder of its own. Vite builds one project at a time
(it refuses another with "Found another Vite build process"), so tests
running side by side (`pytest -n`) take turns to build: each holds a lock
beside the UI's packages while it builds."""

from __future__ import annotations

import fcntl
import subprocess
from pathlib import Path

UI = Path(__file__).resolve().parents[3] / "bridge-ui"

#: Held while a test builds the lab: beside Vite's own lock (in the UI's
#: packages), so every test building this checkout's UI waits for the last.
BUILD_LOCK = UI / "node_modules" / ".naavik-lab-build.lock"


def build_lab(folder: Path) -> subprocess.CompletedProcess:
    """`vite build` of the lab pages into `folder`, once no other test is building."""
    with open(BUILD_LOCK, "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        return subprocess.run(["npx", "vite", "build", "-c", "vite.lab.config.ts", "--outDir", str(folder),
                               "--logLevel", "error"], cwd=UI, capture_output=True, text=True, timeout=300)
