"""The mission lock: one operation changes a mission at a time, and the
mission's events (launch, resume, cancel) are written only under it."""

from __future__ import annotations

import pytest

from naavik import events
from naavik.cli import main as naavik_cli
from naavik.launcher.actions.receipts import load_receipt
from naavik.launcher.remote import host_runner
from naavik.launcher.services.mission_events import MissionSubmitted
from naavik.launcher.services.mission_lock import MissionLock, MissionLocked, mission_event_store
from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.launcher.test_events_command import TASK
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401


def everything(store) -> list[events.Event]:
    found, cursor = [], None
    while (result := store.read(cursor)).events:
        found.extend(result.events)
        cursor = result.cursor
    return found


def test_a_second_operation_is_refused_naming_the_holder(tmp_path):
    receipt = tmp_path / "receipts" / "m1.json"
    with MissionLock(receipt, operation="resume"):
        with pytest.raises(MissionLocked, match=r"m1 is being changed by resume \(cli, pid \d+"):
            with MissionLock(receipt, operation="cancel"):
                pass
    with MissionLock(receipt, operation="cancel"):          # free once the first is done
        pass


def test_the_lock_is_released_when_the_operation_fails(tmp_path):
    receipt = tmp_path / "receipts" / "m1.json"
    with pytest.raises(ValueError):
        with MissionLock(receipt, operation="resume") as lock:
            lock.emit(MissionSubmitted(("a/b/000",)))
            raise ValueError("the operation failed")
    with MissionLock(receipt, operation="cancel"):
        pass
    assert [e.data.get("outcome") for e in everything(mission_event_store(receipt))
            if e.type == "writer.closed"] == ["failed"]


def test_mission_events_are_written_only_under_the_lock(tmp_path):
    lock = MissionLock(tmp_path / "receipts" / "m1.json", operation="launch")
    with pytest.raises(RuntimeError, match="only while holding its lock"):
        lock.emit(MissionSubmitted(("a/b/000",)))


def test_an_operation_that_records_nothing_leaves_no_events(tmp_path):
    receipt = tmp_path / "receipts" / "m1.json"
    with MissionLock(receipt, operation="fetch"):
        pass
    assert everything(mission_event_store(receipt)) == []


def test_launch_cancel_and_resume_are_the_missions_events(tmp_path, here, capsys):
    config = session(tmp_path / "progress", max_iterations=1_000_000)
    config["checkpointer"] = {"checkpoint_every": 20}
    batch_dir, receipt = launch(repo(tmp_path, config, [1]), here, capsys)
    receipt_path, _ = load_receipt(batch_dir.name)
    sessions = batch_dir / "tasks" / TASK / "sessions"
    wait_for(lambda: list(sessions.glob("session_*/**/manifest.json")), "a first checkpoint")

    # Another operation holds the mission: cancel is refused, naming it.
    with MissionLock(receipt_path, operation="resume"):
        assert naavik_cli(["cancel", batch_dir.name, "--yes"]) != 0
    assert "is being changed by resume" in capsys.readouterr().err

    assert naavik_cli(["cancel", batch_dir.name, "--yes"]) == 0
    ref = receipt["nodes"]["group-cpu"]["job_ref"]
    wait_for(lambda: record(batch_dir, TASK), "the interrupted task's record")
    wait_for(lambda: not host_runner.ref_alive(ref), "the runner to exit")
    assert naavik_cli(["resume", batch_dir.name, "--yes"]) == 0
    assert naavik_cli(["cancel", batch_dir.name, "--yes"]) == 0
    capsys.readouterr()

    found = [e for e in everything(mission_event_store(receipt_path))
             if not e.type.startswith(("writer.", "mission.launch_"))]
    assert [e.type for e in found] == ["mission.submitted", "mission.cancel_requested",
                                       "mission.experiments_ended", "mission.attempt_started",
                                       "mission.cancel_requested"]
    submitted, cancelled, _, attempt, _ = (e.data for e in found)
    assert submitted["experiments"] == [TASK] and submitted["jobs"]["group-cpu"] == ref
    assert cancelled["jobs"] == [ref]
    assert attempt["attempt"] == 2 and attempt["experiments"] == [TASK]


def test_a_resume_says_first_how_the_experiments_it_submits_again_ended(tmp_path, here, capsys):
    config = session(tmp_path / "progress", max_iterations=1_000_000)
    config["checkpointer"] = {"checkpoint_every": 20}
    batch_dir, receipt = launch(repo(tmp_path, config, [1]), here, capsys)
    receipt_path, _ = load_receipt(batch_dir.name)
    sessions = batch_dir / "tasks" / TASK / "sessions"
    wait_for(lambda: list(sessions.glob("session_*/**/manifest.json")), "a first checkpoint")
    ref = receipt["nodes"]["group-cpu"]["job_ref"]
    assert naavik_cli(["cancel", batch_dir.name, "--yes"]) == 0
    wait_for(lambda: record(batch_dir, TASK), "the interrupted task's record")
    wait_for(lambda: not host_runner.ref_alive(ref), "the runner to exit")
    try:
        assert naavik_cli(["resume", batch_dir.name, "--yes"]) == 0
    finally:
        naavik_cli(["cancel", batch_dir.name, "--yes"])
    capsys.readouterr()

    found = [e for e in everything(mission_event_store(receipt_path)) if e.type.startswith("mission.")]
    ended_at = [e.type for e in found].index("mission.experiments_ended")
    assert found[ended_at + 1].type == "mission.attempt_started"
    ended = found[ended_at].data
    assert ended["experiments"] == [TASK] and ended["attempts"] == {TASK: 1}
    assert ended["states"] == {TASK: "interrupted"} and ended["details"][TASK]
