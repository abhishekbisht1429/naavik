"""One experiment of a launch is resumed (or extended) while the launch's others still run: a named one
needs its own job, and the steps before it, to have ended; with none named, every job of the launch."""

from __future__ import annotations

import json

import pytest

from naavik.cli import main as naavik_cli
from naavik.launcher.errors import HpcError
from naavik.launcher.ports.local import LocalExecutor
from naavik.launcher.remote import host_runner
from naavik.launcher.services import control
from naavik.launcher.services import resume as resuming
from naavik.launcher.services.status import fetch_batches, task_rows
from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.hpc.test_logs_and_status import _batch
from tests.launcher.test_control import _status, _two_tasks
from tests.launcher.test_host_end_to_end import here, record, wait_for  # noqa: F401 (fixture)
from tests.launcher.test_step_states import login_step, on_login

RUNS_ON, STOPPED = "cpu/seeds/000", "cpu/seeds/001"


def said(capsys, *command) -> tuple[int, str]:
    capsys.readouterr()
    code = naavik_cli(list(command))
    out = capsys.readouterr()
    return code, out.out + out.err


def test_a_cancelled_experiment_runs_again_while_another_of_its_launch_goes_on(tmp_path, here, capsys):
    batch_dir, receipt = _two_tasks(tmp_path, here, capsys)            # 000 runs on, 001 waits its turn
    launch = batch_dir.name
    first = receipt["nodes"]["group-cpu"]["job_ref"]

    def element(ref, index):
        return host_runner.read_job(host_runner.state_dir(), ref)["elements"][index]

    # Still queued itself, it is refused; so is one that runs.
    code, out = said(capsys, "resume", launch, "--experiment", STOPPED, "--experiment", RUNS_ON, "--restart", "--yes")
    assert code == 2 and f"'{STOPPED}' is still pending (job {first}_1" in out and f"'{RUNS_ON}' is still running" in out

    assert naavik_cli(["cancel", launch, "--experiment", STOPPED, "--yes"]) == 0
    wait_for(lambda: element(first, "1") == "cancelled", "the runner to drop 001")
    code, out = said(capsys, "resume", launch, "--restart", "--yes")
    assert code == 2 and "still has jobs in the queue" in out and "--experiment" in out          # the whole launch waits

    code, out = said(capsys, "resume", launch, "--experiment", STOPPED, "--restart", "--yes")
    assert code == 0, out
    assert "note: 1 other experiment of this launch is still queued or running, and not touched" in out
    assert "note: job cpu: at most 1 of this attempt at once, beside those still queued or running" in out
    wait_for(lambda: "exit_status" in (record(batch_dir, STOPPED) or {}), "001's record")
    assert (record(batch_dir, STOPPED)["exit_status"], record(batch_dir, STOPPED)["attempt"]) == (0, 2)

    # Each is read by its own latest attempt, and the first went on untouched.
    states = _status(launch, capsys)
    assert " running " in states[RUNS_ON] and " done " in states[STOPPED] and "(attempt 2)" in states[STOPPED]
    assert element(first, "0") == "running"
    recorded = json.loads((batch_dir / "receipt.json").read_text())
    second = recorded["nodes"]["group-cpu.resume-2"]
    assert second["tasks"] == [1]
    code, out = said(capsys, "logs", launch, STOPPED)
    assert code == 0 and f"task {STOPPED}" in out
    wait_for(lambda: not host_runner.ref_alive(second["job_ref"]), "the second attempt's job to end")
    assert naavik_cli(["cancel", launch, "--yes"]) == 0
    wait_for(lambda: not host_runner.ref_alive(first), "the first job to end")


# -- which may be named ---------------------------------------------------------------------------------


def selecting(batch, live, names, select=resuming.select_tasks):
    files = fetch_batches(LocalExecutor(), [batch["batch_dir"]])[batch["batch_dir"]]
    return [c.task for c in select(batch, task_rows(batch, files, live), resuming.task_index(files.tables), names)]


