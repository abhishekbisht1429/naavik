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


__all__ = ["MissionAttemptStarted", "MissionCancelRequested", "MissionSubmitted"]
