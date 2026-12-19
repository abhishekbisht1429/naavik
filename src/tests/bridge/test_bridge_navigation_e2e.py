"""Getting around the control room in a browser, against the real `naavik
bridge` serving the built UI (`bridge-ui/e2e/navigation.spec.ts`): the trail
of a tab, and a closed tab opened again. Skipped when the UI is not built or
Playwright is not installed."""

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

TRAINING = "sweep-20261207T055700Z-000000000001"
ANALYSIS = "probe-20261208T091000Z-000000000002"


def _launch(root: Path, launch: str, mission: str, created: str, **more) -> None:
    from naavik.launcher.services.receipt import default_receipts_dir

    receipts = Path(default_receipts_dir())
    receipts.mkdir(parents=True, exist_ok=True)
    (receipts / f"{launch}.json").write_text(json.dumps({
        "batch_id": launch, "batch_dir": f"/scratch/{launch}", "status": "submitted", "nodes": {}, "created": created,
        "manifest": f"campaigns/vit/missions/{mission}.yaml", "repository": str(root), "profile": "gpu-box", **more}))


def test_the_pages_are_got_around_in_a_browser(bridge_repository, tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    root = bridge_repository
    (root / "naavik-project.yaml").write_text("code: {}\n")
    new_campaign(root, "vit")
    session = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
               "components_package: naavik.components.builtin}\n")
    mission = "jobs:\n  j:\n    recipes:\n      - config_file: campaigns/vit/sessions/small.yaml\n"
    for name, text in {"sessions/small": session, "missions/sweep": mission, "missions/probe": mission}.items():
        path = root / "campaigns/vit" / f"{name}.yaml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    _launch(root, TRAINING, "sweep", "2026-12-07T05:57:00+00:00")
    _launch(root, ANALYSIS, "probe", "2026-12-08T09:10:00+00:00", source_missions=[TRAINING])

    run_flows(root, "navigation.spec.ts", TRAINING=TRAINING, ANALYSIS=ANALYSIS)
