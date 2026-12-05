"""A mission whose receipt does not record its launch's end: the launch runs
still, was interrupted, or that cannot be told; and looking refuses no one."""

from __future__ import annotations

import builtins
import json
import os
import socket
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

from naavik import events
from naavik.cli import main as naavik_cli
from naavik.launcher.actions.receipts import load_launch
from naavik.launcher.errors import HpcError
from naavik.launcher.services import batches as listing
from naavik.launcher.services.mission_lock import MissionLock, MissionLocked, launch_state, mission_event_store
from naavik.launcher.services.status import BatchFiles, mission_state, summarize, task_rows
from tests.hpc.fakes import Crash, FakeSubmitter
from tests.hpc.services.test_submission import run as submit_it
from tests.hpc.services.test_submission import compile_repo, make_repo, profile_for, two_groups
from tests.launcher.test_login_step import launch as launch_with_step, wait_for

TABLE = "index\ttask\tvariant\tconfig\thash\n0\tg/e/000\t[]\ttasks/g/e/000/config.yaml\tx\n"


def receipt(batch_dir="/nowhere/m1", **extra):
    return {"batch_id": "m1", "batch_dir": str(batch_dir), "status": "submitting", "staged": False,
            "created": "2026-12-04T00:00:00+00:00", "scheduler": "host", "profile": "here",
            "target": {"transport": "local", "host": socket.gethostname()}, "submitted_from": "ws1",
            "nodes": {"setup": {"status": "submitting", "job_ref": None, "job_name": "m1.setup"},
                      "group-g": {"status": "pending", "job_ref": None, "job_name": "m1.group-g",
                                  "depends_on": ["setup"]}}, **extra}


def write(tmp_path, data=None) -> Path:
    path = tmp_path / "submissions" / "m1.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data or receipt()))
    return path


def lock_file(path: Path) -> Path:
    return path.parent.parent / "missions" / "m1" / "lock"


def killed_launch(path: Path) -> None:
    """A launch of another process that was killed while it held the lock."""
    code = textwrap.dedent(f"""
        import os, signal
        from naavik.launcher.services.mission_lock import MissionLock
        with MissionLock({str(path)!r}, operation="launch"):
            os.kill(os.getpid(), signal.SIGKILL)
    """)
    subprocess.run([sys.executable, "-c", code], env=dict(os.environ))


def view(path: Path):
    (found,) = listing.load_receipts(str(path.parent))
    return found


def test_a_launch_holding_the_lock_is_launching(tmp_path):
    path = write(tmp_path)
    with MissionLock(path, operation="launch"):
        found = view(path)
        assert load_launch("m1", path.parent)[2] == "running"
    assert (found.state, found.active, found.launch_notice) == ("launching", True, None)
    assert "launching" in listing.format_views([found], live=False, tasks=False, origins=False)


def test_a_killed_launch_was_interrupted_and_says_where_and_what_to_do(tmp_path):
    path = write(tmp_path)
    killed_launch(path)
    found = view(path)
    assert (found.state, found.launch) == ("submit_interrupted", "interrupted")
    assert "It was at setup" in found.launch_notice
    assert "No job was recorded" in found.launch_notice and "launch it again" in found.launch_notice


def test_an_interrupted_launch_names_the_jobs_it_submitted(tmp_path):
    data = receipt()
    data["nodes"]["setup"] = {"status": "submitted", "job_ref": "7", "job_name": "m1.setup"}
    path = write(tmp_path, data)
    notice = view(path).launch_notice          # it never took a lock: free
    assert "Submitted: setup." in notice and "naavik cancel m1" in notice and "It was at" not in notice


def test_another_operation_holding_the_lock_is_not_the_launch(tmp_path):
    path = write(tmp_path)
    with MissionLock(path, operation="cancel"):
        assert launch_state(path) == "interrupted"


def test_a_lock_released_by_a_launch_that_failed_is_free(tmp_path):
    path = write(tmp_path)
    with pytest.raises(OSError):
        with MissionLock(path, operation="launch"):
            raise OSError("unexpected")
    assert launch_state(path) == "interrupted"


def test_looking_refuses_no_one(tmp_path):
    path = write(tmp_path)
    for _ in range(3):
        launch_state(path)
        with MissionLock(path, operation="launch"):
            assert launch_state(path) == "running"
            assert launch_state(path) == "running"