def test_a_named_one_is_chosen_whatever_the_others_do_unless_its_own_job_is_queued(tmp_path):
    batch = _batch(tmp_path)
    live = {"9": "running", "9_0": "running", "9_3": "running"}
    assert selecting(batch, live, ["g/e/002"]) == ["g/e/002"]
    with pytest.raises(HpcError, match=r"'g/e/003' is still running \(job 9_3\); cancel it, or wait"):
        selecting(batch, live, ["g/e/002", "g/e/003"])
    with pytest.raises(HpcError, match=r"'g/e/003' is still pending"):
        selecting(batch, {"9_[2-3%1]": "pending"}, ["g/e/003"])
    # Its record is written before its job ends.
    with pytest.raises(HpcError, match=r"'g/e/002' has stopped \(interrupted\) but its job is still ending"):
        selecting(batch, {"9_2": "completing"}, ["g/e/002"])
    assert selecting(batch, {"9_2": "completed"}, ["g/e/002"]) == ["g/e/002"]


def test_a_finished_one_is_extended_beside_the_others_once_its_own_job_ended(tmp_path):
    batch = _batch(tmp_path)
    assert selecting(batch, {"9_3": "running"}, ["g/e/000"], resuming.select_finished) == ["g/e/000"]
    with pytest.raises(HpcError, match=r"cannot extend: 'g/e/000' has stopped \(done\) but its job is still ending"):
        selecting(batch, {"9_0": "completing"}, ["g/e/000"], resuming.select_finished)


@pytest.mark.parametrize("steps_recorded", [True, False])
def test_one_whose_steps_have_not_ended_is_refused(tmp_path, steps_recorded):
    batch = _batch(tmp_path)
    batch["nodes"]["prepare-a"] = {"status": "submitted", "job_ref": "8", "depends_on": ["setup"]}
    batch["nodes"]["prepare-b"] = {"status": "submitted", "job_ref": "7", "depends_on": ["setup"]}
    if steps_recorded:
        batch["nodes"]["group-g"]["depends_on"] = ["setup", "prepare-a"]
        assert selecting(batch, {"7": "running"}, ["g/e/002"]) == ["g/e/002"]             # another job's step
    with pytest.raises(HpcError, match="'g/e/002' runs after prepare-a, which is still running; wait until it ends"):
        selecting(batch, {"8": "running"}, ["g/e/002"])
    assert selecting(batch, {}, ["g/e/002"]) == ["g/e/002"]


def test_two_attempts_running_at_once_are_each_read_and_cancelled_as_their_own(tmp_path):
    batch = _batch(tmp_path)
    batch["nodes"]["group-g.resume-2"] = {"status": "submitted", "job_ref": "12", "attempt": 2, "group": "g", "tasks": [2]}
    live = {"9": "running", "9_3": "running", "12": "running", "12_2": "running"}
    files = fetch_batches(LocalExecutor(), [batch["batch_dir"]])[batch["batch_dir"]]
    states = {row.name: (row.state, row.detail, row.attempt) for row in task_rows(batch, files, live)}
    assert states["g/e/002"] == ("running", "job 12_2 (attempt 2)", 2) and states["g/e/003"] == ("running", "job 9_3", 1)
    chosen, _ = control.to_cancel(batch, files.tables, ["g/e/002", "g/e/003"], live)
    assert [item.job_ref for item in chosen] == ["12_2", "9_3"]
    everything, _ = control.to_cancel(batch, files.tables, [], live)
    assert [item.job_ref for item in everything] == ["9", "12"]


def test_one_whose_setup_still_runs_on_the_login_node_is_refused(tmp_path):
    batch = _batch(tmp_path)
    (tmp_path / "batch" / "nodes" / "setup" / "record.json").unlink()
    batch["nodes"]["setup"] = on_login()
    batch["nodes"]["group-g"]["depends_on"] = ["setup"]
    login_step(batch, "setup")
    with pytest.raises(HpcError, match="'g/e/002' runs after setup, which is still running; wait until it ends"):
        selecting(batch, {}, ["g/e/002"])
