"""A setup step's recorded progress: its stages, as its own events say and its
state confirms, and what a login-node step did with the jobs held for it."""

from __future__ import annotations

from naavik.events import FileStore
from naavik.launcher.remote.step_events import StepEvents, StepReleased, StepStage, StepStageStarted, step_store
from naavik.launcher.services.status import Row
from naavik.launcher.services.step_progress import ReleasedJob, read_step_progress, step_stages

LEASE, CREATE, INSTALL, CHECK, PREFLIGHT, PREPARE, READY = (
    StepStage.WAIT_FOR_LEASE, StepStage.CREATE_ENVIRONMENT, StepStage.INSTALL_REQUIREMENTS,
    StepStage.CHECK_REQUIREMENTS, StepStage.PREFLIGHT, StepStage.PREPARE_DATA, StepStage.MARK_READY,
)
ENVIRONMENT = [LEASE, CREATE, INSTALL, CHECK, PREFLIGHT, READY]


def execution(batch_dir, step, ran=(), *, open_stage=None, failing=None, outcome="done"):
    """One execution of `step`: the stages in `ran` done, then `failing` failed,
    or `open_stage` started and never ended; `outcome` None leaves it running."""
    events = StepEvents(str(batch_dir), step)
    events.started(step, "login", "builtin")
    for stage in ran:
        with events.stage(stage):
            pass
    if failing is not None:
        try:
            with events.stage(failing):
                raise RuntimeError("no")
        except RuntimeError:
            pass
    if open_stage is not None:
        events.emit(StepStageStarted(open_stage.value))
    if outcome is None:
        events.close()
    else:
        events.finished(outcome)


def release(batch_dir, step, action, results):
    """The step's release of its held jobs, by a writer of its own, as the login node writes it."""
    events = StepEvents(str(batch_dir), step)
    events.emit(StepReleased(action, results))
    events.close()


def progress(batch_dir, step, state, *, live=False, store=True):
    found = FileStore(step_store(str(batch_dir), step)) if store else None
    return read_step_progress(found, Row(step, "", state, "", live=live))


def states(found):
    return [(stage.stage, stage.state) for stage in found.stages]


def test_the_environment_and_preparation_steps_have_their_stages_in_order_and_others_none():
    assert [stage for stage, _ in step_stages("setup")] == ENVIRONMENT
    assert [stage for stage, _ in step_stages("prepare-images")] == [LEASE, PREPARE, READY]
    assert all(label for _, label in step_stages("setup") + step_stages("prepare-images"))
    assert step_stages("probes/frozen/001") == step_stages("prepare-a/b") == ()


def test_a_running_step_shows_what_it_did_what_it_does_and_what_is_to_come(tmp_path):
    execution(tmp_path, "setup", [LEASE, CREATE], open_stage=INSTALL, outcome=None)
    found = progress(tmp_path, "setup", "running")
    assert states(found) == [(LEASE, "done"), (CREATE, "done"), (INSTALL, "running"),
                             (CHECK, "pending"), (PREFLIGHT, "pending"), (READY, "pending")]
    done = found.stages[0]
    assert done.started_at and done.ended_at and done.seconds is not None
    assert [stage.label for stage in found.stages] == [label for _, label in step_stages("setup")]


def test_a_step_still_waiting_to_start_has_every_stage_pending(tmp_path):
    found = progress(tmp_path, "prepare-images", "waiting", live=True, store=False)
    assert states(found) == [(LEASE, "pending"), (PREPARE, "pending"), (READY, "pending")]
    assert found.release is None


def test_a_step_that_ended_without_a_word_has_no_stages_to_show(tmp_path):
    assert progress(tmp_path, "setup", "cancelled", store=False).stages == []
    assert progress(tmp_path, "probes/frozen/001", "running").stages == []


def test_a_reused_step_shows_only_the_stages_it_ran(tmp_path):
    execution(tmp_path, "setup", [LEASE, CHECK], outcome="reused")
    assert states(progress(tmp_path, "setup", "reused")) == [(LEASE, "done"), (CHECK, "done")]


def test_a_failed_stage_blocks_the_stages_after_it(tmp_path):
    execution(tmp_path, "setup", [LEASE], failing=CREATE, outcome="failed")
    assert states(progress(tmp_path, "setup", "failed (exit 1)")) == [
        (LEASE, "done"), (CREATE, "failed"), (INSTALL, "blocked"), (CHECK, "blocked"),
        (PREFLIGHT, "blocked"), (READY, "blocked")]


def test_a_stage_cut_short_by_a_cancel_is_stopped_not_failed(tmp_path):
    execution(tmp_path, "setup", [LEASE], failing=CREATE, outcome="cancelled")
    assert states(progress(tmp_path, "setup", "cancelled"))[:3] == [
        (LEASE, "done"), (CREATE, "stopped"), (INSTALL, "blocked")]


def test_a_stage_left_open_by_a_step_that_failed_is_failed(tmp_path):
    execution(tmp_path, "setup", [LEASE], open_stage=CREATE, outcome=None)
    assert states(progress(tmp_path, "setup", "failed (lost)"))[1] == (CREATE, "failed")


def test_a_login_step_says_which_held_jobs_it_released_after_its_stages(tmp_path):
    execution(tmp_path, "setup", ENVIRONMENT)
    release(tmp_path, "setup", "release", {"101": {"ok": True, "said": ""},
                                           "102": {"ok": False, "said": "Invalid job id"}})
    found = progress(tmp_path, "setup", "done")
    assert [state for _, state in states(found)] == ["done"] * len(ENVIRONMENT)
    assert found.release.action == "release" and found.release.at
    assert found.release.jobs == [ReleasedJob("101", True, ""), ReleasedJob("102", False, "Invalid job id")]


def test_a_failed_login_step_says_it_cancelled_its_held_jobs(tmp_path):
    execution(tmp_path, "setup", [LEASE], failing=CREATE, outcome="failed")
    release(tmp_path, "setup", "cancel", {"101": {"ok": True, "said": "cancelled"}})
    assert progress(tmp_path, "setup", "failed (exit 1)").release.action == "cancel"


def test_a_new_execution_forgets_the_release_and_the_stages_of_the_one_before(tmp_path):
    execution(tmp_path, "setup", [LEASE], failing=CREATE, outcome="failed")
    release(tmp_path, "setup", "cancel", {"101": {"ok": True, "said": ""}})
    execution(tmp_path, "setup", [LEASE], open_stage=CREATE, outcome=None)
    found = progress(tmp_path, "setup", "running")
    assert found.release is None
    assert states(found)[:3] == [(LEASE, "done"), (CREATE, "running"), (INSTALL, "pending")]


def test_a_release_naming_no_known_action_is_left_out(tmp_path):
    execution(tmp_path, "setup", ENVIRONMENT)
    release(tmp_path, "setup", "shrug", {"101": {"ok": True, "said": ""}})
    assert progress(tmp_path, "setup", "done").release is None
