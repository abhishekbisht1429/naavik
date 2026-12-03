"""A mission's runs are recorded in the mission, and read from its host."""

import json
import shutil
import socket
import time

import pytest

from naavik.cli import main as naavik_cli
from naavik.runs.ids import new_run_id
from naavik.runs.registry import RunWriter, list_runs
from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401 (fixture)

EARLIER = "01BX5ZZKBKACTAV9WEVGEMMVRZ"


@pytest.fixture
def registry(tmp_path, monkeypatch):
    root = tmp_path / "registry"
    monkeypatch.setenv("TRAINING_FRAMEWORK_RUNS", str(root))
    return root


@pytest.fixture
def mission(tmp_path, here, registry, capsys):  # noqa: F811
    batch_dir, receipt = launch(repo(tmp_path, session(), [1, 2]), here, capsys)
    names = ["cpu/seeds/000", "cpu/seeds/001"]
    wait_for(lambda: all((record(batch_dir, name) or {}).get("finished") for name in names), "both records")
    capsys.readouterr()
    return batch_dir, receipt


def asked(capsys, *args, code=0):
    capsys.readouterr()
    assert naavik_cli(list(args)) == code
    return capsys.readouterr()


def test_runs_are_in_the_mission_and_not_in_the_registry(mission, registry, capsys):
    batch_dir, receipt = mission
    assert list_runs(registry)[0] == []
    runs, problems = list_runs(batch_dir / "run_records")
    assert not problems and {run.launch["task"] for run in runs} == {"cpu/seeds/000", "cpu/seeds/001"}
    assert {run.state for run in runs} == {"done"} and all(run.config(batch_dir / "run_records") for run in runs)
    listed = json.loads(asked(capsys, "runs", "list", "--mission", receipt["batch_id"], "--json").out)
    assert {item["run_id"] for item in listed} == {run.run_id for run in runs}
    one = runs[0].run_id
    assert one in asked(capsys, "runs", "show", one, "--mission", receipt["batch_id"]).out
    assert json.loads(asked(capsys, "runs", "show", one, "--mission", receipt["batch_id"], "--json").out)["run_id"] == one
    assert "seed" in asked(capsys, "runs", "diff", *(run.run_id for run in runs), "--mission", receipt["batch_id"]).out
    log = next(p for p in batch_dir.rglob("*") if p.is_file() and f"naavik runs show {one}" in
               p.read_text(errors="ignore"))
    assert f"--mission {receipt['batch_id']}" in log.read_text()


def earlier(registry, mission_id):
    """A run of the mission as an earlier naavik recorded it."""
    run_id = new_run_id(int(time.time() * 1000) - 3600_000)
    writer = RunWriter.create(registry, {"run_id": run_id, "host": socket.gethostname(), "pid": 1,
                                         "launch": {"batch_id": mission_id, "task": "cpu/seeds/000", "attempt": 1}})
    digest = writer.store_config({"seed": 7})
    writer.event("session", index=0, type="training", session_dir="/s", config_sha256=digest, config_sources=[])
    writer.event("finished", status="ok")
    return run_id


def test_runs_an_earlier_naavik_recorded_are_among_them(mission, registry, capsys):
    batch_dir, receipt = mission
    run_id = earlier(registry, receipt["batch_id"])
    earlier(registry, "train-20261129T090000Z-ffffffffffff")               # another mission's
    listed = json.loads(asked(capsys, "runs", "list", "--mission", receipt["batch_id"], "--json").out)
    assert len(listed) == 3 and run_id in {item["run_id"] for item in listed}
    # It is compared with its stored config.
    new = list_runs(batch_dir / "run_records")[0][0].run_id
    assert "seed" in asked(capsys, "runs", "diff", run_id, new, "--mission", receipt["batch_id"]).out


def test_a_mission_without_records_or_directory_gives_the_registrys_and_says_why(mission, registry, capsys):
    batch_dir, receipt = mission
    run_id = earlier(registry, receipt["batch_id"])
    shutil.rmtree(batch_dir / "run_records")
    listed = asked(capsys, "runs", "list", "--mission", receipt["batch_id"], "--json")
    assert [item["run_id"] for item in json.loads(listed.out)] == [run_id] and "problem" not in listed.err
    shutil.rmtree(batch_dir)
    listed = asked(capsys, "runs", "list", "--mission", receipt["batch_id"], "--json")
    assert [item["run_id"] for item in json.loads(listed.out)] == [run_id]
    assert "could not be read" in listed.err


def test_a_record_that_cannot_be_read_is_said(mission, capsys):
    batch_dir, receipt = mission
    broken = list_runs(batch_dir / "run_records")[0][0]
    (broken.directory / "events.jsonl").write_bytes(b"not events\n")
    listed = asked(capsys, "runs", "list", "--mission", receipt["batch_id"], "--json")
    assert broken.run_id in listed.err or any(item["problems"] for item in json.loads(listed.out))


def test_an_unknown_mission_is_an_error_and_a_partial_id_searches_the_registry(registry, capsys):
    run_id = earlier(registry, "train-20261129T090000Z-0123456789ab")
    assert run_id in asked(capsys, "runs", "list", "--mission", "0123456789ab").out
    assert run_id in asked(capsys, "runs", "show", run_id, "--mission", "train-20261129T090000Z-0123456789ab").out
    asked(capsys, "runs", "show", EARLIER, "--mission", "train-20261129T090000Z-0123456789ab", code=2)


def test_recording_turned_off_on_the_host_records_nothing(tmp_path, here, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setenv("TRAINING_FRAMEWORK_RUNS", "off")
    batch_dir, receipt = launch(repo(tmp_path, session(), [1]), here, capsys)
    wait_for(lambda: (record(batch_dir, "cpu/seeds/000") or {}).get("finished"), "the record")
    assert not (batch_dir / "run_records").exists()
    # The mission itself can still be asked.
    assert "no runs" in asked(capsys, "runs", "list", "--mission", receipt["batch_id"]).out


def test_gpu_hours_summaries_and_a_fetched_copy_use_them(mission, capsys, tmp_path):
    batch_dir, receipt = mission
    found = json.loads(asked(capsys, "gpu-hours", receipt["batch_id"], "--json").out)
    assert found["experiments_with_runs"] == 2 and found["registry"].endswith("/run_records")
    run = list_runs(batch_dir / "run_records")[0][0]
    from naavik.reporting.sources import session_roots

    assert session_roots(runs=[run.run_id]) == run.session_dirs
    asked(capsys, "fetch", receipt["batch_id"], "--dest", str(tmp_path / "copy"), "--yes")
    copied = next((tmp_path / "copy").rglob("run_records"))
    assert {r.run_id for r in list_runs(copied)[0]} == {r.run_id for r in list_runs(batch_dir / "run_records")[0]}
    assert list((copied / "configs").glob("*.yaml"))


def test_a_session_gets_its_code_from_the_missions_records(mission):
    from naavik.reporting.sessions import discover_sessions

    batch_dir, receipt = mission
    for path in (batch_dir / "tasks").rglob("record.json"):
        path.unlink()                                          # as while the experiment runs
    sessions = discover_sessions(batch_dir).sessions
    assert sessions and all(item.code and item.code.startswith(receipt["sha"][:12]) for item in sessions)


