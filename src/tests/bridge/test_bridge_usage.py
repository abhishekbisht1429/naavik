"""What a mission used, from the bridge, as `naavik gpu-hours` and
`naavik disk-use` give it, and the TensorBoard command of a comparison."""

import json
import os

import pytest

pytest.importorskip("fastapi")

from tensorboard.backend.event_processing.data_ingester import _parse_event_files_spec  # noqa: E402

from naavik.cli import main as naavik_cli  # noqa: E402
from tests.bridge.test_bridge_comparisons import mission  # noqa: F401,E402 (fixture)
from tests.bridge.test_bridge_launch import bridge  # noqa: F401,E402 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401,E402 (fixture)
from tests.launcher.test_mission_gpu_hours import MISSION, run  # noqa: E402
from tests.reporting.test_summarize_batch import receipts  # noqa: F401,E402 (fixture)


def test_a_missions_gpu_hours_are_the_commands(api, tmp_path, monkeypatch, capsys):
    root = tmp_path / "runs"
    monkeypatch.setenv("TRAINING_FRAMEWORK_RUNS", str(root))
    run(root, hours_ago=2, experiment="run/seeds/000", gpus=["GPU-a", "GPU-b"])
    found = api.get(f"/api/v1/missions/{MISSION}/gpu-hours")
    assert found.status_code == 200, found.text
    assert naavik_cli(["gpu-hours", MISSION, "--json"]) == 0
    cli = json.loads(capsys.readouterr().out)
    assert found.json()["runs"] == cli["runs"] and found.json()["gpu_hours"] == pytest.approx(cli["gpu_hours"], abs=0.01)
    assert found.json()["gpu_hours"] == pytest.approx(4, abs=0.05)

    assert api.get("/api/v1/missions/not%20a%20mission/gpu-hours").status_code == 400
    monkeypatch.setenv("TRAINING_FRAMEWORK_RUNS", "off")
    off = api.get(f"/api/v1/missions/{MISSION}/gpu-hours")
    assert (off.status_code, off.json()["code"]) == (404, "registry_off")


def test_a_missions_disk_use_is_read_on_its_host(tmp_path, bridge, here, capsys):
    api, _ = bridge
    batch_dir, receipt = launch(repo(tmp_path / "measured", session(), [1, 2]), here, capsys)
    names = ["cpu/seeds/000", "cpu/seeds/001"]
    wait_for(lambda: all((record(batch_dir, name) or {}).get("finished") for name in names), "both records")
    found = api.get(f"/api/v1/missions/{receipt['batch_id']}/disk-use")
    assert found.status_code == 200, found.text
    assert found.json()["problem"] is None and found.json()["kib"] > 0
    assert sorted(item["experiment"] for item in found.json()["experiments"]) == names


def test_a_comparison_gives_the_tensorboard_command_of_its_sessions(api, mission):  # noqa: F811
    summary = api.get("/api/v1/comparisons/summary", params={"mission": "sweep-1"}).json()
    command = summary["tensorboard_command"]
    assert command.startswith("tensorboard --logdir_spec ")
    import shlex

    spec = shlex.split(command)[2]
    assert _parse_event_files_spec(spec) == {
        os.path.realpath(session["record"]["session_dir"]): session["session_id"] for session in summary["sessions"]}
