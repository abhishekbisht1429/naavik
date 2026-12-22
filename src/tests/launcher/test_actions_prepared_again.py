"""A prepared action is done only as it was prepared: run, it prepares
itself again (under the mission lock when it changes the mission) and
refuses, doing nothing, when it would now do something else. And an
action can be cancelled between its steps."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from tests.hpc.fake_cluster import fake_cluster, submitted_jobs  # noqa: F401 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.launcher.test_actions import _Facts, host  # noqa: F401 (fixture)
from tests.launcher.test_control import _two_tasks
from tests.launcher.test_host_end_to_end import here, repo, wait_for  # noqa: F401 (fixture)
from tests.launcher.test_local_target import launched  # noqa: F401 (fixture)
from naavik.launcher.actions.cancellation import Cancellation, OperationCancelled, check
from naavik.launcher.actions.experiments import (
    cancel_jobs,
    fetch_sessions,
    prepare_cancel,
    prepare_fetch,
    prepare_resume,
    resume_experiments,
)
from naavik.launcher.actions.hosts import HostSelection, load_host
from naavik.launcher.actions.missions import compile_mission, launch_mission
from naavik.launcher.__main__ import check_upload_source
from naavik.launcher.actions.receipts import load_receipt
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.errors import HpcError, PlanChanged
from naavik.launcher.remote import host_runner
from naavik.launcher.services.resume import ResourceChanges


def _cancel_plan(mission: str):
    return prepare_cancel(mission, receipts_dir=None, selection=HostSelection(),
                          report=RecordingReporter())


# -- preparing again -------------------------------------------------------------------


@pytest.fixture
def running(tmp_path, here, capsys):
    """A mission on this machine whose job runs until it is cancelled:
    (its id, its receipt file); cancelled at the end, whatever happened."""
    batch_dir, receipt = _two_tasks(tmp_path, here, capsys)
    receipt_file, _ = load_receipt(batch_dir.name, None)
    yield batch_dir.name, receipt_file
    plan = _cancel_plan(batch_dir.name)
    if plan.chosen:
        cancel_jobs(plan, report=RecordingReporter())
    ref = receipt["nodes"]["group-cpu"]["job_ref"]
    wait_for(lambda: not host_runner.ref_alive(ref), "the mission's job to end")


def test_a_cancel_prepared_before_another_cancel_is_refused_and_changes_nothing(running):
    mission, receipt_file = running
    earlier, later = _cancel_plan(mission), _cancel_plan(mission)
    assert earlier.would_do and earlier.would_do == later.would_do
    cancel_jobs(later, report=RecordingReporter())
    after_the_other = receipt_file.read_bytes()

    with pytest.raises(PlanChanged, match=f"{mission} changed since this was prepared") as refused:
        cancel_jobs(earlier, report=RecordingReporter())
    assert "no longer: " in str(refused.value) and "nothing was done" in str(refused.value)
    assert receipt_file.read_bytes() == after_the_other


def test_a_cancel_whose_mission_is_as_prepared_cancels_and_records_each_job(running):
    mission, receipt_file = running
    plan = _cancel_plan(mission)
    outcomes = cancel_jobs(plan, report=RecordingReporter())
    assert [outcome.item.job_ref for outcome in outcomes] == [item.job_ref for item in plan.chosen]
    recorded = json.loads(receipt_file.read_text())
    assert all(recorded["nodes"][item.node_id].get("cancel") for item in plan.chosen)


@pytest.fixture
def nothing_queued(tmp_path, monkeypatch):
    """`fetch` asks for all the user's jobs (`squeue --user`), which the
    shared fake does not answer: here nothing is queued any more."""
    bin_dir = tmp_path / "quiet-bin"
    bin_dir.mkdir()
    (bin_dir / "squeue").write_text("#!/bin/sh\nexit 0\n")
    (bin_dir / "squeue").chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")


def _fetch_plan(batch_dir: Path, destination: Path):
    return prepare_fetch(batch_dir.name, receipts_dir=None, selection=HostSelection(),
                         report=RecordingReporter(), state="all", destination=destination)


def test_a_fetch_prepared_before_a_checkpoint_appeared_is_refused_and_copies_nothing(
        launched, nothing_queued, tmp_path):
    batch_dir, *_ = launched
    plan = _fetch_plan(batch_dir, tmp_path / "copy")
    checkpoint = batch_dir / "tasks" / "probes" / "frozen" / "001" / "sessions" / "session_1" / \
        "checkpoints" / "iteration_5"
    checkpoint.mkdir(parents=True)
    (checkpoint / "manifest.json").write_text(json.dumps({"iteration": 5}))

    with pytest.raises(PlanChanged, match="now also: probes/frozen/001"):
        fetch_sessions(plan, report=RecordingReporter())
    assert not (tmp_path / "copy").exists()


def test_a_fetch_as_prepared_copies_what_it_said(launched, nothing_queued, tmp_path):
    batch_dir, *_ = launched
    plan = _fetch_plan(batch_dir, tmp_path / "copy")
    assert plan.would_do[0] == f"into {tmp_path / 'copy' / batch_dir.name}"
    fetch_sessions(plan, report=RecordingReporter())
    assert (tmp_path / "copy" / batch_dir.name / "plan.json").exists()


def test_a_resume_prepared_before_another_resume_is_refused_and_records_no_attempt(
        tmp_path, here, capsys):
    from naavik.cli import main as naavik_cli

    batch_dir, receipt = _two_tasks(tmp_path, here, capsys)
    assert naavik_cli(["cancel", batch_dir.name, "--yes"]) == 0
    ref = receipt["nodes"]["group-cpu"]["job_ref"]
    wait_for(lambda: not host_runner.ref_alive(ref), "the first attempt to end")

    def prepared():
        return prepare_resume(batch_dir.name, receipts_dir=None, selection=HostSelection(),
                              report=RecordingReporter(), changes=ResourceChanges(),
                              experiments=["cpu/seeds/001"], restart=True)

    earlier, later = prepared(), prepared()
    assert earlier.would_do == ("attempt 2", "cpu/seeds/001 from its config (restarted)")
    receipt_file = Path(later.receipt_path)
    before = receipt_file.read_bytes()
    with pytest.raises(OperationCancelled, match="resuming"):
        resume_experiments(later, report=RecordingReporter(), cancellation=_cancelled())
    assert receipt_file.read_bytes() == before
    resume_experiments(later, report=RecordingReporter())
    attempts = json.loads(receipt_file.read_text())["attempts"]

    with pytest.raises(HpcError):       # its jobs are queued now, or it would be attempt 3
        resume_experiments(earlier, report=RecordingReporter())
    assert json.loads(receipt_file.read_text())["attempts"] == attempts
    assert naavik_cli(["cancel", batch_dir.name, "--yes"]) == 0


# -- cancellation ----------------------------------------------------------------------


def _cancelled() -> Cancellation:
    cancellation = Cancellation()
    cancellation.cancel()
    return cancellation


def test_a_cancellation_is_seen_once_asked_for():
    cancellation = Cancellation()
    check(cancellation, "anything")
    check(None, "anything")
    assert not cancellation.cancelled
    cancellation.cancel()
    assert cancellation.cancelled
    with pytest.raises(OperationCancelled, match="cancelled before submitting the jobs"):
        check(cancellation, "submitting the jobs")


def test_a_cancelled_compile_stops_before_it_starts(host):
    mission_file, selection, _, _ = host
    report = RecordingReporter()
    with pytest.raises(OperationCancelled, match="compiling the mission"):
        compile_mission(mission_file, load_host(selection, report), facts_for=_Facts,
                        report=report, cancellation=_cancelled())


def test_a_launch_cancelled_before_staging_leaves_no_receipt(host, tmp_path):
    mission_file, selection, fake, _ = host
    report = RecordingReporter()
    profile = load_host(selection, report)
    mission = compile_mission(mission_file, profile, facts_for=_Facts, report=report)
    with pytest.raises(OperationCancelled, match="staging the mission"):
        launch_mission(profile, mission, review=lambda plan, summary: True, report=report,
                       content_of=check_upload_source, cancellation=_cancelled())
    assert not list((tmp_path / "state").glob("naavik/submissions/*.json"))
    assert submitted_jobs(fake) == []


def test_a_launch_cancelled_at_its_review_submits_nothing_and_its_receipt_says_so(host):
    mission_file, selection, fake, _ = host
    report = RecordingReporter()
    profile = load_host(selection, report)
    mission = compile_mission(mission_file, profile, facts_for=_Facts, report=report)
    cancellation = Cancellation()

    def review(plan, summary):
        cancellation.cancel()            # asked for while the summary is shown
        return True

    with pytest.raises(OperationCancelled, match="cancelled before submitting") as stopped:
        launch_mission(profile, mission, review=review, report=report, content_of=check_upload_source,
                       cancellation=cancellation)
    recorded = json.loads(Path(stopped.value.receipt.path).read_text())
    assert recorded["status"] == "staged" and "not submitted: cancelled" in recorded["error"]
    assert submitted_jobs(fake) == []


def test_a_cancelled_cancel_cancels_no_job(running):
    mission, receipt_file = running
    plan = _cancel_plan(mission)
    assert plan.chosen
    before = receipt_file.read_bytes()
    with pytest.raises(OperationCancelled, match="cancelling the jobs"):
        cancel_jobs(plan, report=RecordingReporter(), cancellation=_cancelled())
    assert receipt_file.read_bytes() == before
    assert _cancel_plan(mission).would_do == plan.would_do      # its jobs still queued


def test_a_cancelled_fetch_copies_nothing(launched, nothing_queued, tmp_path):
    batch_dir, *_ = launched
    with pytest.raises(OperationCancelled, match="fetching"):
        fetch_sessions(_fetch_plan(batch_dir, tmp_path / "copy"), report=RecordingReporter(),
                       cancellation=_cancelled())
    assert not (tmp_path / "copy").exists()
