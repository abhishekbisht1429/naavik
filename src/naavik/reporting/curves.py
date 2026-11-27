"""Metric curves of the sessions a summary compares, as data for a chart:
each session's points of a tag, and each seed group's band (at each step,
the members' values as `Stats`)."""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import TypeVar

from naavik.reporting.events import Point
from naavik.reporting.sessions import ReportError
from naavik.reporting.summary import Stats, Summary, stats_of

#: The most points a curve has unless asked otherwise.
DEFAULT_MAX_POINTS = 2000


@dataclass(frozen=True)
class SessionCurve:
    """A session's points of `tag`, by step (merged over its attempts, a
    resumed step's later value kept); non-finite values left out and counted."""

    session_id: str
    tag: str
    points: list[Point]
    nonfinite: int
    #: How many points there were before the curve was reduced (None: not).
    reduced_from: int | None


@dataclass(frozen=True)
class BandPoint:
    step: int
    #: The members' values at `step`; `missing`: members without that step.
    stats: Stats


@dataclass(frozen=True)
class GroupBand:
    """A seed group's `tag` at each step any member wrote it."""

    group: str
    tag: str
    points: list[BandPoint]
    reduced_from: int | None


@dataclass(frozen=True)
class Curves:
    tags: list[str]
    sessions: list[SessionCurve]
    #: Empty when the summary does not group by seed.
    bands: list[GroupBand]
    problems: list[str] = field(default_factory=list)


def session_curves(summary: Summary, tags: Sequence[str], *,
                   max_points: int = DEFAULT_MAX_POINTS) -> Curves:
    """The curves of `tags` for every session of `summary` and every seed
    group of it. A curve longer than `max_points` is reduced: its steps cut
    into buckets, each keeping its first, lowest, highest and last point, so
    a spike stays. A session without a tag is a problem, not an error."""
    if isinstance(max_points, bool) or not isinstance(max_points, int) or max_points < 4:
        raise ReportError(f"max_points must be an integer of at least 4; got {max_points!r}")
    if not tags:
        raise ReportError("name the tag(s) whose curves to give")
    problems: list[str] = []
    curves: list[SessionCurve] = []
    by_session = {summary_.session_id: summary_ for summary_ in summary.sessions}
    for tag in tags:
        if not any(tag in item.record.scalars for item in summary.sessions):
            problems.append(f"{tag} is written by no session")
            continue
        for item in summary.sessions:
            points = item.record.scalars.get(tag)
            if not points:
                problems.append(f"{item.session_id}: {tag} is not written by this session")
                continue
            finite = [point for point in points if math.isfinite(point.value)]
            kept, reduced_from = _reduced(finite, max_points, lambda point: point.value)
            curves.append(SessionCurve(item.session_id, tag, kept, len(points) - len(finite), reduced_from))
    bands = []
    for group in summary.groups or ():
        members = [by_session[member] for member in group.members]
        for tag in tags:
            band = _band(members, tag)
            if band:
                kept, reduced_from = _reduced(band, max_points, lambda point: point.stats.mean)
                bands.append(GroupBand(group.name, tag, kept, reduced_from))
    return Curves(list(tags), curves, bands, problems)


def _band(members, tag: str) -> list[BandPoint]:
    """At each step any member wrote `tag`: the members' values there."""
    values: dict[int, list[float]] = {}
    for member in members:
        for point in member.record.scalars.get(tag) or ():
            values.setdefault(point.step, []).append(point.value)
    return [BandPoint(step, stats_of(values[step], len(members) - len(values[step])))
            for step in sorted(values)]


Item = TypeVar("Item")


def _reduced(points: list[Item], max_points: int,
             value: Callable[[Item], float | None]) -> tuple[list[Item], int | None]:
    """`points` (in step order) at most `max_points` of them: each of
    `max_points // 4` buckets keeps its first, lowest, highest and last
    point (by `value`; a point without one is only kept as first or last)."""
    if len(points) <= max_points:
        return points, None
    buckets = max_points // 4
    kept: list[Item] = []
    for index in range(buckets):
        start, end = index * len(points) // buckets, (index + 1) * len(points) // buckets
        valued = [position for position in range(start, end) if value(points[position]) is not None]
        chosen = {start, end - 1}
        if valued:
            chosen.add(min(valued, key=lambda position: value(points[position])))
            chosen.add(max(valued, key=lambda position: value(points[position])))
        kept += [points[position] for position in sorted(chosen)]
    return kept, len(points)
