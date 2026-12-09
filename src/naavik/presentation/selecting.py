"""From a `Selection` to the sessions it names: the one place of this package
that knows how sessions are found, compared and launched.

Finding sessions, the settings they differ in and their seed groups is
`naavik.reporting`'s (`discover_sessions`, `summarize_sessions`); a launch's
file and campaign are what its receipt records (`naavik.launcher`,
`naavik.config_files.campaigns`). What they refuse is raised here as this
package's `PresentationError`.
"""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from typing import Any

from naavik.presentation.presentations import (MissingLaunch, NotFetched, PresentationError, RecordedSession,
                                               Selection)

#: The value of a session taken of a scalar (`across`'s `field`): its last
#: one, its best, the mean of its last points, or the mean of all of them.
FIELDS = ("last", "best", "mean_last_n", "mean")


@dataclass(frozen=True)
class Placed:
    """Where a selected session comes from, as far as it is recorded."""

    session: RecordedSession
    campaign: str | None
    mission_file: str | None
    launch: str | None
    experiment: str | None


@dataclass(frozen=True)
class Reported:
    """One session's value of a scalar and its settings."""

    session_id: str
    #: The settings the sessions differ in, by column (seeds left out when grouped).
    settings: dict[str, Any]
    #: None: the session does not report it.
    value: float | None


def _summary(selection: Selection, metrics=(), last_n: int | None = None):
    """(reporting's summary of the selection, where its launches are read)."""
    from naavik.reporting import ReportError, discover_sessions, summarize_sessions
    from naavik.reporting.sources import NotFetched as CopiesMissing, mission_sources, session_roots
    from naavik.reporting.summary import DEFAULT_IGNORED_KEYS, DEFAULT_SEED_KEYS

    try:
        sources = mission_sources(selection.launches, fetched=selection.fetched)
        roots = session_roots(runs=selection.runs) + [source.path for source in sources] + list(selection.directories)
        discovery = discover_sessions(*roots, include=selection.include, exclude=selection.exclude)
        summary = summarize_sessions(
            discovery, metrics, last_n=last_n, group_by_seed=selection.seed_groups,
            seed_keys=DEFAULT_SEED_KEYS if selection.seed_keys is None else selection.seed_keys,
            ignored_keys=DEFAULT_IGNORED_KEYS if selection.ignored_keys is None else selection.ignored_keys)
    except CopiesMissing as error:
        raise NotFetched([MissingLaunch(copy.index, copy.mission, copy.message) for copy in error.missing]) from None
    except ReportError as error:
        raise PresentationError(str(error)) from None
    return summary, sources


def _session(item) -> RecordedSession:
    """A summarised session as this package reads it: one with TensorBoard
    files is given with the scalars the summary read (those files and its
    events merged, as reports show them); one without is read from its events."""
    return RecordedSession(item.session_id, item.record.session_dir, item.group,
                           item.record.scalars if item.record.writers else None)


def sessions_of(selection: Selection) -> list[RecordedSession]:
    """The sessions `selection` names, each with its seed group."""
    summary, _ = _summary(selection)
    return [_session(item) for item in summary.sessions]


def placed(selection: Selection) -> list[Placed]:
    """The sessions `selection` names, each with where it comes from: a
    session inside a launch's directory (or fetched copy) is of that launch,
    whose receipt says the file it was made from."""
    from naavik.config_files.campaigns import launch_campaign, launched_file
    from naavik.launcher.actions.receipts import load_receipt

    summary, sources = _summary(selection)
    launches = []
    for source in sources:
        _, receipt = load_receipt(source.mission)
        launches.append((os.path.realpath(source.path).rstrip(os.sep) + os.sep, source.mission,
                         launch_campaign(receipt), launched_file(receipt)))
    found = []
    for item in summary.sessions:
        real = os.path.realpath(item.record.session_dir)
        _, launch, campaign, mission_file = next((each for each in launches if real.startswith(each[0])),
                                                 (None, None, None, None))
        found.append(Placed(_session(item), campaign, mission_file, launch, item.record.task))
    return found


def reported(selection: Selection, quantity: str, field: str, *, best: str | None = None,
             last_n: int | None = None) -> tuple[list[str], list[Reported]]:
    """(the settings the selected sessions differ in, seeds left out when they
    are grouped; each session's `field` of `quantity` and its settings)."""
    if field not in FIELDS:
        raise PresentationError(f"a session's value is one of {', '.join(FIELDS)}; got {field!r}")
    if field == "best" and best not in ("min", "max"):
        raise PresentationError(f"the best value needs to know which way is best: best=\"min\" or \"max\"; got {best!r}")
    if field == "mean_last_n" and last_n is None:
        raise PresentationError("the mean of the last points needs how many: last_n")
    metric = f"{quantity}:{best}" if field == "best" else quantity
    summary, _ = _summary(selection, [metric], last_n if field == "mean_last_n" else None)
    columns = [column.name for column in summary.columns if not column.seed]
    rows = []
    for item in summary.sessions:
        told = item.metrics.get(quantity)
        value = None if told is None else _mean(item.record.scalars[quantity]) if field == "mean" else getattr(told, field)
        rows.append(Reported(item.session_id, {name: item.hyperparameters.get(name) for name in columns}, value))
    return columns, rows


def _mean(points) -> float:
    """The mean of a session's finite values of a scalar (NaN without one):
    for a session whose iterations are samples, not time (an analysis going
    through its data), the one value that speaks for all of them."""
    finite = [point.value for point in points if math.isfinite(point.value)]
    return math.fsum(finite) / len(finite) if finite else math.nan


__all__ = ["FIELDS", "Placed", "Reported", "placed", "reported", "sessions_of"]
