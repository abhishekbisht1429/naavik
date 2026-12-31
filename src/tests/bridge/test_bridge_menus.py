"""A menu longer than the window stays inside it and scrolls, in a real
browser (`bridge-ui/e2e/menus.spec.ts`): the page it is checked on is built
for this test only. Skipped when Playwright is not installed."""

import os
import subprocess

import pytest

from tests.bridge.lab_page import UI, build_lab

pytestmark = pytest.mark.skipif(not (UI / "node_modules" / "@playwright" / "test").is_dir(),
                                reason="Playwright is not installed: cd bridge-ui && npm ci")


def test_a_menu_longer_than_the_window_scrolls_inside_it_in_a_browser(tmp_path):
    built = build_lab(tmp_path / "lab")
    assert built.returncode == 0, built.stdout[-3000:] + built.stderr[-3000:]
    flows = subprocess.run(["npx", "playwright", "test", "e2e/menus.spec.ts"], cwd=UI, capture_output=True,
                           text=True, timeout=300, env={**os.environ, "LAB_DIR": str(tmp_path / "lab")})
    assert flows.returncode == 0, flows.stdout[-6000:] + flows.stderr[-3000:]
