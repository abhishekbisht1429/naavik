"""The Disk layout's adapter (`bridge-ui/src/ui/graphs/renderers/poincareDisk.ts`) keeps its laws in a real
browser (`bridge-ui/e2e/graphs-disk.spec.ts`): every dot in the disk, the tiers as bands, a click bringing a dot
to the middle, the reader's hover, click and double-click reported. The page it is checked on is built for this
test only. Skipped when Playwright is not installed."""

import os
import subprocess

import pytest

from tests.bridge.lab_page import UI, build_lab

pytestmark = pytest.mark.skipif(not (UI / "node_modules" / "@playwright" / "test").is_dir(),
                                reason="Playwright is not installed: cd bridge-ui && npm ci")


def test_the_disk_layout_keeps_its_laws_in_a_browser(tmp_path):
    built = build_lab(tmp_path / "lab")
    assert built.returncode == 0, built.stdout[-3000:] + built.stderr[-3000:]
    flows = subprocess.run(["npx", "playwright", "test", "e2e/graphs-disk.spec.ts"], cwd=UI, capture_output=True,
                           text=True, timeout=600, env={**os.environ, "LAB_DIR": str(tmp_path / "lab")})
    assert flows.returncode == 0, flows.stdout[-6000:] + flows.stderr[-3000:]
