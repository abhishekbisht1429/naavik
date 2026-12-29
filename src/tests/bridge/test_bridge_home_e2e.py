"""Home in a browser, against the real `naavik bridge` serving the built UI
(`bridge-ui/e2e/home.spec.ts`): the file-and-launch graph drawn, searched,
its launches shown and a file opened from its panel. Skipped when the UI is
not built or Playwright is not installed."""

import json
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

from naavik.bridge import web  # noqa: E402
from naavik.config_files.new_files import new_campaign  # noqa: E402
from tests.bridge.test_bridge_e2e import UI, run_flows  # noqa: E402

pytestmark = [
    pytest.mark.skipif(not web.built(), reason=f"the UI is not built: {web.BUILD_COMMAND}"),
    pytest.mark.skipif(not (UI / "node_modules" / "@playwright" / "test").is_dir(),
                       reason="Playwright is not installed: cd bridge-ui && npm ci"),
]

LAUNCH = "sweep-20261217T000001Z-000000000001"


def test_home_draws_the_files_and_launches_in_a_browser(bridge_repository, tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    from naavik.launcher.services.receipt import default_receipts_dir

    root = bridge_repository
    (root / "naavik-project.yaml").write_text("code: {}\n")
    new_campaign(root, "vit")
    files = {
        "campaigns/vit/sessions/small.yaml": "includes: [../../../shared-components/optimizer.yaml]\n"
                                             "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, "
                                             "device: cpu, components_package: naavik.components.builtin}\n",
        "campaigns/vit/missions/sweep.yaml": "jobs:\n  j:\n    recipes:\n"
                                             "      - config_file: campaigns/vit/sessions/small.yaml\n",
        "shared-components/optimizer.yaml": "optimizer: {optimizer: {name: AdamW}}\n",
    }
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    receipts = Path(default_receipts_dir())
    receipts.mkdir(parents=True, exist_ok=True)
    (receipts / f"{LAUNCH}.json").write_text(json.dumps({
        "batch_id": LAUNCH, "batch_dir": f"/scratch/{LAUNCH}", "status": "submitted", "nodes": {},
        "created": "2026-12-17T09:00:00+00:00", "manifest": "campaigns/vit/missions/sweep.yaml",
        "repository": str(root), "profile": "gpu-box"}))

    run_flows(root, "home.spec.ts", LAUNCH=LAUNCH)
