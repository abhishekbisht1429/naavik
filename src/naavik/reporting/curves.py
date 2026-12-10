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
from naavik.reporting.summary import Stats, Summary, _stats_of_entries, operators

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
    """At each step any member wrote `tag`: the members' values there, each
    member's value one value of the step (merged step by step, at once)."""
    steps, values = [], []
    for member in members:
        for point in member.record.scalars.get(tag) or ():
            steps.append(point.step)
            values.append(point.value)
    if not steps:
        return []
    compute = operators()
    at = sorted(set(steps))
    place = {step: index for index, step in enumerate(at)}
    merged = compute.merged(compute.of_values(steps, values), [place[step] for step in steps], len(at))
    parts = compute.parts(merged)
    stats = _stats_of_entries(merged, [len(members) - int(count) - int(nonfinite)
                                       for count, nonfinite in zip(parts["count"], parts["nonfinite"])])
    return [BandPoint(step, of_step) for step, of_step in zip(at, stats)]


Item = TypeVar("Item")


def _reduced(points: list[Item], max_points: int,
             value: Callable[[Item], float | None]) -> tuple[list[Item], int | None]:
    """`points` (in step order, a step each) at most `max_points` of them:
    their steps are put into buckets of equal width -- the least power of two
    that leaves at most `max_points // 4` of them -- and each bucket keeps its
    first, lowest, highest and last point (by `value`; a point without one
    is only kept as first or last). A bucket is a range of steps, the same
    whatever was recorded in it, so a spike stays where it was."""
    if len(points) <= max_points:
        return points, None
    steps = [point.step for point in points]
    width = 2
    while math.ceil((steps[-1] - steps[0] + 1) / width) > max_points // 4:
        width *= 2
    bucket = [(step - 1) // width for step in steps]
    starts = [index for index in range(len(points)) if index == 0 or bucket[index] != bucket[index - 1]]
    compute = operators()
    parts = compute.parts(compute.of_runs(
        steps, [math.nan if value(point) is None else value(point) for point in points], starts))
    keep = {int(step) for end in ("first", "last") for step in parts[f"{end}_iteration"]}
    keep.update(int(step) for end in ("low", "high") for step, count in zip(parts[f"{end}_iteration"], parts["count"]) if count)
    return [point for point in points if point.step in keep], len(points)