def test_looking_creates_nothing(tmp_path):
    path = write(tmp_path)
    launch_state(path)
    assert not lock_file(path).parent.exists()


@pytest.mark.parametrize("change", [{"host": "another-machine"}, {"listed_in": "pid:[1]"},
                                    {"listed_in": None}])
def test_a_lock_whose_holder_would_not_be_listed_here_is_unknown(tmp_path, change):
    path = write(tmp_path)
    killed_launch(path)
    text = json.loads(lock_file(path).read_text())
    lock_file(path).write_text(json.dumps({**text, **change}))
    found = view(path)
    assert found.state == "launching_or_interrupted" and found.active is None
    assert "cannot be told from here" in found.launch_notice and "ws1" in found.launch_notice


def test_a_lock_of_an_earlier_version_is_unknown_until_seen_held(tmp_path):
    path = write(tmp_path)
    lock_file(path).parent.mkdir(parents=True)
    lock_file(path).write_text(json.dumps({"operation": "launch", "holder": "cli", "pid": 1,
                                           "host": socket.gethostname(), "since": "x"}))
    assert launch_state(path) == "unknown"
    lock_file(path).write_text("not json")
    assert launch_state(path) == "unknown"


def test_without_the_kernels_list_of_locks_nothing_is_claimed(tmp_path, monkeypatch):
    path = write(tmp_path)
    read_text = Path.read_text

    def no_locks(self, *args, **kwargs):
        if str(self) == "/proc/locks":
            raise FileNotFoundError(self)
        return read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", no_locks)
    with MissionLock(path, operation="launch"):
        assert launch_state(path) == "unknown"


