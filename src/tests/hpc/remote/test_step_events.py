"""A step's own events (`nodes/<step>/events.jsonl`): written by the step
itself wherever it runs, by the generated bootstrap (standard library and
the bundled `naavik.events` only), by the prepare runner, and by a login
step for the jobs it releases. They notify; writing them never fails it."""

from __future__ import annotations

import ast
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from naavik.events import EventReader, FileStore
from naavik.launcher.ports.local import LocalFilesystem
from naavik.launcher.remote.bootstrap import render_bootstrap, render_login_step
from naavik.launcher.remote.lease import write_marker
from naavik.launcher.remote.prepare import run_prepare
from naavik.launcher.remote.step_events import STEP_OUTCOMES, StepEvents, StepStage, step_store
from tests.hpc.remote import test_prepare
from tests.hpc.remote.test_bootstrap import make_cluster_batch, record, run_bootstrap

BUILD_STAGES = ["wait_for_lease", "create_environment", "install_requirements", "check_requirements",
                "preflight", "mark_ready"]


def step_events(batch_dir, node_id):
    """(type, data) of the step's events, without the writers' own."""
    found = EventReader(FileStore(step_store(str(batch_dir), node_id))).read().events
    return [(event.type, event.data) for event in found if event.type.startswith("step.")]


def stages(found):
    """Each stage that ended, with how."""
    return [(data["stage"], data["outcome"]) for kind, data in found if kind == "step.stage_ended"]


def ready_already(plan):
    write_marker(LocalFilesystem(), plan.environment["location"], plan.environment["key"])


# The bootstrap ------------------------------------------------------------------------


def test_a_build_says_each_of_its_stages_and_how_it_ended(tmp_path):
    plan = make_cluster_batch(tmp_path, "dependency")
    assert run_bootstrap(plan, SLURM_JOB_ID="4711").returncode == 0
    found = step_events(plan.batch_dir, "setup")
    kind, started = found[0]
    assert kind == "step.started"
    assert (started["step"], started["location"], started["job_ref"]) == ("setup", "job", "4711")
    assert stages(found) == [(stage, "done") for stage in BUILD_STAGES]
    assert all(data["seconds"] >= 0 for kind, data in found if kind == "step.stage_ended")
    assert found[-1] == ("step.finished", {"outcome": "done", "error": None})
    # Launched again: the environment is reused, the same store goes on.
    assert run_bootstrap(plan).returncode == 0
    again = step_events(plan.batch_dir, "setup")
    assert again[:len(found)] == found and again[-1][1]["outcome"] == "reused"
    assert stages(again[len(found):]) == []


def test_a_failed_install_ends_its_stage_and_the_step_failed(tmp_path):
    plan = make_cluster_batch(tmp_path, "dependency")
    for wheel in (tmp_path / "wheels").iterdir():
        wheel.unlink()
    assert run_bootstrap(plan).returncode == 1
    found = step_events(plan.batch_dir, "setup")
    assert stages(found)[-1] == ("install_requirements", "failed")
    kind, finished = found[-1]
    assert kind == "step.finished" and finished["outcome"] == "failed"
    assert finished["error"] == record(plan)["error"]


def test_a_store_that_cannot_be_written_never_fails_the_step(tmp_path):
    plan = make_cluster_batch(tmp_path, "dependency")
    ready_already(plan)
    Path(step_store(plan.batch_dir, "setup")).mkdir(parents=True)     # not a file: cannot be written
    result = run_bootstrap(plan)
    assert result.returncode == 0 and record(plan)["status"] == "already ready"
    assert "events:" in result.stdout + result.stderr


def test_the_bundled_events_need_no_naavik_on_the_host(tmp_path):
    plan = make_cluster_batch(tmp_path, "dependency")
    ready_already(plan)
    # Isolated (-I): no naavik importable, only the generated file.
    result = subprocess.run([sys.executable, "-I", f"{plan.batch_dir}/bootstrap.py", "--plan",
                             f"{plan.batch_dir}/plan.json"], capture_output=True, text=True, cwd=tmp_path)
    assert result.returncode == 0, result.stderr
    assert step_events(plan.batch_dir, "setup")[-1][1]["outcome"] == "reused"


