"""What a session is doing, as data: the stage of its heartbeat, and the
plan of the stages it goes through.

A session marks its progress beacon with a text at each stage (`Running
setup model`). That text is written here (`stage_text`) and read back here
(`stage_of`), so what reads a session's progress gets the phase and the
component, not a sentence to guess from. `session_plan` is the order of the
stages a session goes through (its execution graph's calls), for a reader
to place the stage it is at.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from naavik import events

if TYPE_CHECKING:
    from naavik.session.base import Session

#: The phases of a session, in the order it goes through them.
SETUP = "setup"
PRE_SESSION = "pre_session"
PRE_ITERATION = "pre_iteration"
STEP = "step"
POST_ITERATION = "post_iteration"
POST_SESSION = "post_session"
TEARDOWN = "teardown"
PHASES = (SETUP, PRE_SESSION, PRE_ITERATION, STEP, POST_ITERATION, POST_SESSION, TEARDOWN)

#: What a stage's text says after "Running", by phase (a step: nothing).
_WORDS = {SETUP: "setup", PRE_SESSION: "pre-session", PRE_ITERATION: "pre-iteration",
          POST_ITERATION: "post-iteration", POST_SESSION: "post-session", TEARDOWN: "teardown"}
_PHASE_OF = {word: phase for phase, word in _WORDS.items()}
_RUNNING = "Running "
#: What a stage's text may say of how its phase is run.
_ROLLBACK = "rollback"
_AFTER_EXCEPTION = " after exception"


@dataclass(frozen=True)
class Stage:
    """One stage of a session: the phase, and the component (its id) whose
    work it is."""

    phase: str
    component: str


def stage_text(phase: str, component: str, *, rollback: bool = False, after_exception: bool = False) -> str:
    """The text of a stage, as the session marks its beacon with it.
    `rollback`: the phase is being undone after a failure in it;
    `after_exception`: it runs while the session leaves on an exception."""
    if phase not in PHASES:
        raise ValueError(f"{phase!r} is not a phase of a session ({', '.join(PHASES)})")
    words = [_WORDS[phase]] if phase in _WORDS else []
    if rollback:
        words.append(_ROLLBACK)
    return f"{_RUNNING}{' '.join([*words, component])}{_AFTER_EXCEPTION if after_exception else ''}"


def stage_of(text: str) -> Stage | None:
    """The stage a beacon's `text` says (`stage_text`); None for a text that
    is no stage of the session's own (a worker synchronizing, a component's
    own heartbeat)."""
    if not text.startswith(_RUNNING):
        return None
    said = text[len(_RUNNING):]
    if said.endswith(_AFTER_EXCEPTION):
        said = said[:-len(_AFTER_EXCEPTION)]
    words = said.split(" ")
    phase = STEP
    if len(words) > 1 and words[0] in _PHASE_OF:
        phase = _PHASE_OF[words.pop(0)]
        if len(words) > 1 and words[0] == _ROLLBACK:
            words.pop(0)
    component = " ".join(words)
    return Stage(phase, component) if component else None


@events.event_type("session.plan")
@dataclass(frozen=True)
class SessionPlan:
    """The stages a session goes through (`session_plan`), said by its rank 0
    when it starts (again when it resumes: the latest stands). Each phase is
    the ids of its components, in the order they are run."""

    #: How many iterations it runs.
    iterations: int | None = None
    #: The epochs of its data those iterations are (None: not counted in epochs).
    epochs: int | None = None
    #: Resources set up, then session hooks' pre-session.
    setup: tuple[str, ...] = ()
    #: Of an iteration: hooks whose work is before its steps, the steps, hooks whose work is after.
    pre_iteration: tuple[str, ...] = ()
    steps: tuple[str, ...] = ()
    post_iteration: tuple[str, ...] = ()
    #: Session hooks' post-session, then resources torn down.
    teardown: tuple[str, ...] = ()


def session_plan(session: "Session") -> dict:
    """The stages `session` goes through, in order, by phase: the ids of the
    components of its setup (resources, then session hooks), of an iteration
    (hooks before its steps, the steps, hooks after them) and of its teardown,
    and how many iterations it runs (`epochs`: the epochs of its data they
    are, None when they are not counted in epochs). Every iteration hook is
    called on both sides of the steps; it is listed before them when it
    writes into the iteration (it returns what it writes from its
    pre-iteration call), and after them when it reads from it or writes
    nothing: where its work is."""
    graph = session.describe_execution_graph()

    def ids(calls) -> list[str]:
        return [graph.node(call.node).id for call in calls]

    before = [graph.node(call.node).id for call in graph.pre_iteration if graph.node(call.node).writes]
    after = [graph.node(call.node).id for call in graph.post_iteration
             if graph.node(call.node).reads or not graph.node(call.node).writes]

    return {
        "iterations": session.session_config.max_iterations,
        "epochs": session.session_config.epochs,
        "setup": ids(graph.setup),
        "pre_iteration": before,
        "steps": ids(graph.steps),
        "post_iteration": after,
        "teardown": ids(graph.teardown),
    }


__all__ = ["PHASES", "SessionPlan", "Stage", "session_plan", "stage_of", "stage_text",
           "SETUP", "PRE_SESSION", "PRE_ITERATION", "STEP", "POST_ITERATION", "POST_SESSION", "TEARDOWN"]
