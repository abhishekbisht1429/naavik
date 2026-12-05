"""The stages applicable to a setup step and their recorded progress, and
what a step on the login node did with the jobs held for it."""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import Literal

from naavik.events import EventStore, FileStore, decode
from naavik.launcher.ports import RemoteFilesystem
from naavik.launcher.remote.step_events import (
    StepFinished, StepReleased, StepStage, StepStageEnded, StepStageStarted, step_store,
)
from naavik.launcher.services.status import NOT_SUBMITTED, NO_RECORD, TERMINAL_STATES, WAITING_STATES, Row

StageState = Literal["pending", "running", "done", "failed", "stopped", "blocked", "unknown"]

_WAIT_FOR_LEASE = (StepStage.WAIT_FOR_LEASE, "Acquire lease")
_MARK_READY = (StepStage.MARK_READY, "Mark ready")
_ENVIRONMENT = (
    _WAIT_FOR_LEASE,
    (StepStage.CREATE_ENVIRONMENT, "Create environment"),
    (StepStage.INSTALL_REQUIREMENTS, "Install dependencies"),
    (StepStage.CHECK_REQUIREMENTS, "Check dependencies"),
    (StepStage.PREFLIGHT, "Preflight"),
    _MARK_READY,
)
_PREPARE = (_WAIT_FOR_LEASE, (StepStage.PREPARE_DATA, "Prepare data"), _MARK_READY)
_STAGE_EVENTS = {"step.started", "step.stage_started", "step.stage_ended", "step.finished"}
_RELEASED = "step.released"
_RELEASE_ACTIONS = ("release", "cancel")
_PENDING = WAITING_STATES | {"queued", "submitted", "staged", NOT_SUBMITTED}
_STOPPED = {"cancelled", "interrupted", "preempted", NO_RECORD}
_FAILURES = TERMINAL_STATES - _STOPPED - {"completed"}
_BATCH = 1000


@dataclass(frozen=True)
class StepStageProgress:
    """A stage from the step's plan, with evidence from its latest execution."""

    stage: StepStage
    label: str
    state: StageState
    started_at: str | None = None
    ended_at: str | None = None
    seconds: float | None = None


@dataclass(frozen=True)
class ReleasedJob:
    """One held job, as the step's `step.released` says: whether its
    scheduler did what was asked, in the scheduler's own words."""

    job_ref: str
    ok: bool
    said: str


@dataclass(frozen=True)
class StepRelease:
    """What a step on the login node did with the jobs held for it, from its
    latest execution's `step.released`: `release` when it succeeded,
    `cancel` otherwise."""

    action: Literal["release", "cancel"]
    at: str
    jobs: list[ReleasedJob] = field(default_factory=list)


@dataclass(frozen=True)
class StepProgress:
    """A setup step's recorded progress: its stages, and its release of held
    jobs (None until it wrote one, and for a step that is a job)."""

    stages: list[StepStageProgress]
    release: StepRelease | None = None


def step_stages(step: str) -> tuple[tuple[StepStage, str], ...]:
    """The ordered stages of the environment or a data preparation node."""
    if step == "setup":
        return _ENVIRONMENT
    if step.startswith("prepare-") and "/" not in step and "\\" not in step:
        return _PREPARE
    return ()


def step_event_store(filesystem: RemoteFilesystem, directory: str, step: str) -> FileStore:
    """Read the step's event store wherever its worker ran."""
    return FileStore(filesystem.byte_source(step_store(directory, step)))


def _release(event) -> StepRelease | None:
    """The release a `step.released` event records; None when it is not one."""
    try:
        data = decode(event)
        if not isinstance(data, StepReleased) or data.action not in _RELEASE_ACTIONS:
            return None
        jobs = [ReleasedJob(str(ref), bool(result.get("ok")), str(result.get("said") or ""))
                for ref, result in dict(data.results).items() if isinstance(result, dict)]
    except (TypeError, ValueError):
        return None
    return StepRelease(data.action, event.time, jobs)


def read_step_progress(store: EventStore | None, step: Row, *, launch_interrupted: bool = False) -> StepProgress:
    """Project the latest execution's events onto the applicable stages, and
    take the release of held jobs that followed it.

    The step's own record and scheduler state still decide whether a
    stage with no end event can be running. A reused step shows only
    stages it actually ran. The release is written after the step's own
    events, by a writer of its own (a later epoch); a new execution
    forgets it.
    """
    plan = {stage: StepStageProgress(stage, label, "pending") for stage, label in step_stages(step.name)}
    if not plan:
        return StepProgress([])
    observed: dict[StepStage, StepStageProgress] = {}
    release: StepRelease | None = None
    epoch, outcome, last_stage = -1, None, None
    cursor = None
    while store is not None:
        batch = store.read(cursor, _BATCH)
        cursor = batch.cursor
        for event in batch.events:
            if event.type == _RELEASED:
                if event.epoch >= epoch:
                    release = _release(event) or release
                continue
            if event.type not in _STAGE_EVENTS or event.epoch < epoch:
                continue
            if epoch != event.epoch:
                epoch, outcome, last_stage, release = event.epoch, None, None, None
                observed.clear()
            try:
                data = decode(event)
                if isinstance(data, StepFinished):
                    outcome = data.outcome
                if not isinstance(data, (StepStageStarted, StepStageEnded)):
                    continue
                stage = StepStage(data.stage)
            except (TypeError, ValueError):
                continue
            if stage not in plan:
                continue
            last_stage = stage
            if isinstance(data, StepStageStarted):
                observed[stage] = replace(plan[stage], state="running", started_at=event.time)
            elif data.outcome in ("done", "failed"):
                seconds = data.seconds if isinstance(data.seconds, (int, float)) else None
                observed[stage] = replace(observed.get(stage, plan[stage]), state=data.outcome,
                                          ended_at=event.time, seconds=seconds)
        if len(batch.events) < _BATCH:
            break

    reused = outcome == "reused" or step.state == "reused"
    stopped = outcome == "cancelled" or step.state in _STOPPED
    failed = outcome == "failed" or step.state.startswith("failed") or step.state in _FAILURES
    active = not (outcome or reused or stopped or failed) and (
        step.in_queue or step.state == "running" or step.state in _PENDING
    ) and not (launch_interrupted and step.state == NOT_SUBMITTED)
    if not observed and not active:
        return StepProgress([], release)

    waiting: StageState = "pending" if active else "blocked" if stopped or failed else "unknown"
    result = []
    for stage, planned in plan.items():
        current = observed.get(stage)
        if current is None:
            if not reused:
                result.append(replace(planned, state=waiting))
        elif stopped and (current.state == "running" or (
            outcome == "cancelled" and stage == last_stage and current.state == "failed"
        )):
            result.append(replace(current, state="stopped"))
        elif current.state == "running" and not active:
            result.append(replace(current, state="failed" if failed else "unknown"))
        else:
            result.append(current)
    return StepProgress(result, release)
