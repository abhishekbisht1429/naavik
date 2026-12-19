"""Decoding: summaries and recorded values as the plain numbers a
presentation holds.

Everything before this module works on summaries (the summary operators'
own) and arrays; everything a presentation holds is a number, a text, or
None where there is none. This is the one place the first becomes the
second, so it is the one place that decides how an undefined statistic or a
value that is not finite is said: as None, never as a number.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass

import numpy as np

from naavik.presentation import field as fields
from naavik.presentation.computing import operators
from naavik.presentation.presentations import AcrossPoint, BandBucket, LineBucket


def finite(value) -> float | None:
    """A number as itself; None when it is not finite."""
    return float(value) if math.isfinite(value) else None


def numbers(values) -> tuple:
    """Values as plain numbers, in order, None where not finite."""
    return tuple(finite(value) for value in np.asarray(values, np.float64).ravel())


def counted(summaries) -> tuple[int, int]:
    """(how many values the summaries count together, how many they left out as not finite)."""
    size = operators().size(summaries)
    if size == 0:
        return 0, 0
    whole = fields.parts(operators().merged(summaries, np.zeros(size, np.int64), 1))
    return int(whole["count"][0]), int(whole["nonfinite"][0])


def line_buckets(field: fields.Field, said: Mapping[str, np.ndarray], mean: np.ndarray, entries) -> tuple[LineBucket, ...]:
    """A line's buckets: the `entries` of a field over (session, start), each
    from the field's parts `said` and `mean` (read once, for every line)."""
    made = []
    for index in entries:
        summary = {name: part[index] for name, part in said.items()}
        holds = summary["count"] > 0
        made.append(LineBucket(
            start=int(field.coordinates["start"][index]), count=int(summary["count"]), nonfinite=int(summary["nonfinite"]),
            mean=float(mean[index]) if holds else None,
            low=float(summary["low"]) if holds else None,
            low_iteration=int(summary["low_iteration"]) if holds else None,
            high=float(summary["high"]) if holds else None,
            high_iteration=int(summary["high_iteration"]) if holds else None,
            first_value=finite(summary["first_value"]), first_value_iteration=int(summary["first_iteration"]),
            last_value=finite(summary["last_value"]), last_value_iteration=int(summary["last_iteration"])))
    return tuple(made)


@dataclass(frozen=True)
class BandStatistics:
    """What a band's buckets are read from, read once for every band: of the
    field of each member's mean per bucket (`across`), its mean, deviation and
    parts; of the field of every value (`pooled`), its parts."""

    across: fields.Field
    mean: np.ndarray
    deviation: np.ndarray
    of_means: Mapping[str, np.ndarray]
    of_all: Mapping[str, np.ndarray]

    @classmethod
    def of(cls, across: fields.Field, pooled: fields.Field) -> BandStatistics:
        return cls(across, fields.mean(across.summaries), fields.sample_deviation(across.summaries),
                   fields.parts(across.summaries), fields.parts(pooled.summaries))


def band_buckets(read: BandStatistics, entries, members: int) -> list[BandBucket]:
    """A band's buckets at `entries` of two fields over (group, start) with
    the same entries: `across`, each member's mean in the bucket as one
    value (the statistics across the members, each counting once), and
    `pooled`, every value of every member (the lowest and highest recorded)."""
    made = []
    for at in entries:
        seeds = int(read.of_means["count"][at])
        made.append(BandBucket(
            start=int(read.across.coordinates["start"][at]), seeds=seeds, missing=members - seeds,
            mean=float(read.mean[at]), deviation=float(read.deviation[at]) if seeds > 1 else None,
            lowest_mean=float(read.of_means["low"][at]), highest_mean=float(read.of_means["high"][at]),
            low=float(read.of_all["low"][at]), high=float(read.of_all["high"][at])))
    return made


def points_of_lines(field: fields.Field, lines: int) -> list[tuple[AcrossPoint, ...]]:
    """The points of each of `lines` lines, from a field over (line, x) of
    single values, one per session, merged where they share an x: its
    statistics read once, for every line."""
    mean, deviation = fields.mean(field.summaries), fields.sample_deviation(field.summaries)
    said = fields.parts(field.summaries)
    points: list[list[AcrossPoint]] = [[] for _ in range(lines)]
    for entry, line in enumerate(field.coordinates["line"]):
        points[int(line)].append(AcrossPoint(
            x=float(field.coordinates["x"][entry]), sessions=int(said["count"][entry]), mean=float(mean[entry]),
            deviation=float(deviation[entry]) if said["count"][entry] > 1 else None,
            low=float(said["low"][entry]), high=float(said["high"][entry])))
    return [tuple(of_line) for of_line in points]


__all__ = ["BandStatistics", "band_buckets", "counted", "finite", "line_buckets", "numbers", "points_of_lines"]
