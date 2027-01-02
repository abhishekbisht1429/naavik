"""The link from analyses to what they analysed.

An analysis session analysed one checkpoint of one training session. Where
it stands among the others is its *placement*: which analysis it is (its
session file and its own settings), which training session, and which
checkpoint. Analysis sessions with one placement are *repeats*: the same
analysis run on the same checkpoint again. By default the newest repeat
stands for its placement, whole: what it did not record is absent, never
taken from an older repeat, which may have run other code. Pooling the
repeats -- every repeat's samples as samples of one analysis -- is asked for
by name.

Analyses that differ only in a seed of their own are different analyses,
never repeats; their *analysis group* is what they share once that seed is
left out, as a seed group is for the training sessions.

This module only says which sessions stand where: it knows nothing of how a
session is found (`selecting`) and computes nothing of what one recorded.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from naavik.presentation.presentations import AnalysedCheckpoint, PresentationError, RecordedSession
from naavik.sorted_json import sorted_json

#: How the repeats of a placement are taken: the newest alone, or all of them as one analysis's samples.
REPEATS = ("newest", "pooled")


@dataclass(frozen=True)
class Analysed:
    """An analysis session and what it analysed."""

    session: RecordedSession
    #: Which analysis it is: its session file and its own settings (its own seed among them).
    analysis: tuple
    #: The analysis without a seed of its own: what a line of a presentation is named by.
    analysis_group: tuple
    #: The training session whose checkpoint it analysed: (its launch, its experiment).
    trained: tuple[str, str]
    #: The training iteration of that checkpoint.
    checkpoint: int
    #: The training session's settings that are not seeds, by name; and its seeds.
    training: Mapping[str, Any]
    training_seed: tuple
    #: When the session started, then its id: what makes one repeat newer than another.
    started: tuple
    #: The analysis's own launch and experiment, when it was found under a launch.
    launch: str | None = None
    experiment: str | None = None
    #: The iterations the training session was resolved to, as the checkpoint's manifest said when the
    #: analysis was planned; None for an analysis planned before that was recorded.
    total_iterations: int | None = None

    @property
    def placement(self) -> tuple:
        return (told_apart(self.analysis), self.trained, self.checkpoint)

    @property
    def run(self) -> tuple:
        """The analysis of one training session, whatever the checkpoint."""
        return (told_apart(self.analysis), self.trained)

    @property
    def group(self) -> tuple:
        """Its seed group: its analysis group and its training's settings, the seeds of both left out."""
        return (told_apart(self.analysis_group), told_apart(tuple(sorted(self.training.items()))))

    @property
    def group_settings(self) -> dict[str, Any]:
        """What tells its seed group from the others: the analysis's own
        settings, then the training's (one the analysis has under the same
        name is said to be the training's)."""
        own = dict(self.analysis_group[1])
        return {**own, **{f"training {name}" if name in own else name: value for name, value in self.training.items()}}


def told_apart(value: Any) -> Any:
    """A setting as something two of which are equal or not: a list or a
    mapping (which a setting may be) by how it is written."""
    if isinstance(value, tuple):
        return tuple(told_apart(item) for item in value)
    try:
        hash(value)
    except TypeError:
        return repr(value)
    return value


@dataclass(frozen=True)
class Placed:
    """The analysis sessions standing for one placement: one (the newest
    repeat), or with pooling every repeat; and how many repeats there are."""

    placement: tuple
    sessions: tuple[Analysed, ...]
    repeats: int
    #: Its repeats older than the newest, oldest first (pooled in `sessions` too with `repeats="pooled"`).
    older: tuple[Analysed, ...] = ()

    @property
    def shown(self) -> Analysed:
        """The session a presentation names for this placement: the newest."""
        return self.sessions[-1]


def of_checkpoints(analysed: Sequence[Analysed], checkpoints: Iterable[AnalysedCheckpoint]) -> list[Analysed]:
    """The analyses `checkpoints` name: of one's training run and checkpoint, with its analysis's own settings."""
    named = {_checkpoint_key(each.launch, each.experiment, each.iteration, each.settings.items()) for each in checkpoints}
    return [each for each in analysed if _checkpoint_key(*each.trained, each.checkpoint, each.analysis[1]) in named]


def _checkpoint_key(launch: str, experiment: str, iteration: int, settings: Iterable[tuple[str, Any]]) -> tuple:
    """A checkpoint as analysed with some settings, as something two of which are equal or not: each setting as
    JSON writes it (how a client gives back the settings it was shown: a list and a tuple alike)."""
    return (launch, experiment, iteration,
            frozenset((name, sorted_json(value, default=repr)) for name, value in settings))


def placed(analysed: Sequence[Analysed], repeats: str = "newest") -> list[Placed]:
    """Each placement with the sessions that stand for it, in the order the
    placements are first met: the newest repeat, or (`repeats="pooled"`)
    every repeat, oldest first."""
    if repeats not in REPEATS:
        raise PresentationError(f"repeats are taken as one of {', '.join(REPEATS)}; got {repeats!r}")
    by_placement: dict[tuple, list[Analysed]] = {}
    for each in analysed:
        by_placement.setdefault(each.placement, []).append(each)
    found = []
    for placement, members in by_placement.items():
        members.sort(key=lambda each: each.started)
        found.append(Placed(placement, tuple(members) if repeats == "pooled" else (members[-1],), len(members),
                            tuple(members[:-1])))
    return found


def repeat_notes(found: Sequence[Placed], repeats: str) -> list[str]:
    """What is said of the placements analysed more than once."""
    notes = []
    for each in found:
        if each.repeats > 1:
            where = f"{each.shown.trained[1]} at {each.shown.checkpoint}"
            notes.append(f"{where}: analysed {each.repeats} times; " + (
                "their samples are pooled" if repeats == "pooled" else f"the newest is shown ({each.shown.session.session_id})"))
    return notes


__all__ = ["Analysed", "Placed", "REPEATS", "placed", "repeat_notes"]