@pytest.mark.skipif(shutil.which("python3.8") is None, reason="no python3.8 on this machine")
def test_the_bootstrap_writes_its_events_under_python_3_8(tmp_path):
    plan = make_cluster_batch(tmp_path, "dependency")
    ready_already(plan)
    result = subprocess.run([shutil.which("python3.8"), "-I", f"{plan.batch_dir}/bootstrap.py", "--plan",
                             f"{plan.batch_dir}/plan.json"], capture_output=True, text=True, cwd=tmp_path)
    assert result.returncode == 0, result.stderr
    assert step_events(plan.batch_dir, "setup")[-1][1]["outcome"] == "reused"


@pytest.mark.parametrize("render", [render_bootstrap, render_login_step])
def test_each_bundle_with_events_is_python_3_8(render):
    ast.parse(render(), feature_version=(3, 8))


# The prepare runner ----------------------------------------------------------------------


def test_a_prepare_step_says_its_stages_too(tmp_path):
    plan = test_prepare.batch(tmp_path, [sys.executable, "-c", test_prepare.MAKE_DIR, "{path}"])
    assert run_prepare(f"{plan.batch_dir}/plan.json", "prepare-inat-0") == 0
    found = step_events(plan.batch_dir, "prepare-inat-0")
    assert found[0][0] == "step.started" and found[0][1]["step"] == "prepare-inat-0"
    assert stages(found) == [("wait_for_lease", "done"), ("prepare_data", "done"), ("mark_ready", "done")]
    assert found[-1][1]["outcome"] == "done"


def test_a_failing_prepare_command_fails_its_stage(tmp_path):
    plan = test_prepare.batch(tmp_path, [sys.executable, "-c", "raise SystemExit(4)", "{path}"])
    assert run_prepare(f"{plan.batch_dir}/plan.json", "prepare-inat-0") == 1
    found = step_events(plan.batch_dir, "prepare-inat-0")
    assert stages(found)[-1] == ("prepare_data", "failed")
    assert found[-1][1]["outcome"] == "failed" and "exited 4" in found[-1][1]["error"]


# The writer itself ---------------------------------------------------------------------


def test_a_stage_that_raises_is_ended_failed_and_the_error_goes_on(tmp_path):
    events = StepEvents(str(tmp_path), "setup")
    with pytest.raises(RuntimeError):
        with events.stage(StepStage.PREFLIGHT, {"python": "3.12"}) as details:
            details["checked"] = 3
            raise RuntimeError("bad")
    events.finished("failed", "RuntimeError: bad")
    found = step_events(tmp_path, "setup")
    assert found[-2] == ("step.stage_ended", {"stage": "preflight", "outcome": "failed",
                                             "seconds": found[-2][1]["seconds"],
                                             "details": {"python": "3.12", "checked": 3}})


def test_a_step_ends_only_as_status_shows_its_state(tmp_path):
    events = StepEvents(str(tmp_path), "setup")
    with pytest.raises(ValueError, match="done, reused, failed, cancelled"):
        events.finished("built")
    assert STEP_OUTCOMES == ("done", "reused", "failed", "cancelled")
    events.close()


def test_a_job_of_a_scheduler_without_a_job_variable_says_no_reference(tmp_path, monkeypatch):
    monkeypatch.setenv("SLURM_JOB_ID", "4711")       # not the builtin scheduler's
    events = StepEvents(str(tmp_path), "setup")
    events.started("setup", "job", "host")
    events.close()
    (kind, data), = step_events(tmp_path, "setup")
    assert (data["location"], data["job_ref"], data["process"]) == ("job", None, None)


def test_a_step_on_the_login_node_says_where_it_runs(tmp_path):
    events = StepEvents(str(tmp_path), "setup")
    events.started("setup", "login", "host")
    events.close()
    (kind, data), = step_events(tmp_path, "setup")
    assert (data["location"], data["job_ref"]) == ("login", None) and data["process"]["pid"]


# The login step ----------------------------------------------------------------------------


def test_a_login_step_records_the_jobs_it_dealt_with(tmp_path):
    from tests.launcher.test_login_step_dependents import start_step, step_end

    batch = tmp_path / "batch"
    batch.mkdir()
    # A reference no runner has: its release fails, and that is said too.
    end = step_end(start_step(batch, "setup", "true", release=["999"]))
    assert end["dependents"]["action"] == "release"
    (kind, data), = step_events(batch, "setup")
    assert kind == "step.released" and data["action"] == "release" and "999" in data["results"]
    assert data["results"]["999"]["ok"] is False
