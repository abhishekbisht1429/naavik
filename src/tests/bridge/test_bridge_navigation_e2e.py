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


#: What an experiment's record on its host says, by the state it is shown in (none: not started).
RECORDS = {"done": {"exit_status": 0}, "failed": {"exit_status": 1, "error": "out of memory"}, "running": {"status": "running"},
           "pending": None}


def _launch(root: Path, folder: Path, launch: str, mission: str, created: str, experiments: dict[str, str], **more) -> None:
    """A launch made on this machine: its receipt, and its folder with each of its `experiments` (name -> state)."""
    from naavik.launcher.services.receipt import default_receipts_dir

    batch_dir = folder / launch
    table = ["index\ttask\tvariant\tconfig\thash"]
    for at, (name, state) in enumerate(experiments.items()):
        task = f"tasks/j/{name}"
        table.append(f"{at}\tj/{name}\t" + json.dumps([{"address": {"path": ["optimizer", "lr"]}, "value": at}]) + f"\t{task}/config.yaml\tx")
        (batch_dir / task).mkdir(parents=True)
        if RECORDS[state] is not None:
            (batch_dir / task / "record.json").write_text(json.dumps(RECORDS[state]))
    (batch_dir / "groups" / "j").mkdir(parents=True)
    (batch_dir / "groups" / "j" / "tasks.tsv").write_text("\n".join(table) + "\n")
    receipts = Path(default_receipts_dir())
    receipts.mkdir(parents=True, exist_ok=True)
    (receipts / f"{launch}.json").write_text(json.dumps({
        "batch_id": launch, "batch_dir": str(batch_dir), "status": "submitted", "created": created,
        "nodes": {"group-j": {"status": "pending", "job_ref": None}}, "repository": str(root), "profile": "gpu-box",
        "manifest": f"campaigns/vit/missions/{mission}.yaml", **more}))


def test_the_pages_are_got_around_in_a_browser(bridge_repository, tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    root = bridge_repository
    (root / "naavik-project.yaml").write_text("code: {}\n")
    new_campaign(root, "vit")
    session = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
               "components_package: naavik.components.builtin}\n")
    component = "includes: [../../../shared-components/optimizer.yaml]\n"

    def mission(*sessions: str) -> str:
        return "jobs:\n  j:\n    recipes:\n" + "".join(
            f"      - config_file: campaigns/vit/sessions/{name}.yaml\n" for name in sessions)

    for name, text in {
            "campaigns/vit/sessions/small": component + session, "campaigns/vit/sessions/large": component + session,
            "campaigns/vit/sessions/probe": "session_type: analysis\nsession_config: {max_iterations: 2}\n",
            "campaigns/vit/missions/sweep": mission("small", "large"), "campaigns/vit/missions/probe": mission("probe"),
            "campaigns/vit/missions/both": mission("large", "probe"),
            "shared-components/optimizer": "optimizer: {optimizer: {name: AdamW}}\n"}.items():
        path = root / f"{name}.yaml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    _launch(root, tmp_path, TRAINING, "sweep", "2026-12-07T05:57:00+00:00",
            {"small/000": "done", "small/001": "failed", "large/000": "running", "large/001": "pending"})
    _launch(root, tmp_path, ANALYSIS, "probe", "2026-12-08T09:10:00+00:00", {"probe/000": "done"}, source_missions=[TRAINING])

    run_flows(root, "navigation.spec.ts", TRAINING=TRAINING, ANALYSIS=ANALYSIS)
