"""A step's state (setup, prepare-...) in status: one set of states wherever
it runs, read alike from missions launched before steps were handed over."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

import pytest

from naavik.launcher.ports import LiveStates
from naavik.launcher.ports.local import LocalExecutor, LocalFilesystem
from naavik.launcher.services.status import STEP_STATES, batch_status

TABLE = "index\ttask\tvariant\tconfig\tconfig_hash\n0\tg/e/000\t[]\ttasks/g/e/000/config.yaml\th\n"


def mission(tmp_path, nodes: dict) -> dict:
    batch_dir = tmp_path / "batch"
    (batch_dir / "groups" / "g").mkdir(parents=True)
    (batch_dir / "groups" / "g" / "tasks.tsv").write_text(TABLE)
    nodes.setdefault("group-g", {"status": "submitted", "job_ref": "9", "depends_on": ["setup"]})
    return {"batch_id": "b", "batch_dir": str(batch_dir), "status": "submitted", "nodes": nodes}


def record(receipt, node_id, data):
    directory = Path(receipt["batch_dir"], "nodes", node_id)
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "record.json").write_text(json.dumps(data))


def login_step(receipt, node_id, *, beat_age=0, end=None, waiting=None):
    directory = Path(receipt["batch_dir"], "nodes", node_id, "login")
    directory.mkdir(parents=True)
    beat = directory / "beat"
    beat.write_text("1")
    os.utime(beat, (time.time() - beat_age,) * 2)
    if end is not None:
        (directory / "exit.json").write_text(json.dumps(end))
    if waiting is not None:
        (directory / "waiting").write_text(waiting)


def rows(receipt, live=None) -> dict:
    found = batch_status(receipt, LocalFilesystem(), LocalExecutor(), lambda refs: live or {})
    return {row.name: row for row in found}


def on_login(**more):
    return {"status": "submitted", "job_ref": "login:setup", "location": "login", "log": "logs/setup/login.out",
            "depends_on": [], **more}


# What records and older receipts say, as step states ------------------------------------


@pytest.mark.parametrize("said, state", [("built", "done"), ("prepared", "done"),
                                         ("already ready", "reused"), ("made ready meanwhile", "reused")])
def test_what_a_steps_record_says_is_a_step_state(tmp_path, said, state):
    receipt = mission(tmp_path, {"setup": {"status": "submitted", "job_ref": "8", "depends_on": []}})
    record(receipt, "setup", {"status": said, "location": "/envs/x"})
    row = rows(receipt)["setup"]
    assert (row.state, row.detail) == (state, "/envs/x")


@pytest.mark.parametrize("said, state", [("ran on login", "done"), ("already ready", "reused")])
def test_a_receipt_from_before_says_its_steps_in_the_same_states(tmp_path, said, state):
    receipt = mission(tmp_path, {"setup": {"status": said, "job_ref": None}})
    row = rows(receipt)["setup"]
    # It says nothing of where the step ran: a job.
    assert (row.state, row.location) == (state, "job")


def test_a_failed_step_is_failed_wherever_it_ran(tmp_path):
    receipt = mission(tmp_path, {"setup": on_login()})
    record(receipt, "setup", {"status": "failed", "error": "pip install failed"})
    login_step(receipt, "setup", end={"status": 1, "stopped": None})
    row = rows(receipt)["setup"]
    assert (row.state, row.detail, row.location) == ("failed", "pip install failed", "login")
    assert rows(receipt)["g/e/000"].blocked_by == "setup"


# A step that runs, or waits -------------------------------------------------------------


def test_a_step_job_waits_or_is_held_as_its_scheduler_says(tmp_path):
    receipt = mission(tmp_path, {"setup": {"status": "submitted", "job_ref": "8", "depends_on": [],
                                           "location": "job"}})
    waiting = rows(receipt, LiveStates({"8": "pending"}, {"8": "Priority"}, waiting_for={"8": "priority"}))
    assert (waiting["setup"].state, waiting["setup"].waiting_for) == ("waiting", "priority")
    assert waiting["setup"].queue_state == "pending"        # the scheduler's own word
    held = rows(receipt, LiveStates({"8": "pending"}, {"8": "JobHeldUser"}, waiting_for={"8": "held"}))
    assert (held["setup"].state, held["setup"].waiting_for) == ("held", "held")
    running = rows(receipt, LiveStates({"8": "running"}))
    assert (running["setup"].state, running["setup"].location) == ("running", "job")


def test_a_step_on_the_login_node_runs_or_waits_for_the_one_before(tmp_path):
    receipt = mission(tmp_path, {"setup": on_login(), "prepare-a": on_login(job_ref="login:prepare-a")})
    login_step(receipt, "setup")
    login_step(receipt, "prepare-a", waiting="waiting for setup to finish first")
    found = rows(receipt)
    assert (found["setup"].state, found["setup"].location, found["setup"].live) == ("running", "login", True)
    assert found["setup"].detail == "on the login node" and found["setup"].log == "logs/setup/login.out"
    prepare = found["prepare-a"]
    assert (prepare.state, prepare.waiting_for) == ("waiting", "dependency")
    assert "waiting for setup to finish first" in prepare.detail


def test_a_step_whose_heartbeat_stopped_is_gone(tmp_path):
    receipt = mission(tmp_path, {"setup": on_login()})
    login_step(receipt, "setup", beat_age=600)
    row = rows(receipt)["setup"]
    assert not row.live and row.state == "ended without a record" and "is gone" in row.detail


def test_a_stopped_step_says_why(tmp_path):
    receipt = mission(tmp_path, {"setup": on_login()})
    login_step(receipt, "setup", end={"status": -15, "stopped": "cancelled"})
    assert rows(receipt)["setup"].detail == "cancelled"


def test_a_job_held_for_a_step_that_ended_says_how_to_end_it(tmp_path):
    receipt = mission(tmp_path, {"setup": on_login(releases=["group-g"])})
    receipt["nodes"]["group-g"]["held_until"] = "setup"
    login_step(receipt, "setup", beat_age=600)        # died without releasing it
    live = LiveStates({"9": "pending"}, {"9": "JobHeldUser"}, waiting_for={"9": "held"})
    task = rows(receipt, live)["g/e/000"]
    assert "held until setup succeeds, but setup ended" in task.detail and "naavik cancel b" in task.detail
    login_step_running = mission(tmp_path / "2", {"setup": on_login()})
    login_step_running["nodes"]["group-g"]["held_until"] = "setup"
    login_step(login_step_running, "setup")           # still running: held, as it should be
    assert "naavik cancel" not in rows(login_step_running, live)["g/e/000"].detail


def test_every_step_state_is_one_of_the_set(tmp_path):
    receipt = mission(tmp_path, {"setup": on_login(), "prepare-a": on_login(job_ref="login:prepare-a"),
                                 "prepare-b": {"status": "already ready", "job_ref": None}})
    record(receipt, "setup", {"status": "built", "location": "/envs/x"})
    login_step(receipt, "setup", end={"status": 0, "stopped": None})
    login_step(receipt, "prepare-a", waiting="waiting for setup to finish first")
    found = rows(receipt)
    assert {found[name].state for name in ("setup", "prepare-a", "prepare-b")} <= set(STEP_STATES)
