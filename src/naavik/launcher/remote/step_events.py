"""A step's own events (setup, prepare-...): what it does, as it does it,
into `nodes/<step>/events.jsonl` in the mission's directory, an ordinary
`naavik.events` file store, written by the step itself wherever it runs (a
job, or the login node).

Events notify; they never decide state: the step's state still comes from
its record and its scheduler. Writing them never fails the step: a store
that cannot be written is said once in the step's log, and the step goes on.

Standard library and `naavik.events` only, Python 3.8 syntax: the bootstrap
bundles it (`bootstrap.render_bootstrap`), and `remote.prepare` imports it.
Imports from naavik must stay on single lines; the bundler removes them.
"""

import contextlib
import os
import sys
import time
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Dict, Optional

from naavik.events.event_types import event_type
from naavik.events.stores import FileStore
from naavik.events.writer import EventWriter
from naavik.launcher.remote.runtime import JOB_SCHEDULERS, current_process_owner

#: Its store, relative to the mission's directory.
STEP_STORE = "nodes/{}/events.jsonl"


class StepStage(str, Enum):
    """The stages a step goes through, in the order they can come."""

    WAIT_FOR_LEASE = "wait_for_lease"
    CREATE_ENVIRONMENT = "create_environment"
    INSTALL_REQUIREMENTS = "install_requirements"
    CHECK_REQUIREMENTS = "check_requirements"
    PREFLIGHT = "preflight"
    PREPARE_DATA = "prepare_data"
    MARK_READY = "mark_ready"


#: How a step ended (`step.finished`), as status shows its state.
STEP_OUTCOMES = ("done", "reused", "failed", "cancelled")
#: How a stage ended (`step.stage_ended`).
STAGE_OUTCOMES = ("done", "failed")


@event_type("step.started")
@dataclass(frozen=True)
class StepStarted:
    """It started: where (`job` or `login`), as its job (`job_ref`) or its
    process on the login node (`process`)."""

    step: str
    location: str
    job_ref: Optional[str] = None
    process: Optional[Dict[str, Any]] = None


@event_type("step.stage_started")
@dataclass(frozen=True)
class StepStageStarted:
    stage: str


@event_type("step.stage_ended")
@dataclass(frozen=True)
class StepStageEnded:
    stage: str
    #: One of `STAGE_OUTCOMES`.
    outcome: str
    seconds: float
    details: Dict[str, Any] = field(default_factory=dict)


@event_type("step.released")
@dataclass(frozen=True)
class StepReleased:
    """A step on the login node dealt with the jobs held for it: `action`
    (release, or cancel when it did not succeed), and for each job
    reference whether that worked and what its scheduler said."""

    action: str
    results: Dict[str, Any] = field(default_factory=dict)


@event_type("step.finished")
@dataclass(frozen=True)
class StepFinished:
    #: One of `STEP_OUTCOMES`.
    outcome: str
    error: Optional[str] = None


def step_store(batch_dir, node_id):
    """The step's store file."""
    return batch_dir + "/" + STEP_STORE.format(node_id)


def step_outcome(status, stopped=False):
    """How a step whose record says `status` ended (`STEP_OUTCOMES`);
    `stopped`: it was told to stop."""
    if stopped:
        return "cancelled"
    if status in ("already ready", "made ready meanwhile"):
        return "reused"
    return "failed" if status == "failed" else "done"


class StepEvents:
    """The events of step `node_id` of the mission in `batch_dir`, written
    as they happen. `say`: where a store that cannot be written is said."""

    def __init__(self, batch_dir, node_id, say=None):
        self._say = say or (lambda message: print(message, file=sys.stderr, flush=True))
        self._writer = None
        path = step_store(batch_dir, node_id)
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            self._writer = EventWriter(FileStore(path), on_error=self._said_once)
        except Exception as error:     # never fails the step
            self._said_once("its events cannot be written to {} ({}: {})".format(
                path, type(error).__name__, error))
        self._told = False

    def _said_once(self, message):
        if not getattr(self, "_told", False):
            self._told = True
            self._say("events: " + message)

    def emit(self, data):
        if self._writer is None:
            return
        try:
            self._writer.emit(data)
        except Exception as error:
            self._said_once("an event could not be written ({}: {})".format(type(error).__name__, error))

    def started(self, node_id, location, scheduler):
        """`step.started`: on the login node with its process; in a job with
        its reference, when its scheduler has a job variable and it is set."""
        try:
            job_ref = process = None
            if location == "login":
                process = current_process_owner()
            else:
                entry = JOB_SCHEDULERS.get(scheduler)
                variable = entry.job_variable if entry is not None else None
                job_ref = os.environ.get(variable) if variable else None
        except Exception as error:     # never fails the step
            self._said_once("where it runs could not be told ({}: {})".format(type(error).__name__, error))
            return
        self.emit(StepStarted(node_id, location, job_ref, process))

    @contextlib.contextmanager
    def stage(self, stage, details=None):
        """`step.stage_started`, then `step.stage_ended` with how it went and
        how long it took; `details` (a dict) may be filled meanwhile."""
        details = {} if details is None else details
        began = time.monotonic()
        self.emit(StepStageStarted(StepStage(stage).value))
        try:
            yield details
        except BaseException:
            self.emit(StepStageEnded(StepStage(stage).value, "failed", round(time.monotonic() - began, 3),
                                     dict(details)))
            raise
        self.emit(StepStageEnded(StepStage(stage).value, "done", round(time.monotonic() - began, 3),
                                 dict(details)))

    def finished(self, outcome, error=None):
        """`step.finished`, then the store is closed."""
        if outcome not in STEP_OUTCOMES:
            raise ValueError("a step ends {}, not {!r}".format(", ".join(STEP_OUTCOMES), outcome))
        self.emit(StepFinished(outcome, error))
        self.close("succeeded" if outcome in ("done", "reused") else "failed")

    def close(self, outcome="succeeded"):
        if self._writer is not None:
            try:
                self._writer.close(outcome)
            except Exception as error:
                self._said_once("closing its events failed ({}: {})".format(type(error).__name__, error))
            self._writer = None
