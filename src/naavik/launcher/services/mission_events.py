"""The events of a mission, written by launch, resume and cancel under the
mission lock (`mission_lock.MissionLock.emit`), into the store beside the
receipt (`mission_lock.mission_event_store`)."""

from __future__ import annotations

from dataclasses import dataclass, field

from naavik import events


@events.event_type("mission.submitted")
@dataclass(frozen=True)
class MissionSubmitted:
    """`naavik launch` submitted the mission's jobs."""

    #: The experiments it runs (`<job>/<recipe>/<NNN>`).
    experiments: tuple[str, ...]
    #: Job node -> the scheduler's job reference.
    jobs: dict[str, str] = field(default_factory=dict)


@events.event_type("mission.launch_progress")
@dataclass(frozen=True)
class MissionLaunchProgress:
    """A line of what the launch is doing, as it told it, from when the
    mission has a receipt. What a step prints on the login node is not here
    but in the step's log, and how far an upload is, nowhere."""

    text: str


@events.event_type("mission.launch_ended")
@dataclass(frozen=True)
class MissionLaunchEnded:
    """The launch recorded its end. A launch that was killed has none."""

    #: The receipt's status: submitted, staged, failed, needs reconciliation.
    status: str
    #: Why, when it did not submit.
    error: str | None = None


@events.event_type("mission.experiments_ended")
@dataclass(frozen=True)
class MissionExperimentsEnded:
    """How the experiments a resume (or extension) submits again ended,
    as `naavik status` read them just before: an interruption, a failure or
    an end on the host is no event of the mission's otherwise (its events
    are this machine's commands). Written just before the attempt that
    submits them again (`mission.attempt_started`)."""

    #: The experiments (`<job>/<recipe>/<NNN>`).
    experiments: tuple[str, ...]
    #: Experiment -> its state (interrupted, failed (exit N), done, ...).
    states: dict[str, str] = field(default_factory=dict)
    #: Experiment -> what its state says more (empty when nothing).
    details: dict[str, str] = field(default_factory=dict)
    #: Experiment -> the attempt that ended (1: the launch).
    attempts: dict[str, int] = field(default_factory=dict)


@events.event_type("mission.attempt_started")
@dataclass(frozen=True)
class MissionAttemptStarted:
    """`naavik resume` (or `naavik extend`) submitted another attempt of
    some experiments."""

    attempt: int
    experiments: tuple[str, ...]
    jobs: dict[str, str] = field(default_factory=dict)
    #: An extension's overrides (PATH=VALUE); empty for a resume.
    overrides: tuple[str, ...] = ()


@events.event_type("mission.cancel_requested")
@dataclass(frozen=True)
class MissionCancelRequested:
    """`naavik cancel` is about to cancel these jobs (each outcome is in the
    receipt)."""

    #: What each cancelled job is (an experiment, a step, or a job).
    targets: tuple[str, ...]
    jobs: tuple[str, ...]


__all__ = ["MissionAttemptStarted", "MissionCancelRequested", "MissionExperimentsEnded", "MissionLaunchEnded",
           "MissionLaunchProgress", "MissionSubmitted"]
