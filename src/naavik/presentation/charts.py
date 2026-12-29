"""Charts of the analyses' values: every chart one expression of the
presentation algebra (spec `presentation-algebra-v2.md` §12).

Each analysis's value of a measure is read once (`analyses`: the link, the
reduction over its samples, the readout), so it is one member of whatever
it is merged into. A chart then

- joins its measures (1 to 3) on what they share: an analysis's placement,
  and the entries of a measure that keeps them; a point with only some of
  the measures is left out and said;
- holds the coordinates asked (a place along training, a setting's value,
  an entry), a restriction;
- pushes every point forward onto (its series, its value of each kept
  coordinate): the series is told apart by every coordinate neither kept,
  held nor averaged, and what lands together is merged, each analysis
  counting once (seeds, and settings averaged over);
- reads each merged point out: how many analyses, their mean, spread and
  extremes; or, for a histogram, counts every value in equal bins.

A measure's change along training is a gather on the checkpoints of one
analysed run (the one before, or the last), joined with the value by a
distance over every entry; it is computed before anything is held or merged.

Which slot of a figure shows what is not the chart's: a chart is the same
however it is turned.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np

from naavik.presentation import decoding
from naavik.presentation import field as fields
from naavik.presentation.analyses import (MOST_BINS, PLACE_ALONG_TRAINING, _analysed, _Analysed, _ordered, _same)
from naavik.presentation.computing import operators
from naavik.presentation.presentations import (AnalysedCheckpoint, AnalysisChart, ChartCoordinate, ChartMeasure,
                                               ChartPoint, ChartSeries, ChartStatistic, PresentationError, Selection)
from naavik.presentation.values import histogram_of

#: What a change along training is measured from: the checkpoint before, or the run's last.
CHANGES = ("previous", "final")
#: How a change is measured: the L2 distance over every entry, or that over the size of the value compared with.
DISTANCES = ("l2", "relative")
#: The most measures and the most coordinates kept a chart has (spec rule 14).
MOST_MEASURES, MOST_KEPT = 3, 2


@dataclass(frozen=True)
class _Space:
    """What a chart's points are placed in: the name of its ordered place coordinate, and the words for what
    has the points (the analyses along training; one session's batches, `presentation.batches`)."""

    place: str
    #: "<these> have no coordinate ..."
    these: str
    #: "no <one> is at ..."
    one: str
    #: What is said when the place is held at its last value (`{last}`: that value).
    at_last: str


_ANALYSES = _Space(PLACE_ALONG_TRAINING, "the analyses", "analysis",
                   "at {last:g} along training: the last place any analysis is at")


def analysis_chart(selection: Selection, measures: Sequence[ChartMeasure], keep: Sequence[str] = (), *,
                   held: Mapping[str, Any] | None = None, averaged: Sequence[str] = (), bins: int | None = None,
                   along: str = "iteration", repeats: str = "newest", analysis: str | None = None,
                   checkpoints: Sequence[AnalysedCheckpoint] | None = None,
                   combines: Mapping[str, Any] | None = None) -> AnalysisChart:
    """A chart of the selected analyses: `measures` (1 to 3, `ChartMeasure`)
    at each value of the coordinates in `keep` (at most two: the place along
    training, `PLACE_ALONG_TRAINING`; a setting the analyses differ in, by
    the name their series give it; an axis of a measure's entries). Every
    other coordinate is a series, unless `held` at one value or `averaged`
    over (a setting only); the place along training, when not kept or held,
    is each series' points in order (nothing kept) or held at the last place
    any analysis is at. Seeds are averaged over when the selection groups
    them, each analysis counting once. `bins`: one measure, nothing kept,
    counted in that many equal bins per series, wherever along training.
    `along`, `repeats`, `analysis`, `checkpoints`: as `analysis_values`."""
    measures, keep, held, averaged = _asked(measures, keep, held, averaged, bins)
    read = [_measured(selection, measure, repeats, analysis, along, checkpoints, combines) for measure in measures]
    measures = tuple(measure for measure, _ in read)
    notes = list(dict.fromkeys(note for _, said in read for note in said.notes))
    joined, axes, left_out = _joined([said for _, said in read], measures)
    if left_out:
        notes.append(f"{left_out} analysed checkpoints have a value of only some of "
                     f"{', '.join(measure.name for measure in measures)}: left out")
    return _chart(joined, axes, measures, keep, held, averaged, bins, notes, _ANALYSES, along, repeats)


def _chart(joined: list[_Point], axes: tuple[str, ...], measures, keep, held, averaged, bins, notes: list[str],
           space: _Space, along: str, repeats: str) -> AnalysisChart:
    """The chart of the points `joined` (each with a value of every measure, placed in `space`): its
    coordinates treated as asked, the points pushed forward onto their series and read out."""
    if not joined:
        raise PresentationError(f"no {space.one} has a value of each of {', '.join(measure.name for measure in measures)}")
    coordinates = _coordinates(joined, axes, space.place)
    treatment, held, said = _treated(coordinates, keep, held, averaged, bins, space)
    notes = notes + said
    kept = [point for point in joined if all(_same(point.coordinates.get(name)) == _same(value)
                                             for name, value in held.items())]
    if not kept:
        raise PresentationError(f"no {space.one} is at " + ", ".join(f"{name}={_said(value)}" for name, value in held.items()))
    series_of = [name for name in coordinates if treatment[name] == "series"]
    files = {point.file for point in kept}
    made = _series(kept, measures, keep, series_of, treatment.get(space.place) == "point", len(files) > 1,
                   coordinates, bins, space.place)
    merged = any(statistic.analyses > 1 for each in made for point in each.points for statistic in point.measures)
    averaging = [name for name in coordinates if treatment[name] == "averaged"]
    if averaging:
        notes.append(f"each point averages over {', '.join(averaging)} and any seed, each analysis counting once")
    elif merged:
        notes.append("each point is the mean over the analyses that differ only in a seed, each counting once")
    return AnalysisChart(
        measures=measures, keep=keep,
        coordinates=tuple(ChartCoordinate(name, of, ordered, tuple(values), treatment[name], held.get(name))
                          for name, (of, ordered, values) in coordinates.items()),
        series=tuple(made), ranges=_ranges(made, len(measures), bins), bins=bins, along=along, repeats=repeats,
        notes=tuple(dict.fromkeys(notes)))


# -- what is asked ----------------------------------------------------------------------------------


def _asked(measures, keep, held, averaged, bins):
    """The request checked: (measures, keep, held, averaged) as tuples and a dict."""
    measures = tuple(measures)
    if not 1 <= len(measures) <= MOST_MEASURES:
        raise PresentationError(f"a chart measures 1 to {MOST_MEASURES} values; got {len(measures)}")
    for measure in measures:
        if not isinstance(measure, ChartMeasure):
            raise PresentationError(f"a chart's measure is a ChartMeasure; got {measure!r}")
        if measure.change is not None and measure.change not in CHANGES:
            raise PresentationError(f"a change is measured from one of {', '.join(CHANGES)}; got {measure.change!r}")
        if measure.distance not in DISTANCES:
            raise PresentationError(f"a change is measured as one of {', '.join(DISTANCES)}; got {measure.distance!r}")
    names = [measure.name for measure in measures]
    if len(set(names)) != len(names):
        raise PresentationError(f"each measure of a chart is another value; got {', '.join(names)}")
    keep = tuple(keep)
    if len(keep) > MOST_KEPT or len(set(keep)) != len(keep):
        raise PresentationError(f"a chart keeps at most {MOST_KEPT} different coordinates on its axes; got {', '.join(keep)}")
    held, averaged = dict(held or {}), tuple(averaged)
    for name in keep:
        if name in held or name in averaged:
            raise PresentationError(f"{name} is kept on an axis: it is not also held or averaged over")
    for name in averaged:
        if name in held:
            raise PresentationError(f"{name} is held at one value: it is not also averaged over")
    if bins is not None:
        if isinstance(bins, bool) or not isinstance(bins, int) or not 1 <= bins <= MOST_BINS:
            raise PresentationError(f"a histogram has from 1 to {MOST_BINS} bins; got {bins!r}")
        if len(measures) != 1 or keep:
            raise PresentationError("a histogram counts one measure, with nothing kept on an axis")
    return measures, keep, held, averaged


# -- each measure, read once per analysis ----------------------------------------------------------


class _Point:
    """A point of the join: an analysed checkpoint (and an entry of a measure that keeps entries), its
    coordinates, and its value of each measure."""

    __slots__ = ("coordinates", "file", "values")

    def __init__(self, coordinates: dict, file, values: list) -> None:
        self.coordinates = coordinates
        self.file = file
        self.values = values


class _Read:
    """One measure's values: {(placement, entry parts): value} with each placement's coordinates."""

    def __init__(self, analysed: _Analysed | None, notes: list[str], entries: tuple[str, ...]) -> None:
        #: The analyses it is read from (None: values that are not analyses', `presentation.batches`).
        self.analysed = analysed
        self.notes = notes
        #: The names of the entry axes it keeps (() when it is one value per analysis).
        self.entries = entries
        self.values: dict[tuple, float] = {}


def _measured(selection, measure: ChartMeasure, repeats, analysis, along, checkpoints,
              combines=None) -> tuple[ChartMeasure, _Read]:
    """(the measure with its field given, its values)."""
    analysed, field, notes = _analysed(selection, measure.quantity, measure.field, repeats, analysis, along, checkpoints,
                                       combines)
    measure = ChartMeasure(measure.quantity, field, measure.entry, measure.change, measure.distance)
    if measure.entry is not None:
        analysed = analysed.only(measure.entry, measure.quantity)
    keeps = measure.entry is None and measure.change is None and analysed.axis is not None
    read = _Read(analysed, notes, tuple(axis.name for axis in analysed.entry_axes) if keeps else ())
    values = analysed.values(field)
    if measure.change is not None:
        _changes(read, values, measure)
        return measure, read
    undefined = 0
    for (each, _), entry, value in zip(analysed.entries(), analysed.reduced.coordinates["entry"], values):
        if value is None:
            undefined += 1
            continue
        read.values[(each.placement, analysed.parts[int(entry)] if keeps else ())] = value
    if undefined:
        read.notes = read.notes + [f"{undefined} values of {measure.name} are not defined ({field}): left out"]
    return measure, read


def _changes(read: _Read, values: list[float | None], measure: ChartMeasure) -> None:
    """Each analysed checkpoint's distance from the one before it in its run (or the run's last), every entry
    of the measure together: a gather on the checkpoints of one run (spec §5.5), before anything is merged."""
    analysed = read.analysed
    placements = list(dict.fromkeys(int(placement) for placement in analysed.reduced.coordinates["placement"]))
    row = {placement: index for index, placement in enumerate(placements)}
    vectors = np.full((len(placements), len(analysed.labels)), math.nan)
    for placement, entry, value in zip(analysed.reduced.coordinates["placement"], analysed.reduced.coordinates["entry"],
                                       values):
        if value is not None:
            vectors[row[int(placement)], int(entry)] = value
    runs: dict[tuple, list[int]] = {}
    for placement in placements:
        runs.setdefault(analysed.found[placement].shown.run, []).append(placement)
    compared, now, other = [], [], []
    for of_run in runs.values():
        of_run.sort(key=lambda placement: analysed.found[placement].shown.checkpoint)
        for index, placement in enumerate(of_run):
            if measure.change == "previous" and index == 0:
                continue                                   # nothing before the first
            compared.append(placement)
            now.append(row[placement])
            other.append(row[of_run[index - 1] if measure.change == "previous" else of_run[-1]])
    if not compared:
        return
    a, b = vectors[np.array(now, np.int64)], vectors[np.array(other, np.int64)]
    distances = (operators().relative_distances if measure.distance == "relative" else operators().distances)(a, b)
    undefined = 0
    for placement, distance in zip(compared, decoding.numbers(distances)):
        if distance is None:
            undefined += 1
            continue
        read.values[(analysed.found[placement].placement, ())] = distance
    if undefined:
        read.notes = read.notes + [f"{undefined} changes of {measure.quantity} are not defined (no entry finite in "
                                   "both, or nothing to compare with): left out"]


# -- the join ----------------------------------------------------------------------------------------


def _joined(read: list[_Read], measures: tuple[ChartMeasure, ...]) -> tuple[list[_Point], tuple[str, ...], int]:
    """(the points where every measure has a value, the entry axes they are along, how many analysed
    checkpoints have only some of the measures): the measures joined on the placement and, where a
    measure keeps entries, on its entries (spec rule 15)."""
    first = read[0].analysed
    by_placement = {each.placement: (each, first.at[index]) for index, each in enumerate(first.found)}
    for each in read[1:]:
        for index, placed in enumerate(each.analysed.found):
            by_placement.setdefault(placed.placement, (placed, each.analysed.at[index]))

    def placed_at(placement) -> tuple[dict, Any]:
        placed, at = by_placement[placement]
        return {PLACE_ALONG_TRAINING: at, **placed.shown.group_settings}, placed.shown.analysis_group[0]

    return _join(read, measures, placed_at)


def _join(read: list[_Read], measures: tuple[ChartMeasure, ...],
          placed_at: Callable[[Any], tuple[dict, Any]]) -> tuple[list[_Point], tuple[str, ...], int]:
    """`_joined`, of values placed anywhere: `placed_at(placement)` gives a placement's coordinates and the
    file its series are told apart by."""
    keeping = [(measure, each) for measure, each in zip(measures, read) if each.entries]
    axes = keeping[0][1].entries if keeping else ()
    for measure, each in keeping[1:]:
        if each.entries != axes:
            raise PresentationError(
                f"{keeping[0][0].name} has entries along {', '.join(axes)} and {measure.name} along "
                f"{', '.join(each.entries)}: measures that keep their entries join only along the same axes; "
                "name one entry of one of them")
    keys = list(keeping[0][1].values) if keeping else list(dict.fromkeys(key for each in read for key in each.values))
    points, every, whole = [], set(), set()
    for placement, parts in keys:
        values = [each.values.get((placement, parts if each.entries else ())) for each in read]
        whole.add(placement)
        if any(value is None for value in values):
            continue
        every.add(placement)
        coordinates, file = placed_at(placement)
        points.append(_Point({**coordinates, **dict(zip(axes, parts))}, file, values))
    for each in read:
        whole.update(placement for placement, _ in each.values)
    return points, axes, len(whole - every)


# -- coordinates and what is done with each -----------------------------------------------------------


def _coordinates(points: list[_Point], axes: tuple[str, ...], place: str) -> dict[str, tuple[str, bool, list]]:
    """Each coordinate of the points: (`place`, `setting` or `entries`, whether ordered, its values in order)."""
    settings: dict[str, dict] = {}
    for point in points:
        for name, value in point.coordinates.items():
            if name != place and name not in axes:
                settings.setdefault(name, {}).setdefault(_same(value), value)
    clash = [name for name in axes if name in settings]
    if clash:
        raise PresentationError(f"{', '.join(clash)} is both a setting of the analyses and an axis of a measure's "
                                "entries: name one entry of that measure")
    made: dict[str, tuple[str, bool, list]] = {
        place: ("place", True, sorted({point.coordinates[place] for point in points}))}
    for name, values in settings.items():
        ordered = _ordered(values.values())
        made[name] = ("setting", all(_number(value) for value in ordered), ordered)
    for name in axes:
        labels = list(dict.fromkeys(point.coordinates[name] for point in points))
        made[name] = ("entries", False, labels)
    return made


def _number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _treated(coordinates, keep, held, averaged, bins, space: _Space) -> tuple[dict[str, str], dict[str, Any], list[str]]:
    """(each coordinate's treatment, every coordinate held and its value, what is said of them)."""
    place = space.place
    for name in (*keep, *held, *averaged):
        if name not in coordinates:
            raise PresentationError(f"{space.these} have no coordinate {name!r}; they have: {', '.join(coordinates)}")
    notes: list[str] = []
    treatment: dict[str, str] = {}
    held = dict(held)
    for name, (of, _, values) in coordinates.items():
        if name in averaged and of != "setting":
            rule = ("is never averaged over: it mixes stages of training (keep it, hold it at one place, or make "
                    "each place a point)" if of == "place" else "is kept, held at one entry, or a series")
            raise PresentationError(f"{name} {rule}")
        if name in held and not any(_same(value) == _same(held[name]) for value in values):
            raise PresentationError(f"{name} has no value {_said(held[name])}; it has: "
                                    + ", ".join(_said(value) for value in values))
        treatment[name] = ("kept" if name in keep else "held" if name in held else
                           "averaged" if name in averaged else "series")
    if treatment[place] == "series":
        if bins is not None:
            treatment[place] = "pooled"
        elif not keep:
            treatment[place] = "point"
        else:
            last = coordinates[place][2][-1]
            held[place] = last
            treatment[place] = "held"
            notes.append(space.at_last.format(last=last))
    if bins is not None:
        for name, kind in treatment.items():
            if kind == "averaged":
                treatment[name] = "pooled"
    return treatment, held, notes


def _said(value) -> str:
    return f"{value:g}" if _number(value) else str(value)


# -- series and their points ---------------------------------------------------------------------------


def _series(points: list[_Point], measures, keep, series_of, place_is_point: bool, files: bool, coordinates,
            bins, place: str) -> list[ChartSeries]:
    """The points pushed forward onto (series, kept coordinates[, place]), each measure merged there."""
    order = {name: {_same(value): index for index, value in enumerate(coordinates[name][2])} for name in coordinates}
    series_keys: dict[tuple, int] = {}
    named: list[tuple[str, dict]] = []
    series, point_keys = [], []
    for point in points:
        key = (point.file, tuple(_same(point.coordinates.get(name)) for name in series_of))
        number = series_keys.get(key)
        if number is None:
            number = series_keys[key] = len(named)
            settings = {name: point.coordinates.get(name) for name in series_of}
            said = ", ".join(f"{name}={value}" for name, value in settings.items())
            if files:
                said = ", ".join(part for part in (str(point.file), said) if part)
            named.append((said or ", ".join(measure.name for measure in measures), settings))
        series.append(number)
        point_keys.append(tuple(order[name][_same(point.coordinates[name])] for name in keep)
                          + ((order[place][_same(point.coordinates[place])],) if place_is_point else ()))
    if bins is not None:
        values = np.array([point.values[0] for point in points], np.float64)
        span = operators().finite_range(values)
        groups = np.array(series, np.int64)
        return [ChartSeries(name, settings, (), histogram_of(values[groups == number], bins, span))
                for number, (name, settings) in enumerate(named)]
    codes: dict[tuple, int] = {}
    point_of = np.array([codes.setdefault(key, len(codes)) for key in point_keys], np.int64)
    keys = list(codes)
    coordinates_of = {"series": np.array(series, np.int64), "point": point_of}
    statistics = []
    for index in range(len(measures)):
        merged = fields.field_of_values(coordinates_of, np.ones(len(points), np.int64),
                                        [point.values[index] for point in points])
        parts = fields.parts(merged.summaries)
        mean, deviation = decoding.numbers(fields.mean(merged.summaries)), fields.sample_deviation(merged.summaries)
        low, high = decoding.numbers(parts["low"]), decoding.numbers(parts["high"])
        statistics.append({(int(of_series), int(of_point)): ChartStatistic(
            int(parts["count"][entry]), mean[entry],
            decoding.finite(deviation[entry]) if int(parts["count"][entry]) > 1 else None, low[entry], high[entry])
            for entry, (of_series, of_point) in enumerate(zip(merged.coordinates["series"], merged.coordinates["point"]))})
    made = []
    for number, (name, settings) in enumerate(named):
        found = sorted({int(of_point) for of_series, of_point in zip(series, point_of) if of_series == number},
                       key=lambda of_point: keys[of_point])
        made.append(ChartSeries(name, settings, tuple(
            ChartPoint(tuple(coordinates[keep_name][2][keys[of_point][position]] for position, keep_name in enumerate(keep)),
                       coordinates[place][2][keys[of_point][-1]] if place_is_point else None,
                       tuple(statistic[(number, of_point)] for statistic in statistics))
            for of_point in found)))
    return made


def _ranges(series: list[ChartSeries], measures: int, bins) -> tuple[tuple[float, float] | None, ...]:
    """Each measure's least and greatest value shown: of the points' means, or a histogram's edges."""
    if bins is not None:
        edges = [edge for each in series if each.histogram is not None for edge in each.histogram.edges]
        return ((min(edges), max(edges)) if edges else None,)
    made = []
    for index in range(measures):
        shown = [point.measures[index].mean for each in series for point in each.points
                 if point.measures[index].mean is not None]
        made.append((min(shown), max(shown)) if shown else None)
    return tuple(made)


__all__ = ["CHANGES", "DISTANCES", "MOST_KEPT", "MOST_MEASURES", "analysis_chart"]
