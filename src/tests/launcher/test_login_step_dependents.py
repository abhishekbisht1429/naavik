"""A step on the login node and the jobs that wait for it: run detached
(`login_step.py`, as staged), it waits for the login steps it runs after,
then releases the held jobs that wait for it when it succeeds and cancels
them otherwise, whatever the scheduler. Real processes on this machine; the
builtin scheduler's runner, and a fake Slurm."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from naavik.hpc.slurm_submitter import SlurmSubmitter
from naavik.launcher.compile.plan import JobNode
from naavik.launcher.errors import HpcError
from naavik.launcher.ports import SubmissionFailed
from naavik.launcher.ports.local import LocalExecutor, LocalFilesystem
from naavik.launcher.remote.bootstrap import render_login_step
from naavik.launcher.services.login_step import LoginSubmitter, login_ref
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.launcher.test_host_runner import CONTEXT, host, intervals, job, submit_held, wait_final  # noqa: F401

TIMEOUT = 60


def start_step(batch, name, command, *, after=(), release=(), scheduler="host"):
    """Start login step `name` running `command` (shell), as the launch
    does: its dependents written beside it, then started detached."""
    (batch / "login_step.py").write_text(render_login_step())
    directory = batch / "nodes" / name / "login"
    dependents = batch / "nodes" / name / "dependents.json"
    dependents.parent.mkdir(parents=True, exist_ok=True)
    dependents.write_text(json.dumps({
        "scheduler": scheduler, "batch_dir": str(batch), "release": list(release),
        "after": [str(batch / "nodes" / before / "login") for before in after]}))
    result = subprocess.run(
        [sys.executable, str(batch / "login_step.py"), "--dependents", str(dependents), str(directory),
         str(batch / "logs" / name / "login.out"), "sh", "-c", command],
        capture_output=True, text=True, timeout=TIMEOUT)
    assert result.returncode == 0, result.stderr
    return directory


def step_end(directory):
    deadline = time.monotonic() + TIMEOUT
    while not (directory / "exit.json").exists():
        assert time.monotonic() < deadline, f"{directory} did not end"
        time.sleep(0.1)
    return json.loads((directory / "exit.json").read_text())


def test_a_step_that_succeeds_releases_the_held_jobs_that_wait_for_it(host):
    batch, started = host
    held = submit_held(batch, started, job(batch, "train", "true", elements=range(2)))
    end = step_end(start_step(batch, "setup", "sleep 1", release=[held]))
    assert end["status"] == 0 and end["stopped"] is None
    assert end["dependents"]["action"] == "release" and end["dependents"]["results"][held]["ok"]
    assert wait_final(held)["elements"] == {"0": "completed", "1": "completed"}


def test_a_step_that_fails_cancels_the_held_jobs_that_wait_for_it(host):
    batch, started = host
    held = submit_held(batch, started, job(batch, "train", "true"))
    end = step_end(start_step(batch, "setup", "exit 3", release=[held]))
    assert end["status"] == 3 and end["dependents"]["action"] == "cancel"
    assert wait_final(held)["elements"] == {"0": "cancelled"}
    assert ("train", 0) not in intervals(batch)
    assert f"cancel job {held}" in (batch / "logs" / "setup" / "login.out").read_text()


def test_a_step_runs_only_after_the_steps_it_runs_after_succeeded(host):
    batch, started = host
    stamps = batch / "stamps"
    held = submit_held(batch, started, job(batch, "train", "true"))
    first = start_step(batch, "setup", f"sleep 1; echo setup $(date +%s.%N) >> {stamps}")
    second = start_step(batch, "prepare", f"echo prepare $(date +%s.%N) >> {stamps}",
                        after=["setup"], release=[held])
    assert step_end(first)["status"] == 0 and step_end(second)["status"] == 0
    order = [line.split()[0] for line in stamps.read_text().splitlines()]
    assert order == ["setup", "prepare"]
    assert wait_final(held)["elements"] == {"0": "completed"}


def test_a_step_after_one_that_failed_does_not_run_and_cancels_its_jobs(host):
    batch, started = host
    held = submit_held(batch, started, job(batch, "train", "true"))
    step_end(start_step(batch, "setup", "exit 1"))
    second = start_step(batch, "prepare", f"touch {batch}/prepared", after=["setup"], release=[held])
    end = step_end(second)
    assert end["status"] == 1 and end["stopped"] == "not run: setup, which it runs after, did not succeed"
    assert not (batch / "prepared").exists()
    assert wait_final(held)["elements"] == {"0": "cancelled"}


def test_a_step_cancelled_while_it_waits_for_another_cancels_its_jobs(host):
    batch, started = host
    held = submit_held(batch, started, job(batch, "train", "true"))
    first = start_step(batch, "setup", "sleep 30")
    second = start_step(batch, "prepare", f"touch {batch}/prepared", after=["setup"], release=[held])
    (second / "cancel").touch()
    end = step_end(second)
    assert end["stopped"] == "cancelled" and end["dependents"]["action"] == "cancel"
    assert not (batch / "prepared").exists()
    assert wait_final(held)["elements"] == {"0": "cancelled"}
    (first / "cancel").touch()
    assert step_end(first)["stopped"] == "cancelled"


def test_a_step_releases_slurm_jobs_the_same_way(tmp_path, fake_cluster):  # noqa: F811
    batch = tmp_path / "batch"
    batch.mkdir()
    submitter = SlurmSubmitter(LocalExecutor())
    node = JobNode(id="train", kind="task_set", location="job", depends_on=(), context=CONTEXT, group="g")
    held = submitter.submit(node, "/s", [], held=True)
    end = step_end(start_step(batch, "setup", "true", release=[held], scheduler="slurm"))
    assert end["dependents"]["results"][held]["ok"]
    assert (fake_cluster / "released").read_text().split() == [held]


# The login node as a submitter ---------------------------------------------------------------


def login_submitter(batch):
    return LoginSubmitter(str(batch), "host", LocalExecutor(), LocalFilesystem(), protocol_version=2)


def step_node(node_id, kind="prepare"):
    return JobNode(id=node_id, kind=kind, location="login", depends_on=(), context=CONTEXT)


def test_a_login_step_is_never_held_and_never_waits_for_a_job(tmp_path):
    submitter = login_submitter(tmp_path)
    with pytest.raises(HpcError, match="never held"):
        submitter.submit(step_node("prepare"), "", [], held=True)
    with pytest.raises(HpcError, match="cannot wait for job"):
        submitter.submit(step_node("prepare"), "", ["5001"])
    assert not submitter.release(login_ref("prepare")).ok


def test_a_login_step_that_cannot_start_is_a_definite_failure(tmp_path):
    # No login_step.py staged: the start command fails, so nothing runs.
    submitter = login_submitter(tmp_path)
    with pytest.raises(SubmissionFailed, match="could not be started"):
        submitter.submit(step_node("prepare"), "", [], releases=["h1.2"])
    written = json.loads((tmp_path / "nodes" / "prepare" / "dependents.json").read_text())
    assert written == {"after": [], "batch_dir": str(tmp_path), "release": ["h1.2"], "scheduler": "host"}


def test_cancelling_a_login_step_asks_it_to_stop(tmp_path):
    # Cancelling needs no protocol version (`naavik cancel` knows the receipt only).
    submitter = LoginSubmitter(str(tmp_path), "host", LocalExecutor(), LocalFilesystem())
    (tmp_path / "nodes" / "setup" / "login").mkdir(parents=True)
    assert submitter.cancel(login_ref("setup")).ok
    assert (tmp_path / "nodes" / "setup" / "login" / "cancel").exists()
