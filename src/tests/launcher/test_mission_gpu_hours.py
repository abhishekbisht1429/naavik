"""`naavik gpu-hours`: a mission's GPU time, from the run records of its
experiments' runs (every attempt) in this machine's run registry."""

import json
import os
import shutil
import socket
import time

import pytest

from naavik.cli import main as naavik_cli
from naavik.launcher.remote.runtime import process_start_time
from naavik.runs.ids import new_run_id
from naavik.runs.registry import RunWriter, list_runs
from tests.hpc.test_end_to_end import environment  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401 (fixture)

MISSION = "train-20261129T090000Z-0123456789ab"
HOUR_MS = 3600 * 1000


@pytest.fixture
def registry(tmp_path, monkeypatch):
    root = tmp_path / "runs"
    monkeypatch.setenv("TRAINING_FRAMEWORK_RUNS", str(root))     # the name the suite isolates it by
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    return root


def run(root, *, hours_ago, experiment, attempt=1, gpus=(), cpu_ranks=0, finished=True, mission=MISSION,
        here=False):
    """A run of `experiment` that started `hours_ago`; its workers on the
    GPUs (uuids) `gpus` and `cpu_ranks` more on CPUs; finished, or not."""
    run_id = new_run_id(int(time.time() * 1000 - hours_ago * HOUR_MS))
    record = {"run_id": run_id, "launch": {"batch_id": mission, "task": experiment, "attempt": attempt},
              "host": socket.gethostname() if here else "elsewhere", "pid": os.getpid(),
              "process_start_time": process_start_time(os.getpid()) if here else None}
    writer = RunWriter.create(root, record)
    for rank, uuid in enumerate(gpus):
        writer.event("worker", rank=rank, facts={"device": f"cuda:{rank}", "uuid": uuid})
    for rank in range(len(gpus), len(gpus) + cpu_ranks):
        writer.event("worker", rank=rank, facts={"device": "cpu"})
    if finished:
        writer.event("finished", status="ok")
    return run_id


def gpu_hours(capsys, *args):
    capsys.readouterr()
    assert naavik_cli(["gpu-hours", MISSION, "--json", *args]) == 0
    return json.loads(capsys.readouterr().out)


def test_gpu_hours_count_the_gpus_each_run_used_over_its_time_in_every_attempt(registry, capsys):
    first = run(registry, hours_ago=3, experiment="run/seeds/000", gpus=["GPU-a", "GPU-b"])
    again = run(registry, hours_ago=1, experiment="run/seeds/000", attempt=2, gpus=["GPU-a", "GPU-a"])
    on_cpu = run(registry, hours_ago=2, experiment="run/seeds/001", cpu_ranks=2)
    run(registry, hours_ago=2, experiment="run/seeds/000", gpus=["GPU-z"], mission="train-20261129T090000Z-ffffffffffff")

    found = gpu_hours(capsys)
    by_run = {item["run_id"]: item for item in found["runs"]}
    assert set(by_run) == {first, again, on_cpu}                       # another mission's run is not counted
    assert (by_run[first]["gpus"], by_run[first]["attempt"]) == (2, 1)
    assert by_run[first]["gpu_hours"] == pytest.approx(6, abs=0.05)    # 2 GPUs x ~3 hours
    assert by_run[again]["gpus"] == 1                                  # two ranks on one GPU: one GPU
    assert by_run[again]["gpu_hours"] == pytest.approx(1, abs=0.05)
    assert (by_run[on_cpu]["gpus"], by_run[on_cpu]["gpu_hours"]) == (0, 0)
    assert not any(item["open_ended"] for item in found["runs"])
    assert found["gpu_hours"] == pytest.approx(7, abs=0.1)
    assert (found["experiments_with_runs"], found["experiment_count"]) == (2, None)   # no receipt here
    assert [item["experiment"] for item in found["runs"]] == ["run/seeds/000", "run/seeds/000", "run/seeds/001"]

    capsys.readouterr()
    assert naavik_cli(["gpu-hours", MISSION]) == 0
    lines = capsys.readouterr().out
    assert f"{MISSION}: 7.0" in lines and "2 experiments" in lines and first in lines


def test_a_run_without_its_end_counts_to_now_or_to_its_last_event_and_says_so(registry, capsys):
    running = run(registry, hours_ago=2, experiment="run/seeds/000", gpus=["GPU-a"], finished=False, here=True)
    lost = run(registry, hours_ago=2, experiment="run/seeds/001", gpus=["GPU-b"], finished=False)

    by_run = {item["run_id"]: item for item in gpu_hours(capsys)["runs"]}
    assert (by_run[running]["state"], by_run[running]["open_ended"]) == ("running", True)
    assert by_run[running]["gpu_hours"] == pytest.approx(2, abs=0.05)  # to now
    assert by_run[lost]["open_ended"] is True and by_run[lost]["state"] != "running"
    assert by_run[lost]["gpu_hours"] == pytest.approx(2, abs=0.05)     # its last event: written just now


def test_a_mission_with_no_run_here_has_none_and_a_bad_id_or_a_registry_turned_off_is_an_error(registry, capsys, monkeypatch):
    found = gpu_hours(capsys)
    assert (found["gpu_hours"], found["runs"], found["experiments_with_runs"]) == (0, [], 0)
    assert naavik_cli(["gpu-hours", "not a mission"]) != 0
    monkeypatch.setenv("TRAINING_FRAMEWORK_RUNS", "off")
    assert naavik_cli(["gpu-hours", MISSION]) != 0
    assert "turned off" in capsys.readouterr().err


def test_a_real_missions_runs_are_found_and_the_experiments_without_one_counted(tmp_path, here, capsys, monkeypatch):  # noqa: F811
    from tests.hpc.test_end_to_end import session
    from tests.launcher.test_host_end_to_end import launch, record, repo, wait_for

    root = tmp_path / "runs"
    monkeypatch.setenv("TRAINING_FRAMEWORK_RUNS", str(root))
    batch_dir, receipt = launch(repo(tmp_path, session(), [1, 2]), here, capsys)
    mission = receipt["batch_id"]
    names = ["cpu/seeds/000", "cpu/seeds/001"]
    wait_for(lambda: all((record(batch_dir, name) or {}).get("finished") for name in names), "both records")

    capsys.readouterr()
    assert naavik_cli(["gpu-hours", mission, "--json"]) == 0
    found = json.loads(capsys.readouterr().out)
    assert sorted(item["experiment"] for item in found["runs"]) == names
    assert all(item["gpus"] == 0 and item["gpu_hours"] == 0 and not item["open_ended"] for item in found["runs"])
    assert (found["experiments_with_runs"], found["experiment_count"]) == (2, 2)

    runs, _ = list_runs(batch_dir / "run_records")
    for each in runs:                                                   # as if it ran on a host not synced
        if each.launch.get("task") == "cpu/seeds/001":
            shutil.rmtree(each.directory)
    capsys.readouterr()
    assert naavik_cli(["gpu-hours", mission]) == 0
    assert "1 experiments have no run here; `naavik runs sync`" in capsys.readouterr().out