def test_a_launch_that_ends_while_it_is_read_is_seen_ended(tmp_path, monkeypatch):
    """It ends between the first read of its receipt and looking at its lock."""
    path = write(tmp_path)
    opened = builtins.open
    reads = []

    def ends_after_the_first(file, *args, **kwargs):
        if str(file) == str(path):
            reads.append(file)
            if len(reads) == 2:
                path.write_text(json.dumps(receipt(status="submitted")))
        return opened(file, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", ends_after_the_first)
    found = view(path)
    assert found.status == "submitted" and found.launch is None


def test_a_mission_found_only_on_its_host_is_unknown():
    found = listing.BatchView(receipt(), "cluster")
    assert found.state == "launching_or_interrupted"
    assert listing.BatchView(receipt(status="submitted"), "cluster").launch is None


def test_a_scheduler_this_version_does_not_have_does_not_break_the_listing(tmp_path):
    path = write(tmp_path, receipt(scheduler="of-a-later-version"))
    assert "look for a job named m1.setup" in view(path).launch_notice


def test_active_lists_a_launching_mission(tmp_path):
    path = write(tmp_path)
    with MissionLock(path, operation="launch"):
        found = view(path)
    assert listing.select([found], active=True) == [found]
    killed_launch(path)
    assert listing.select([view(path)], active=True) == []


def test_what_a_launch_has_not_submitted_is_not_pending():
    rows = {row.name: row.state for row in task_rows(receipt(), BatchFiles({}, {"g": TABLE}), {})}
    assert rows == {"setup": "submitting", "g/e/000": "not submitted yet"}
    assert [row.state for row in task_rows(receipt(), None, {})][-1] == "not submitted yet"


@pytest.mark.parametrize("launch, state, text", [
    ("running", "launching", "launching"),
    ("interrupted", "submit_interrupted", "submit interrupted (no final status)"),
    ("unknown", "launching_or_interrupted", "launching or interrupted")])
def test_the_state_and_the_phrase_are_the_same_answer(launch, state, text):
    assert mission_state(receipt(), [], launch) == state and summarize(receipt(), [], launch) == text


def test_status_says_launching_then_interrupted(tmp_path, monkeypatch, capsys):
    (tmp_path / "m1").mkdir()
    path = write(tmp_path, receipt(tmp_path / "m1"))
    with MissionLock(path, operation="launch"):
        assert naavik_cli(["status", "m1", "--receipts", str(path.parent)]) == 0
    out = capsys.readouterr().out
    assert "mission m1: launching |" in out and "not submitted yet" in out and "It was at" not in out
    killed_launch(path)
    assert naavik_cli(["status", "m1", "--receipts", str(path.parent)]) == 0
    out = capsys.readouterr().out
    assert "mission m1: submit interrupted" in out and "It was at setup" in out


# A launch, seen while it submits ------------------------------------------------------


@pytest.fixture
def compiled(tmp_path):
    root = make_repo(tmp_path, manifest=two_groups(), requirements=None)
    return compile_repo(root, profile_data=profile_for(tmp_path))


def test_a_launch_is_launching_from_its_first_line_to_its_end_and_names_who_launched_it(compiled, tmp_path):
    seen = []

    def progress(text):
        (found,) = listing.load_receipts(str(tmp_path / "receipts"))
        lock = tmp_path / "missions" / found.batch_id / "lock"
        seen.append((found.state, json.loads(lock.read_text())["holder"]))

    launched = submit_it(compiled, tmp_path, FakeSubmitter(), progress=progress, holder="bridge")
    assert seen and set(seen) == {("launching", "bridge")}
    assert launched.status == "submitted" and launched.path == str(
        tmp_path / "receipts" / f"{compiled.plan.batch_id}.json")


def test_a_ctrl_c_is_never_seen_as_an_end_without_a_record(compiled, tmp_path):
    seen = []

    class Submitter(FakeSubmitter):
        def submit(self, *args):
            if self.submitted:
                raise KeyboardInterrupt
            return super().submit(*args)

        def cancel(self, job_ref):
            seen.extend(found.state for found in listing.load_receipts(str(tmp_path / "receipts")))
            return super().cancel(job_ref)

    with pytest.raises(KeyboardInterrupt):
        submit_it(compiled, tmp_path, Submitter())
    assert seen and set(seen) == {"launching"}


def test_a_launch_of_a_mission_held_by_another_leaves_no_receipt(compiled, tmp_path):
    path = tmp_path / "receipts" / f"{compiled.plan.batch_id}.json"
    with MissionLock(path, operation="launch"):
        with pytest.raises(MissionLocked):
            submit_it(compiled, tmp_path, FakeSubmitter())
    assert not path.exists()


def launch_events(tmp_path, plan):
    store = mission_event_store(tmp_path / "receipts" / f"{plan.batch_id}.json")
    return [(event.type, event.data) for event in events.EventReader(store).read().events
            if event.type.startswith("mission.launch_")]


def test_a_launch_is_its_missions_events_from_its_receipt_to_its_end(compiled, tmp_path):
    told, made = [], []
    submit_it(compiled, tmp_path, FakeSubmitter(), progress=told.append,
              created=lambda receipt: made.append(receipt.data["batch_id"]))
    found = launch_events(tmp_path, compiled.plan)
    assert made == [compiled.plan.batch_id]
    assert [data["text"] for kind, data in found if kind == "mission.launch_progress"] == told and told
    assert found[-1] == ("mission.launch_ended", {"status": "submitted", "error": None})


def test_a_launch_that_fails_says_why_in_its_missions_events(compiled, tmp_path):
    with pytest.raises(HpcError):
        submit_it(compiled, tmp_path, FakeSubmitter(fail_at=0, failure="definite"))
    kind, data = launch_events(tmp_path, compiled.plan)[-1]
    assert kind == "mission.launch_ended" and data["status"] == "failed" and data["error"]


def test_a_launch_that_crashes_records_no_end_and_the_notice_has_its_last_line(compiled, tmp_path):
    told = []
    with pytest.raises(Crash):
        submit_it(compiled, tmp_path, FakeSubmitter(fail_at=1, failure="crash"), progress=told.append)
    assert "mission.launch_ended" not in [kind for kind, _ in launch_events(tmp_path, compiled.plan)]
    (found,) = listing.load_receipts(str(tmp_path / "receipts"))
    assert found.state == "submit_interrupted" and f"The last thing it said: {told[-1]}" in found.launch_notice


def test_what_a_step_prints_is_in_its_log_and_not_in_the_missions_events(tmp_path):
    receipt, _, _ = launch_with_step(tmp_path, "echo a line of the build; exit 1")
    log = Path(receipt.data["batch_dir"], receipt.node("setup")["log"])
    wait_for(lambda: Path(receipt.data["batch_dir"], "nodes/setup/login/exit.json").exists(), "the step's end")
    assert "a line of the build" in log.read_text()
    (receipt_file,) = (tmp_path / "receipts").glob("*.json")
    store = mission_event_store(receipt_file)
    texts = [event.data["text"] for event in events.EventReader(store).read().events
             if event.type == "mission.launch_progress"]
    assert any("started setup on the login node" in text for text in texts)
    assert not any("a line of the build" in text for text in texts)
