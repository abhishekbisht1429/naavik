"""Every graph renderer adapter (`bridge-ui/src/ui/graphs/renderers/`)
passes the one conformance suite in a real browser
(`bridge-ui/e2e/graphs-conformance.spec.ts`), so any of them can draw every
graph: the page it is checked on is built for this test only. Skipped when
Playwright is not installed."""

import os
import subprocess

import pytest

from tests.bridge.lab_page import UI, build_lab

pytestmark = pytest.mark.skipif(not (UI / "node_modules" / "@playwright" / "test").is_dir(),
                                reason="Playwright is not installed: cd bridge-ui && npm ci")


def test_every_graph_renderer_keeps_the_renderer_contract_in_a_browser(tmp_path):
    built = build_lab(tmp_path / "lab")
    assert built.returncode == 0, built.stdout[-3000:] + built.stderr[-3000:]
    flows = subprocess.run(["npx", "playwright", "test", "e2e/graphs-conformance.spec.ts"], cwd=UI, capture_output=True,
                           text=True, timeout=600, env={**os.environ, "LAB_DIR": str(tmp_path / "lab")})
    assert flows.returncode == 0, flows.stdout[-6000:] + flows.stderr[-3000:]
