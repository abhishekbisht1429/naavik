"""An analysis of a mission when it ends, drafted through the bridge: run
after it, each of its experiments' newest checkpoint chosen when the
analysis task starts."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")

import yaml  # noqa: E402

from tests.bridge.test_bridge_launch import bridge  # noqa: F401,E402 (fixture)
from tests.bridge.test_bridge_mission_files import ANALYSIS_FILE, checkpointed_mission, commit  # noqa: E402
from tests.hpc.test_end_to_end import environment  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)


def test_an_analysis_when_a_mission_ends_runs_after_it_and_chooses_its_checkpoints_at_start(bridge, monkeypatch, tmp_path):
    api, root = bridge
    mission, _ = checkpointed_mission(root, monkeypatch, tmp_path)
    (root / ANALYSIS_FILE).write_text(yaml.safe_dump({"sessions": [{
        "session_type": "analysis",
        "session_config": {"rng_seed": 0, "sessions_dir": "./runs", "max_iterations": 1, "device": "cpu",
                           "components_package": "my_project.components"},
        "trained_model": {"model_checkpoint_path": "unset"}}]}))
    commit(root, "analysis session")
    drafted = api.post("/api/v1/mission-draft/analysis-after", json={"session_file": ANALYSIS_FILE, "mission": mission})
    assert drafted.status_code == 200, drafted.text
    draft = drafted.json()
    assert draft["after"] == [mission]
    ((job, spec),) = draft["jobs"].items()
    assert spec["recipes"] == [{"name": "when-it-ends", "from_mission": {"id": mission, "checkpoint": "latest"}}]

    body = api.post("/api/v1/mission-files/preview",
                    json={"path": "missions/eval.yaml", "mission": draft, "host": "cluster"}).json()
    assert [problem["kind"] for problem in body["problems"]] == ["launch_only"], body["problems"]
    ((experiment),) = body["experiments"]
    assert experiment["name"] == f"{job}/when-it-ends/000"
    assert (experiment["source"]["checkpoint"], experiment["source"]["iteration"]) == (None, None)
    assert "chosen_at_start" in experiment["source"]

    refused = api.post("/api/v1/mission-draft/analysis-after", json={"session_file": ANALYSIS_FILE, "mission": "not a mission"})
    assert refused.status_code in (400, 422), refused.text
