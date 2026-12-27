"""What a session is doing, as data (`naavik.session.stages`): a stage's text
written and read back, and the plan of the stages a session goes through,
which the stages it marks while it runs are placed in."""

from __future__ import annotations

import pytest

from naavik.session import TrainingSession
from naavik.session import stages
from naavik.session.stages import Stage, session_plan, stage_of, stage_text
from tests.test_utils import register_test_components, session_config


@pytest.mark.parametrize("phase", stages.PHASES)
@pytest.mark.parametrize("component", ["model", "data_manager#validation"])
def test_a_stage_s_text_is_read_back_as_the_stage(phase, component):
    assert stage_of(stage_text(phase, component)) == Stage(phase, component)


def test_how_a_phase_is_run_does_not_change_the_stage_read():
    assert stage_of(stage_text(stages.SETUP, "model", rollback=True)) == Stage(stages.SETUP, "model")
    assert stage_of(stage_text(stages.TEARDOWN, "model", after_exception=True)) == Stage(stages.TEARDOWN, "model")


def test_a_step_is_said_by_its_name_alone_and_a_hook_s_call_by_its_side():
    assert stage_text(stages.STEP, "train") == "Running train"
    assert stage_text(stages.PRE_ITERATION, "recorder") != stage_text(stages.POST_ITERATION, "recorder")


@pytest.mark.parametrize("text", ["", "Starting worker", "Synchronizing stop request", "Running "])
def test_a_text_that_is_no_stage_of_the_session_is_none(text):
    assert stage_of(text) is None


def test_a_phase_that_is_not_one_is_refused():
    with pytest.raises(ValueError, match="is not a phase of a session"):
        stage_text("warmup", "model")


class _Marks:
    """A progress beacon that keeps what it is marked with."""

    def __init__(self):
        self.marked: list[tuple[str, int]] = []

    def mark(self, stage, iteration):
        self.marked.append((stage, iteration))


def test_every_stage_a_session_marks_is_in_its_plan(tmp_path):
    register_test_components()
    session = TrainingSession(session_config(tmp_path, max_iterations=2, include_metrics=True))
    plan = session_plan(session)
    beacon = _Marks()
    session.set_progress_beacon(beacon)
    with session:
        for _ in session:
            pass

    assert plan["iterations"] == 2 and plan["epochs"] is None
    assert plan["steps"], "the session has steps"
    marked = [stage_of(text) for text, _ in beacon.marked]
    assert all(stage is not None for stage in marked), beacon.marked
    places = {
        stages.SETUP: plan["setup"], stages.PRE_SESSION: plan["setup"],
        stages.STEP: plan["steps"],
        # A hook is called on both sides of the steps, and listed on the side its work is.
        stages.PRE_ITERATION: plan["pre_iteration"] + plan["post_iteration"],
        stages.POST_ITERATION: plan["pre_iteration"] + plan["post_iteration"],
        stages.POST_SESSION: plan["teardown"], stages.TEARDOWN: plan["teardown"],
    }
    assert all(stage.component in places[stage.phase] for stage in marked), (marked, plan)
    # Its steps are marked in the plan's order, each iteration.
    steps = [stage.component for stage in marked if stage.phase == stages.STEP]
    assert steps == plan["steps"] * 2
    # It goes through its phases in order: setup, the iterations, teardown.
    order = [stages.PHASES.index(stage.phase) for stage in marked]
    assert order[0] == 0 and order[-1] == len(stages.PHASES) - 1
    assert {stage.phase for stage in marked} >= {stages.SETUP, stages.STEP, stages.TEARDOWN}
