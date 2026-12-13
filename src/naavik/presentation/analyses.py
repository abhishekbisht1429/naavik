"""Analyses of a training's checkpoints: what each analysis says of a
quantity, placed at the checkpoint it analysed.

An analysis session went through samples (the batches of a test set; one
sample when it ran a single iteration) and recorded a quantity for each. Its
values of a quantity are reduced over those samples to one summary per
*entry* of the quantity -- one for a scalar, one per key for a family, one
per index for a tensor -- and every presentation here is a readout of those
summaries, composed with the link (`linking`: which session stands for
which analysis of which checkpoint) and the field operators:

- `analysis_values`: a cell per analysis, checkpoint and entry;
- `across_checkpoints`: each analysis's value as one value of its line at
  its checkpoint, the analyses that differ only in a seed (the analysis's
  own, the training's) on one line, each counting once;
- `value_over_training`: a quantity with an axis, as a grid of its entries
  against the checkpoints;
- `change_between_checkpoints`: how far an analysis of one training session
  moved from the checkpoint before, or stands from the last;
- `value_over_settings`: one value at one place along training, as a grid
  over two of the settings the analyses differ in;
- `analysis_against`: one value against another (and a third), a point per
  analysed run and place along training, a run's points on one path.

Each places an analysis *along training* (`along`): at its checkpoint's
training iteration, or at that iteration's share of its run's training (0
to 1; the run's length as its checkpoints' manifests said when the analysis
was planned), so runs of different lengths line up.

What an analysis's iterations are to a quantity is its *role*
(`naavik.quantities`): `sample` unless the quantity declares `progress`.
Over samples only what does not depend on their order is a value: a mean, a
lowest, a highest. A last value is one of a quantity whose iterations are
the steps of one process.
"""

from __future__ import annotations

import math
import statistics
from collections.abc import Callable, Mapping, Sequence
from contextlib import ExitStack
import dataclasses
from dataclasses import dataclass
from functools import cached_property
from typing import Any

import numpy as np

from naavik.presentation import decoding, linking, selecting
from naavik.presentation import field as fields
from naavik.presentation.computing import operators
from naavik.presentation.expressions import SOURCE_ITERATION
from naavik.presentation.presentations import (Across, AcrossLine, AnalysedCheckpoint, AnalysedRun, AnalysedWith, AnalysisCell,
                                               AnalysisHistogram,
                                               AnalysisQuantities, AnalysisQuantity, AnalysisSetting, AnalysisValues,
                                               EntryAxis,
                                               OverTrainingLine, PresentationError, RecordedSession, Selection,
                                               ValueCells, ValueOverSettings, ValueOverTraining, ValueScatter,
                                               ValuesAgainst)
from naavik.presentation.reading import RecordedScalars, SavedData, read_data_file, recorded_scalars
from naavik.presentation.series import Series, gathered
from naavik.presentation.values import histogram_of
from naavik.quantities import QuantityDeclaration

#: The values an analysis has of a quantity, by the quantity's role; the first is the one given unasked.
ANALYSIS_FIELDS = {"sample": ("mean", "min", "max"), "progress": ("last", "mean", "min", "max")}
#: What a change between checkpoints is measured against.
AGAINST = ("previous", "final")
#: What a place along training is: a checkpoint's training iteration, or its share of its run's training.
ALONG = ("iteration", "share")
#: The x of a presentation placed by share of training (`SOURCE_ITERATION` by iteration).
SHARE_OF_TRAINING = "share of training"
#: Past so many distinct shares of training, analyses are placed in this many equal parts of it.
MOST_SHARES, SHARE_PARTS = 40, 20
#: What colours the points of `analysis_against` by their place along training (else a setting's name).
PLACE_ALONG_TRAINING = "place along training"
#: Past so many values, a setting of numbers colours points by a scale rather than a colour each.
MOST_COLOURS = 8
#: The most bins a histogram of analyses' values has.
MOST_BINS = 200
#: The most values of one file reduced here; a larger tensor is summarised where it is recorded.
MOST_VALUES_OF_A_FILE = 2_000_000


@dataclass(frozen=True)
class _Analysed:
    """Every placement's quantity reduced over its samples, as one field: an
    entry per placement and entry of the quantity (its coordinates:
    `placement`, an index of `found`; `entry`, an index of `labels`)."""

    found: tuple[linking.Placed, ...]
    #: Each entry's label: a family's key, a tensor's label; None for a scalar's one entry.
    labels: tuple
    reduced: fields.Field
    axis: str | None
    role: str
    #: Each placement's place along training (as asked: its iteration, or its share of training).
    at: tuple[float, ...]
    #: The entries' axes each apart, and each entry's label along each of them (in `labels`' order).
    entry_axes: tuple[EntryAxis, ...] = ()
    parts: tuple[tuple[str, ...], ...] = ()

    @cached_property
    def groups(self) -> tuple[tuple, ...]:
        """Each placement's seed group (of the session shown for it)."""
        return tuple(each.shown.group for each in self.found)

    def only(self, label: str, quantity: str) -> _Analysed:
        """The same, with only the entry `label`."""
        if self.axis is None:
            raise PresentationError(f"{quantity} is one value per analysis: it has no entries to choose from")
        if label not in self.labels:
            raise PresentationError(f"{quantity} has no entry {label!r} along {self.axis}; it has: "
                                    + ", ".join(map(str, self.labels)))
        keep = self.reduced.coordinates["entry"] == self.labels.index(label)
        return dataclasses.replace(self, reduced=fields.restrict(self.reduced, keep))

    def entries(self) -> list[tuple[linking.Placed, Any]]:
        """(the placement, the entry's label) of each entry of `reduced`, in its order."""
        return [(self.found[int(placement)], self.labels[int(entry)])
                for placement, entry in zip(self.reduced.coordinates["placement"], self.reduced.coordinates["entry"])]

    def values(self, field: str) -> list[float | None]:
        """The `field` of each entry of `reduced`; None where it is not defined."""
        summaries = self.reduced.summaries
        read = {"mean": lambda: fields.mean(summaries), "min": lambda: fields.parts(summaries)["low"],
                "max": lambda: fields.parts(summaries)["high"],
                "last": lambda: fields.parts(summaries)["last_value"]}[field]()
        return list(decoding.numbers(read))


# -- the presentations ---------------------------------------------------------------------------


def analysis_values(selection: Selection, quantity: str, *, field: str | None = None,
                    repeats: str = "newest", analysis: str | None = None, entry: str | None = None,
                    along: str = "iteration", checkpoints: Sequence[AnalysedCheckpoint] | None = None) -> AnalysisValues:
    """`quantity` of the selected analyses: a cell per analysis, checkpoint
    and entry, each with the value asked for (`field`: `mean`, `min` or
    `max`, and `last` for a quantity whose iterations are progress; None:
    the first its role has) and what it says over its samples: how many it
    counts and left out, their mean, spread and extremes. An analysis run
    again on a checkpoint is shown by its newest repeat (`repeats="pooled"`:
    every repeat's samples as one analysis's). `analysis`: only the analyses
    that ran that analysis session file; `entry`: only that entry of a
    quantity with an axis (a family's key, a tensor's label); `along`: each
    cell's place along training (`at`), its iteration or its share of
    training (see `ALONG`); `checkpoints`: only the analyses they name (see
    `AnalysedCheckpoint`; None: every one)."""
    analysed, field, notes = _analysed(selection, quantity, field, repeats, analysis, along, checkpoints)
    if entry is not None:
        analysed = analysed.only(entry, quantity)
    summaries = analysed.reduced.summaries
    said, values = fields.parts(summaries), analysed.values(field)
    mean, deviation = fields.mean(summaries), fields.sample_deviation(summaries)
    cells, named = [], {}
    for index, ((each, label), placement) in enumerate(zip(analysed.entries(), analysed.reduced.coordinates["placement"])):
        shown = each.shown
        if shown.analysis not in named:
            settings = dict(shown.analysis[1])
            named[shown.analysis] = (", ".join(f"{key}={value}" for key, value in settings.items())
                                     or shown.analysis[0] or quantity, settings)
        name, settings = named[shown.analysis]
        count = int(said["count"][index])
        cells.append(AnalysisCell(
            analysis=name, settings=settings, launch=shown.trained[0], experiment=shown.trained[1],
            checkpoint=shown.checkpoint, entry=label, session_id=shown.session.session_id,
            repeats=each.repeats, value=values[index], samples=count,
            nonfinite=int(said["nonfinite"][index]), missing_weight=int(said["missing_weight"][index]),
            mean=decoding.finite(mean[index]), deviation=decoding.finite(deviation[index]) if count > 1 else None,
            low=decoding.finite(said["low"][index]), high=decoding.finite(said["high"][index]),
            file=shown.analysis[0], analysis_launch=shown.launch, analysis_experiment=shown.experiment,
            others=tuple(older.session.session_id for older in each.older), at=analysed.at[int(placement)]))
    unweighed = sum(cell.missing_weight for cell in cells)
    if unweighed:
        notes.append(f"{unweighed} values of {quantity} have no weight where one is declared: left out of the means")
    return AnalysisValues(quantity=quantity, field=field, role=analysed.role, repeats=repeats, axis=analysed.axis,
                          cells=tuple(cells), notes=tuple(notes), along=along)


def across_checkpoints(selection: Selection, quantity: str, *, field: str | None = None,
                       repeats: str = "newest", analysis: str | None = None, along: str = "iteration",
                       checkpoints: Sequence[AnalysedCheckpoint] | None = None) -> Across:
    """`quantity` of the selected analyses against the training iteration of
    the checkpoint each analysed: an analysis's value (`field`, as
    `analysis_values`) is one value of its line at its checkpoint. A line is
    the analyses that differ only in a seed -- the analysis's own, or the
    training's -- each counting once: its spread is across those analyses,
    not over any one's samples. A quantity with an axis has a line per entry.
    `along`: the x is the iteration, or the share of training (`ALONG`);
    `checkpoints` as `analysis_values`."""
    analysed, field, notes = _analysed(selection, quantity, field, repeats, analysis, along, checkpoints)
    lines = _Lines(quantity)
    line, at, values, undefined = [], [], [], []
    for placement, (each, entry), value in zip(analysed.reduced.coordinates["placement"], analysed.entries(),
                                               analysed.values(field)):
        shown = each.shown
        if value is None:
            undefined.append(shown.session.session_id)
            continue
        line.append(lines.number((analysed.groups[placement], entry), lambda: {
            **shown.group_settings, **({} if entry is None else {analysed.axis: entry})}))
        at.append(analysed.at[int(placement)]); values.append(value)
    if undefined:
        notes.append(f"no {field} of {quantity}, left out: {', '.join(dict.fromkeys(undefined))}")
    return Across(quantity=quantity, field=field, x=_x(along), lines=_lines(lines.named, line, at, values),
                  notes=tuple(notes))


def value_over_training(selection: Selection, quantity: str, *, field: str | None = None,
                        repeats: str = "newest", analysis: str | None = None,
                        along: str = "iteration", checkpoints: Sequence[AnalysedCheckpoint] | None = None) -> ValueOverTraining:
    """A quantity with an axis (a family, a tensor with an axis beside its
    samples) of the selected analyses, as a grid per line: its entries down,
    the checkpoints across, each cell the mean over the line's analyses
    (those that differ only in a seed, each counting once) of each one's
    value of that entry (`field`, as `analysis_values`). `along`: the
    columns are iterations, or shares of training (`ALONG`); `checkpoints`
    as `analysis_values`."""
    analysed, field, notes = _analysed(selection, quantity, field, repeats, analysis, along, checkpoints)
    if analysed.axis is None:
        raise PresentationError(f"{quantity} is one value per analysis: it has no axis to lay against the checkpoints "
                                "(it is drawn across checkpoints)")
    groups: dict[tuple, list[int]] = {}
    for placement in dict.fromkeys(int(placement) for placement in analysed.reduced.coordinates["placement"]):
        groups.setdefault(analysed.groups[placement], []).append(placement)
    number = {group: index for index, group in enumerate(groups)}
    group_of = np.array([number.get(of_placement, -1) for of_placement in analysed.groups], np.int64)
    # Each placement's column: its place along training, numbered in order.
    points = sorted(set(analysed.at))
    column_of = {point: index for index, point in enumerate(points)}
    checkpoint_of = np.array([column_of[point] for point in analysed.at], np.int64)
    # Each placement's group and checkpoint, at every entry of it that has a value.
    read = analysed.values(field)
    defined = np.array([value is not None for value in read], bool)
    placement = analysed.reduced.coordinates["placement"][defined]
    group, entry, checkpoint = group_of[placement], analysed.reduced.coordinates["entry"][defined], checkpoint_of[placement]
    values = [value for value in read if value is not None]
    # Each analysis's value is one value of its line's cell: lifted already, pushed forward onto the cells.
    cells = fields.field_of_values({"group": group, "entry": entry, "checkpoint": checkpoint},
                                   np.ones(len(values), np.int64), values)
    mean = decoding.numbers(fields.mean(cells.summaries))
    at = {(int(of_group), int(of_entry), int(of_checkpoint)): mean[index] for index, (of_group, of_entry, of_checkpoint)
          in enumerate(zip(cells.coordinates["group"], cells.coordinates["entry"], cells.coordinates["checkpoint"]))}
    made = []
    for index, members in enumerate(groups.values()):
        settings = analysed.found[members[0]].shown.group_settings
        columns = sorted({int(checkpoint_of[member]) for member in members})
        made.append(OverTrainingLine(
            name=", ".join(f"{name}={setting}" for name, setting in settings.items()) or quantity, settings=settings,
            checkpoints=tuple(points[column] for column in columns),
            values=tuple(tuple(at.get((index, row, column)) for column in columns) for row in range(len(analysed.labels))),
            analyses=tuple(sum(int(checkpoint_of[member]) == column for member in members) for column in columns)))
    shown_values = [value for value in mean if value is not None]
    span = operators().finite_range(shown_values) if shown_values else None
    return ValueOverTraining(quantity=quantity, field=field, role=analysed.role, repeats=repeats, axis=analysed.axis,
                             entries=tuple(str(label) for label in analysed.labels), lines=tuple(made),
                             low=None if span is None else span[0], high=None if span is None else span[1],
                             notes=tuple(notes), along=along)


def change_between_checkpoints(selection: Selection, quantity: str, *, against: str = "previous",
                               field: str | None = None, repeats: str = "newest",
                               analysis: str | None = None, along: str = "iteration",
                               checkpoints: Sequence[AnalysedCheckpoint] | None = None) -> Across:
    """How far `quantity` moved as the model trained: for each analysis of
    one training session, the distance between its values (`field`, every
    entry of the quantity together) at a checkpoint and at the checkpoint
    before it (`against="previous"`), or at its last one (`"final"`). Those
    distances are placed as `across_checkpoints` places values: a line per
    seed group, each analysed training session counting once; `along` as
    there (the checkpoints compared are those placed); `checkpoints` as
    `analysis_values` (the checkpoints compared are among them)."""
    if against not in AGAINST:
        raise PresentationError(f"a change is measured against one of {', '.join(AGAINST)}; got {against!r}")
    analysed, field, notes = _analysed(selection, quantity, field, repeats, analysis, along, checkpoints)
    placements = list(dict.fromkeys(int(placement) for placement in analysed.reduced.coordinates["placement"]))
    row = {placement: index for index, placement in enumerate(placements)}
    # Each placement's values as one row over every entry; nothing there: NaN, not compared.
    vectors = np.full((len(placements), len(analysed.labels)), math.nan)
    for placement, entry, value in zip(analysed.reduced.coordinates["placement"], analysed.reduced.coordinates["entry"],
                                       analysed.values(field)):
        if value is not None:
            vectors[row[int(placement)], int(entry)] = value
    runs: dict[tuple, list[int]] = {}
    for placement in placements:
        runs.setdefault(analysed.found[placement].shown.run, []).append(placement)
    compared, now, other = [], [], []
    for of_run in runs.values():
        of_run.sort(key=lambda placement: analysed.found[placement].shown.checkpoint)
        for index, placement in enumerate(of_run):
            if against == "previous" and index == 0:
                continue                                   # nothing before the first
            compared.append(placement)
            now.append(row[placement])
            other.append(row[of_run[index - 1] if against == "previous" else of_run[-1]])
    distances = operators().distances(vectors[np.array(now, np.int64)], vectors[np.array(other, np.int64)])
    lines = _Lines(quantity)
    line, at, values, apart = [], [], [], []
    for placement, distance in zip(compared, decoding.numbers(distances)):
        shown = analysed.found[placement].shown
        if distance is None:
            apart.append(f"{shown.trained[1]} at {shown.checkpoint}")
            continue
        line.append(lines.number(shown.group, lambda: shown.group_settings))
        at.append(analysed.at[placement]); values.append(distance)
    if apart:
        notes.append(f"no value of {quantity} in common to compare, left out: {', '.join(apart)}")
    said = "change since the checkpoint before" if against == "previous" else "change from the last checkpoint"
    return Across(quantity=quantity, field=f"{said} ({field})", x=_x(along),
                  lines=_lines(lines.named, line, at, values), notes=tuple(notes))


def value_over_settings(selection: Selection, quantity: str, *, rows: str, columns: str | None, at: float | None = None,
                        fixed: Mapping[str, Any] | None = None, along: str = "iteration", field: str | None = None,
                        repeats: str = "newest", analysis: str | None = None,
                        entry: str | None = None, checkpoints: Sequence[AnalysedCheckpoint] | None = None) -> ValueOverSettings:
    """`quantity` of the selected analyses at one place along training (`at`,
    as `along` places them; None: the last any is at), over two of the
    settings they differ in (`rows`, `columns`: names as their lines name
    them; `columns` None: over `rows` alone, one column): a cell per pair
    of their values, each the mean of the values
    (`field`, as `analysis_values`) of the analyses there, each counting
    once. A setting in `fixed` is held at its value; any other one, and
    every seed, is averaged over (said). A quantity with an axis is laid out
    one `entry` at a time; `checkpoints` as `analysis_values`."""
    analysed, field, notes = _analysed(selection, quantity, field, repeats, analysis, along, checkpoints)
    if entry is not None or analysed.axis is not None:
        if entry is None:
            raise PresentationError(f"{quantity} has a value per {analysed.axis}: name the one entry of it to lay "
                                    "over two settings")
        analysed = analysed.only(entry, quantity)
    points = sorted(set(analysed.at[int(placement)] for placement in analysed.reduced.coordinates["placement"]))
    at = points[-1] if at is None else at
    if at not in points:
        raise PresentationError(f"no analysis of {quantity} is at {at:g} along training ({along}); they are at: "
                                + ", ".join(f"{point:g}" for point in points))
    named = {name for each in analysed.found for name in each.shown.group_settings}
    fixed = dict(fixed or {})
    laid = (rows,) if columns is None else (rows, columns)
    for name in (*laid, *fixed):
        if name not in named:
            raise PresentationError(f"the analyses do not differ in {name!r}; they differ in: "
                                    + (", ".join(sorted(named)) or "nothing"))
    if rows == columns:
        raise PresentationError(f"{rows!r} is down the rows: lay another setting across the columns")
    if set(laid) & set(fixed):
        raise PresentationError("a setting laid out over the rows or columns is not also held at one value")
    # Every value of the settings laid out among all the analyses, so a grid keeps its shape whatever is held.
    labels = {name: _ordered({_same(each.shown.group_settings.get(name)): each.shown.group_settings.get(name)
                              for each in analysed.found}.values()) for name in laid}
    index = {name: {_same(value): number for number, value in enumerate(labels[name])} for name in laid}
    held = {name: _same(value) for name, value in fixed.items()}
    sums: dict[tuple[int, int], list[float]] = {}
    seen: dict[str, set] = {}
    for (each, _), placement, value in zip(analysed.entries(), analysed.reduced.coordinates["placement"],
                                          analysed.values(field)):
        settings = each.shown.group_settings
        if value is None or analysed.at[int(placement)] != at or any(
                _same(settings.get(name)) != wanted for name, wanted in held.items()):
            continue
        cell = (index[rows][_same(settings.get(rows))], 0 if columns is None else index[columns][_same(settings.get(columns))])
        sums.setdefault(cell, []).append(value)
        for name, setting in settings.items():
            seen.setdefault(name, set()).add(_same(setting))
    if not sums:
        raise PresentationError(f"no analysis has a value of {quantity} at {at:g} along training ({along})"
                                + (" with " + ", ".join(f"{name}={value}" for name, value in fixed.items()) if fixed else ""))
    shape = (len(labels[rows]), 1 if columns is None else len(labels[columns]))
    values = [statistics.fmean(sums[(row, column)]) if (row, column) in sums else None
              for row in range(shape[0]) for column in range(shape[1])]
    counts = tuple(len(sums.get((row, column), ())) for row in range(shape[0]) for column in range(shape[1]))
    averaged = tuple(name for name in seen if name not in laid and name not in fixed and len(seen[name]) > 1)
    if averaged:
        notes.append(f"each cell averages over {', '.join(averaged)} and any seed, each analysis counting once")
    elif max(counts) > 1:
        notes.append("each cell is the mean over the analyses that differ only in a seed, each counting once")
    empty = counts.count(0)
    if empty:
        notes.append(f"{empty} of {len(counts)} cells have no analysis at {at:g}")
    finite = [value for value in values if value is not None]
    span = operators().finite_range(finite)
    return ValueOverSettings(
        quantity=quantity, entry=entry, field=field, role=analysed.role, repeats=repeats, along=along, at=at,
        points=tuple(points), rows=rows, columns=columns,
        cells=ValueCells(shape[0], shape[1], tuple(values), float(span[0]), float(span[1]), row_axis=rows,
                         column_axis=columns or "", row_labels=tuple(str(value) for value in labels[rows]),
                         column_labels=None if columns is None else tuple(str(value) for value in labels[columns])),
        analyses=counts, fixed=fixed, averaged=averaged, notes=tuple(notes))


def analysis_histogram(selection: Selection, quantity: str, *, bins: int = 20, field: str | None = None,
                       repeats: str = "newest", analysis: str | None = None, entry: str | None = None,
                       along: str = "iteration", checkpoints: Sequence[AnalysedCheckpoint] | None = None) -> AnalysisHistogram:
    """`quantity` of the selected analyses counted in `bins` equal bins, from
    the least value to the greatest: each analysis's value (`field`, as
    `analysis_values`) counted once, wherever along training it is (those
    `along` can place). A quantity with an axis is counted one `entry` at a
    time; `checkpoints` as `analysis_values`."""
    if isinstance(bins, bool) or not isinstance(bins, int) or not 1 <= bins <= MOST_BINS:
        raise PresentationError(f"a histogram has from 1 to {MOST_BINS} bins; got {bins!r}")
    analysed, field, notes = _analysed(selection, quantity, field, repeats, analysis, along, checkpoints)
    if entry is not None or analysed.axis is not None:
        if entry is None:
            raise PresentationError(f"{quantity} has a value per {analysed.axis}: name the one entry of it to count")
        analysed = analysed.only(entry, quantity)
    every = analysed.values(field)
    values = [value for value in every if value is not None]
    if len(values) < len(every):
        notes.append(f"{len(every) - len(values)} of {len(every)} analyses have no finite value of {quantity}: not counted")
    return AnalysisHistogram(quantity=quantity, entry=entry, field=field, role=analysed.role, repeats=repeats,
                             histogram=histogram_of(np.asarray(values, np.float64), bins), analyses=len(values),
                             notes=tuple(notes))


def analysis_against(selection: Selection, x: str, y: str, z: str | None = None, *, colour_by: str | None = None,
                     field: str | None = None, repeats: str = "newest", analysis: str | None = None,
                     along: str = "iteration", checkpoints: Sequence[AnalysedCheckpoint] | None = None) -> ValuesAgainst:
    """One value of the selected analyses against another (`x`, `y`, and a
    third `z`): each a single value, or one entry of a quantity with an
    axis (`norm/fc1`). An analysis is paired with itself: a point per
    analysed run (a seed group, when the selection groups seeds: the mean
    of its analyses there, each counting once) and place along training
    where every one of them has a value (`field`, as `analysis_values`);
    what has only some is left out and said. A run's points are one path,
    in order along training. `colour_by`: a setting (a colour per value,
    or a scale for a number of many values), or `PLACE_ALONG_TRAINING`;
    `checkpoints` as `analysis_values`."""
    named = [name for name in (x, y, z) if name is not None]
    if len(set(named)) != len(named):
        raise PresentationError(f"each axis shows another value; got {', '.join(named)}")
    read = [_single(selection, name, field, repeats, analysis, along, checkpoints) for name in named]
    notes = list(dict.fromkeys(note for _, _, said in read for note in said))
    every = set.intersection(*(set(values) for values, _, _ in read))
    alone = len(set.union(*(set(values) for values, _, _ in read)) - every)
    if alone:
        notes.append(f"{alone} analyses have a value of only some of {', '.join(named)}: left out")
    if not every:
        raise PresentationError(f"no analysis has a value of each of {', '.join(named)}")
    # Each seed group's analyses at one place as one point: each coordinate their mean, each counting once.
    points: dict[tuple, dict] = {}
    for key in (key for key in read[0][0] if key in every):
        _, shown, at = read[0][0][key]
        made = points.setdefault((shown.group, at), {"shown": shown, "at": at, "values": []})
        made["values"].append(tuple(values[key][0] for values, _, _ in read))
    path_of = {group: index for index, group in enumerate(dict.fromkeys(group for group, _ in points))}
    ordered = sorted(points.values(), key=lambda point: (path_of[point["shown"].group], point["at"]))
    coordinates = [tuple(statistics.fmean(axis) for axis in zip(*point["values"])) for point in ordered]
    labels, label_order, shades = None, (), None
    if colour_by == PLACE_ALONG_TRAINING:
        shades = tuple(point["at"] for point in ordered)
    elif colour_by is not None:
        named_settings = {name for point in ordered for name in point["shown"].group_settings}
        if colour_by not in named_settings:
            raise PresentationError(f"points are coloured by {PLACE_ALONG_TRAINING} or a setting the analyses differ in "
                                    f"({', '.join(sorted(named_settings)) or 'none'}); got {colour_by!r}")
        values = [point["shown"].group_settings.get(colour_by) for point in ordered]
        if all(isinstance(value, (int, float)) and not isinstance(value, bool) for value in values) \
                and len({_same(value) for value in values}) > MOST_COLOURS:
            shades = tuple(float(value) for value in values)
        else:
            labels = tuple(str(value) for value in values)
            label_order = tuple(str(value) for value in _ordered({_same(value): value for value in values}.values()))
    scatter = ValueScatter(
        x_axis=x, y_axis=y, z_axis=z, x=tuple(point[0] for point in coordinates), y=tuple(point[1] for point in coordinates),
        z=None if z is None else tuple(point[2] for point in coordinates), colour_by=colour_by, labels=labels,
        label_order=label_order, shades=shades, recorded=len(coordinates),
        paths=tuple(", ".join(f"{name}={value}" for name, value in point["shown"].group_settings.items()) or x
                    for point in ordered))
    return ValuesAgainst(x=x, y=y, z=z, fields=tuple(used for _, used, _ in read), repeats=repeats, along=along,
                         scatter=scatter, notes=tuple(notes))


def _single(selection: Selection, name: str, field: str | None, repeats: str, analysis: str | None,
            along: str, checkpoints: Sequence[AnalysedCheckpoint] | None) -> tuple[dict[tuple, tuple[float, linking.Analysed, float]], str, list[str]]:
    """({each placement with a value: (its value of `name`, the analysis shown, its place along training)}, the
    field given, the notes): `name` a single value, or `quantity/entry` of a quantity with an axis (read as that
    quantity, with its declared role and weight); a single value whose own name has a slash is read as itself."""
    quantity, slash, entry = name.rpartition("/")
    analysed = None
    if slash:
        try:
            analysed, used, notes = _analysed(selection, quantity, field, repeats, analysis, along, checkpoints)
        except PresentationError:
            analysed = None                                   # not a quantity of its own: `name` is the value's name
        if analysed is not None and analysed.axis is None:
            analysed = None
        if analysed is not None:
            analysed = analysed.only(entry, quantity)
    if analysed is None:
        analysed, used, notes = _analysed(selection, name, field, repeats, analysis, along, checkpoints)
        if analysed.axis is not None:
            raise PresentationError(f"{name} has a value per {analysed.axis}: name one entry of it ({name}/<entry>)")
    values = {}
    for (each, _), placement, value in zip(analysed.entries(), analysed.reduced.coordinates["placement"],
                                          analysed.values(used)):
        if value is not None:
            values[each.placement] = (value, each.shown, analysed.at[int(placement)])
    return values, used, notes


def _same(value: Any) -> Any:
    """A setting's value as something two equal ones share: a number as a float (1 and 1.0 are one value,
    however a client wrote it), anything else as it is written."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    return repr(value)


class _Lines:
    """The lines of a presentation, numbered in the order they are first met,
    each with its name and settings (`named`, in that order)."""

    def __init__(self, quantity: str) -> None:
        self._quantity = quantity
        self._numbers: dict[Any, int] = {}
        self.named: list[tuple[str, dict]] = []

    def number(self, key, settings: Callable[[], dict]) -> int:
        """The number of the line `key` names; met first, it is named by `settings()`."""
        found = self._numbers.get(key)
        if found is None:
            made = settings()
            found = self._numbers[key] = len(self.named)
            self.named.append((", ".join(f"{name}={setting}" for name, setting in made.items()) or self._quantity, made))
        return found


def analysis_quantities(selection: Selection, *, analysis: str | None = None) -> AnalysisQuantities:
    """What the selected analyses (`analysis`: only those that ran that
    analysis session file) measured, each quantity once: a family as one
    quantity with its keys, a tensor with the labels of its entries, a
    weight marked as the weight it is; the training runs they analysed with
    their settings; the settings the analyses differ in, with their values."""
    from naavik.reporting.summary import SOURCE_PREFIX

    analysed = _of_analysis(selecting.settings_of(selection)[2], analysis)
    found: dict[str, dict] = {}
    unread: list[str] = []

    def add(name: str, kind: str, declared: QuantityDeclaration, axis, labels: tuple, axes: tuple = ()) -> None:
        role = declared.role or "sample"
        made = found.setdefault(name, {"kind": kind, "axis": axis, "labels": {}, "role": role,
                                       "weight": declared.weight, "analyses": 0, "axes": {}})
        made["analyses"] += 1
        made["labels"].update(dict.fromkeys(labels))
        for named in axes:
            made["axes"].setdefault(named.name, {}).update(dict.fromkeys(named.labels))

    with ExitStack() as held:
        for session in {each.session.session_id: each.session for each in analysed}.values():
            scalars = held.enter_context(recorded_scalars(session.session_dir, store=session.store, host=session.host))
            unread.extend(f"{session.session_id}: {problem}" for problem in scalars.problems)
            families = {name: declared for name, declared in scalars.declared.items() if declared.family is not None}
            members: dict[str, list[str]] = {}
            for tag in scalars.series:
                family, _, key = tag.rpartition("/")
                if family in families and "/" not in key:
                    members.setdefault(family, []).append(key)
                else:
                    add(tag, "scalar", scalars.declared.get(tag, QuantityDeclaration()), None, ())
            for family, keys in members.items():
                keys = tuple(sorted(keys))
                add(family, "family", families[family], families[family].family, keys,
                    (EntryAxis(families[family].family, keys),))
            for name, saved in scalars.saved.items():
                if saved.kind not in ("tensor", "summary"):
                    continue                         # a table: not reduced over samples
                declared = scalars.declared.get(name, QuantityDeclaration())
                shape = tuple(saved.shape)
                if saved.kind == "tensor" and declared.axes is not None and declared.sample_axis is not None \
                        and len(declared.axes) == len(shape):
                    shape = tuple(size for axis, size in zip(declared.axes, shape) if axis != declared.sample_axis)
                axis, labels, axes, _ = _labelled(declared, shape)
                add(name, saved.kind, declared, axis, () if axis is None else labels, axes)
    weighs: dict[str, list[str]] = {}
    for name, made in found.items():
        if made["weight"] is not None:
            weighs.setdefault(made["weight"], []).append(name)
    quantities = tuple(AnalysisQuantity(
        name=name, kind=made["kind"], axis=made["axis"], entries=tuple(str(label) for label in made["labels"]),
        role=made["role"], fields=ANALYSIS_FIELDS[made["role"]], weight=made["weight"],
        weighs=tuple(sorted(weighs.get(name, ()))), analyses=made["analyses"],
        axes=tuple(EntryAxis(axis, tuple(str(label) for label in labels)) for axis, labels in made["axes"].items()))
        for name, made in sorted(found.items()))

    runs: dict[tuple, dict] = {}
    settings: dict[tuple[str, str], dict] = {}

    def setting(name: str, of: str, value, seed: bool) -> None:
        made = settings.setdefault((of, name), {"values": {}, "seed": seed})
        made["values"].setdefault(repr(value), value)

    for each in analysed:
        seeds = {name[len(SOURCE_PREFIX):] if name.startswith(SOURCE_PREFIX) else name: value
                 for name, value in each.training_seed}
        run = runs.setdefault(each.trained, {"settings": {**each.training, **seeds}, "checkpoints": set(), "with": {}})
        if each.total_iterations is not None:
            run["length"] = max(run.get("length", 0), each.total_iterations)
        run["checkpoints"].add(each.checkpoint)
        made = run["with"].setdefault(repr(each.analysis[1]), {"settings": dict(each.analysis[1]), "checkpoints": set()})
        made["checkpoints"].add(each.checkpoint)
        for name, value in each.training.items():
            setting(name, "training", value, False)
        for name, value in seeds.items():
            setting(name, "training", value, True)
        own = dict(each.analysis_group[1])
        for name, value in each.analysis[1]:
            setting(name, "analysis", value, name not in own)
    return AnalysisQuantities(
        analysis=analysis, quantities=quantities,
        runs=tuple(AnalysedRun(launch, experiment, run["settings"], tuple(sorted(run["checkpoints"])),
                               tuple(AnalysedWith(made["settings"], tuple(sorted(made["checkpoints"])))
                                     for made in run["with"].values()), run.get("length"))
                   for (launch, experiment), run in runs.items()),
        settings=tuple(AnalysisSetting(name, of, tuple(_ordered(made["values"].values())), made["seed"])
                       for (of, name), made in settings.items()),
        notes=tuple(dict.fromkeys(unread)),
        launches=tuple(dict.fromkeys(each.launch for each in analysed if each.launch is not None)))


def _ordered(values) -> list:
    """Values in their order when they are all numbers or all texts; else as met."""
    values = list(values)
    for kind in ((int, float), str):
        if all(isinstance(value, kind) and not isinstance(value, bool) for value in values):
            return sorted(values)
    return values


# -- from the selection to every placement's quantity, reduced over its samples, as one field --------


def _analysed(selection: Selection, quantity: str, field: str | None, repeats: str, analysis: str | None, along: str,
              checkpoints: Sequence[AnalysedCheckpoint] | None) -> tuple[_Analysed, str, list[str]]:
    """(every placement's `quantity` reduced, at its place `along` training, the field given, the notes so far)."""
    if not isinstance(quantity, str) or not quantity:
        raise PresentationError("name the quantity of the analyses to give")
    if along not in ALONG:
        raise PresentationError(f"analyses are placed along training by one of {', '.join(ALONG)}; got {along!r}")
    analysed = _of_checkpoints(_of_analysis(selecting.settings_of(selection)[2], analysis), checkpoints)
    found = linking.placed(analysed, repeats)
    found, at, placing = _placed_along(found, along, _lengths(analysed))
    reduced, notes = _reduced(found, quantity, at)
    notes = placing + notes
    allowed = ANALYSIS_FIELDS[reduced.role]
    field = allowed[0] if field is None else field
    if field not in allowed:
        raise PresentationError(
            f"{quantity} of an analysis is one of {', '.join(allowed)}; got {field!r}"
            + (" (its iterations are samples in no order; a quantity whose iterations are the steps of one process "
               "declares role: progress where it is recorded)" if reduced.role == "sample" and field in ANALYSIS_FIELDS["progress"] else ""))
    return reduced, field, linking.repeat_notes(found, repeats) + notes


def _of_analysis(analysed: list[linking.Analysed], analysis: str | None) -> list[linking.Analysed]:
    """The analyses that ran the analysis session file `analysis` (None: every
    one). A task's record names its file when its launch ran more than one;
    one naming none is of a launch that ran one, chosen by the selection."""
    if not analysed:
        raise PresentationError("no selected session analysed a checkpoint: there is nothing to place at one")
    if analysis is None:
        return analysed
    kept = [each for each in analysed if each.analysis[0] in (None, analysis)]
    if not kept:
        ran = sorted({each.analysis[0] for each in analysed})
        raise PresentationError(f"no selected analysis ran {analysis!r}; they ran: {', '.join(ran)}")
    return kept


def _of_checkpoints(analysed: list[linking.Analysed],
                    checkpoints: Sequence[AnalysedCheckpoint] | None) -> list[linking.Analysed]:
    """The analyses `checkpoints` name (None: every one)."""
    if checkpoints is None:
        return analysed
    if not checkpoints:
        raise PresentationError("no analysed checkpoint was named: name at least one, or none at all for every one")
    kept = linking.of_checkpoints(analysed, checkpoints)
    if not kept:
        raise PresentationError(f"none of the {len(checkpoints)} analysed checkpoints named is among the analyses "
                                "selected (a checkpoint is named by its training run, its iteration and the "
                                "analysis's own settings)")
    return kept


class _Gathered:
    """A quantity's values from many sessions, each at its placement and
    entry, kept as the arrays they were read as; made one field once every
    session is read, so the operators are asked as often for thousands of
    sessions as for one."""

    def __init__(self) -> None:
        #: Many values of one placement and entry (a series): (placement, entry, the series, what weighs it).
        self._runs: list[tuple[int, int, Series, Series | None]] = []
        #: Values of one placement at many entries (a tensor's file): (placement, entries, columns).
        self._values: list[tuple[int, np.ndarray, dict]] = []
        #: Summaries recorded as such (a summary's file): (placement, entries, their parts).
        self._summaries: list[tuple[int, np.ndarray, dict]] = []

    def __bool__(self) -> bool:
        return bool(self._runs or self._values or self._summaries)

    def run(self, placement: int, entry: int, series: Series, weights: Series | None) -> None:
        self._runs.append((placement, entry, series, weights))

    def values(self, placement: int, entries: np.ndarray, columns: dict) -> None:
        self._values.append((placement, entries, columns))

    def summaries(self, placement: int, entries: np.ndarray, parts: dict) -> None:
        self._summaries.append((placement, entries, parts))

    def field(self) -> fields.Field:
        made = []
        if self._runs or self._values:
            lengths, of_runs = gathered([series for _, _, series, _ in self._runs],
                                        [weights for _, _, _, weights in self._runs])
            placement = [np.repeat(np.array([placement for placement, _, _, _ in self._runs], np.int64), lengths)]
            entry = [np.repeat(np.array([entry for _, entry, _, _ in self._runs], np.int64), lengths)]
            placement += [np.full(len(entries), placement_of, np.int64) for placement_of, entries, _ in self._values]
            entry += [entries for _, entries, _ in self._values]
            columns = [of_runs] + [columns for _, _, columns in self._values]
            made.append(fields.Field(
                {"placement": np.concatenate(placement), "entry": np.concatenate(entry)},
                fields.summaries_of_values(**{name: np.concatenate([each[name] for each in columns])
                                              for name in columns[0]})))
        if self._summaries:
            made.append(fields.Field(
                {"placement": np.concatenate([np.full(len(entries), placement, np.int64)
                                              for placement, entries, _ in self._summaries]),
                 "entry": np.concatenate([entries for _, entries, _ in self._summaries])},
                operators().of_parts({name: np.concatenate([parts[name] for _, _, parts in self._summaries])
                                      for name in self._summaries[0][2]})))
        whole = made[0] if len(made) == 1 else fields.Field(
            {axis: np.concatenate([each.coordinates[axis] for each in made]) for axis in ("placement", "entry")},
            fields.joined(each.summaries for each in made))
        return fields.push_forward(whole, whole.coordinates)


def _lengths(analysed: Sequence[linking.Analysed]) -> dict[tuple[str, str], int]:
    """Each training run's length: the largest its analysed checkpoints say (an extended run's earlier
    checkpoints say the length it had then); a run none says is not there."""
    lengths: dict[tuple[str, str], int] = {}
    for each in analysed:
        if each.total_iterations is not None:
            lengths[each.trained] = max(lengths.get(each.trained, 0), each.total_iterations)
    return lengths


def _placed_along(found: list[linking.Placed], along: str,
                  lengths: dict[tuple[str, str], int]) -> tuple[list[linking.Placed], list[float], list[str]]:
    """(the placements kept, each one's place along training, what is said of them). By iteration: every
    one, at its checkpoint's. By share: those whose run's length is known, at their share of it; past
    `MOST_SHARES` distinct shares, each in one of `SHARE_PARTS` equal parts of training (at its end), a
    run's latest checkpoint in a part standing for it there."""
    if along == "iteration":
        return found, [float(each.shown.checkpoint) for each in found], []
    notes: list[str] = []
    unknown = list(dict.fromkeys(each.shown.trained[1] for each in found if each.shown.trained not in lengths))
    if unknown:
        notes.append(f"how long the training was is not recorded for {_listed(unknown)} (analysed before it "
                     "was): left out of the share of training")
    known = [each for each in found if each.shown.trained in lengths]
    if not known:
        raise PresentationError("no analysed run says how long its training was, so none can be placed at a share "
                                "of it; place the analyses by iteration")
    exact = {(each.shown.checkpoint, lengths[each.shown.trained]) for each in known}
    if len({checkpoint / length for checkpoint, length in exact}) <= MOST_SHARES:
        return known, [each.shown.checkpoint / lengths[each.shown.trained] for each in known], notes
    # The part a checkpoint ends in, counted in whole numbers: 0 (its start), then 1..SHARE_PARTS.
    part = [-(-each.shown.checkpoint * SHARE_PARTS // lengths[each.shown.trained]) for each in known]
    latest: dict[tuple, int] = {}
    crowded: list[str] = []
    for index, each in enumerate(known):
        key = (each.shown.run, part[index])
        if key in latest:
            crowded.append(each.shown.trained[1])
            if known[latest[key]].shown.checkpoint >= each.shown.checkpoint:
                continue
        latest[key] = index
    kept = sorted(latest.values())
    notes.append(f"{len(exact)} places along training, put in {SHARE_PARTS} equal parts of it"
                 + (f"; where a run has more than one checkpoint in a part, its latest stands for it there: "
                    f"{_listed(list(dict.fromkeys(crowded)))}" if crowded else ""))
    return [known[index] for index in kept], [part[index] / SHARE_PARTS for index in kept], notes


def _listed(names: list[str], most: int = 5) -> str:
    """`names` said, the first `most` of them and how many more."""
    return ", ".join(names[:most]) + (f" and {len(names) - most} more" if len(names) > most else "")


def _x(along: str) -> str:
    """The x of a presentation placed `along` training."""
    return SOURCE_ITERATION if along == "iteration" else SHARE_OF_TRAINING


def _reduced(found: Sequence[linking.Placed], quantity: str, at: Sequence[float]) -> tuple[_Analysed, list[str]]:
    gatherer, labels, parts_of = _Gathered(), {}, {}
    without, written, unread = [], set(), []
    axes: dict[str | None, str] = {}
    roles: dict[str, str] = {}
    named: dict[str, dict] = {}

    def entry_of(label, parts) -> int:
        parts_of.setdefault(label, tuple(parts))
        return labels.setdefault(label, len(labels))

    with ExitStack() as held:                # every session read to its end, none changing meanwhile
        for placement, each in enumerate(found):
            wrote = False
            for analysed in each.sessions:
                session = analysed.session
                scalars = held.enter_context(recorded_scalars(session.session_dir, store=session.store, host=session.host))
                written.update(scalars.series, scalars.saved)
                unread.extend(f"{session.session_id}: {problem}" for problem in scalars.problems)
                got = _entries(session, quantity, scalars, lambda labels_of, parts: np.array(
                    [entry_of(label, of) for label, of in zip(labels_of, parts)], np.int64), placement, gatherer)
                if got is not None:
                    wrote = True
                    axes.setdefault(got[0], session.session_id)
                    roles.setdefault(got[1], session.session_id)
                    for axis in got[2]:
                        named.setdefault(axis.name, {}).update(dict.fromkeys(axis.labels))
            if not wrote:
                without.append(each.shown.session.session_id)
        if not gatherer:
            raise PresentationError(f"no analysis writes {quantity!r}; they write: {', '.join(sorted(written)) or '(none)'}")
        reduced = gatherer.field()
    for what, seen in (("axis", axes), ("role", roles)):
        if len(seen) > 1:
            said = "; ".join(f"{value!r} in {session_id}" for value, session_id in seen.items())
            raise PresentationError(f"the analyses do not agree on the {what} of {quantity}: {said}")
    notes = [f"{quantity} is not written by: {', '.join(without)}"] if without else []
    entry_axes = tuple(EntryAxis(name, tuple(str(label) for label in of)) for name, of in named.items())
    return (_Analysed(tuple(found), tuple(labels), reduced, next(iter(axes)), next(iter(roles)), tuple(at),
                      entry_axes, tuple(parts_of[label] for label in labels)),
            notes + list(dict.fromkeys(unread)))


def _entries(session: RecordedSession, quantity: str, scalars: RecordedScalars, entries_of, placement: int,
             gatherer: _Gathered):
    """Gathers what the session recorded of the quantity, at `placement`:
    (the axis of its entries, its role), or None when it recorded none of it.
    `entries_of(labels, parts)`: the entry of each label (`parts`: each one's label along each of the
    entries' axes, `axes`)."""
    declared = scalars.declared.get(quantity, QuantityDeclaration())
    role = declared.role or "sample"
    # A weight declared and not recorded: every value's weight is missing, and said.
    weights = None if declared.weight is None else scalars.series.get(declared.weight, Series())
    if declared.family is not None:
        prefix = quantity + "/"
        if any(name.startswith(prefix) for name in scalars.saved):
            raise PresentationError(f"{quantity} is a family of tensors: each is presented by its own name ({prefix}<key>)")
        members = sorted(tag for tag in scalars.series if tag.startswith(prefix) and "/" not in tag[len(prefix):])
        made = [(tag[len(prefix):], scalars.series[tag]) for tag in members if len(scalars.series[tag])]
        if not made:
            return None
        keys = [label for label, _ in made]
        for entry, (_, series) in zip(entries_of(keys, [(key,) for key in keys]), made):
            gatherer.run(placement, int(entry), series, weights)
        return declared.family, role, (EntryAxis(declared.family, tuple(keys)),)
    if quantity in scalars.series:
        series = scalars.series[quantity]
        if not len(series):
            return None
        gatherer.run(placement, int(entries_of([None], [()])[0]), series, weights)
        return None, role, ()
    if quantity in scalars.saved:
        return _tensor_entries(session, quantity, scalars.saved[quantity], declared, weights, role, entries_of,
                               placement, gatherer)
    return None


def _tensor_entries(session: RecordedSession, quantity: str, saved: SavedData, declared: QuantityDeclaration,
                    weights: Series | None, role: str, entries_of, placement: int, gatherer: _Gathered):
    """A recorded tensor's entries over the session's samples: its declared
    sample axis and its iterations together are the samples, every other
    index an entry."""
    if saved.kind == "summary":
        return _summary_entries(session, quantity, saved, declared, role, entries_of, placement, gatherer)
    if saved.kind != "tensor":
        raise PresentationError(f"{quantity} is a {saved.kind}: a scalar, a family of scalars or a tensor is placed at "
                                "a checkpoint")
    axes, sample = declared.axes, declared.sample_axis
    shape, read = None, []
    for iteration in sorted(saved.files):
        values = np.asarray(read_data_file(session, saved, saved.files[iteration]), np.float64)
        where = f"{session.session_id}: {quantity} at iteration {iteration}"
        if axes is not None and values.ndim != len(axes):
            raise PresentationError(f"{where} has {values.ndim} axes; its declaration names {len(axes)} ({', '.join(axes)})")
        values = np.moveaxis(values, axes.index(sample), 0) if sample is not None else values.reshape((1, *values.shape))
        if shape is not None and values.shape[1:] != shape:
            raise PresentationError(f"{where} has the shape {values.shape[1:]} and {shape} before: only a declared "
                                    "sample axis may differ in length")
        shape = values.shape[1:]
        if values.size > MOST_VALUES_OF_A_FILE:
            raise PresentationError(f"{where} holds {values.size} values, more than are reduced when presenting "
                                    f"({MOST_VALUES_OF_A_FILE}): record its summary where it is computed")
        read.append((iteration, values))
    if shape is None:
        return None
    axis, labels, axes, parts = _labelled(declared, shape)
    entries = entries_of(labels, parts)
    for iteration, values in read:
        samples, size = values.shape[0], values.size
        weight = np.ones(size) if weights is None else np.full(size, _weight_at(weights, iteration))
        gatherer.values(placement, np.tile(entries, samples), {
            "iteration": np.full(size, iteration, np.int64), "attempt": np.ones(size, np.int64),
            "position": np.zeros(size, np.int64), "value": values.reshape(-1), "wall_time": np.full(size, math.nan),
            "weight": weight})
    return axis, role, axes


def _summary_entries(session: RecordedSession, quantity: str, saved: SavedData, declared: QuantityDeclaration,
                     role: str, entries_of, placement: int, gatherer: _Gathered):
    """A quantity recorded as its summary (reduced over its samples where it
    was computed): each iteration's file holds a summary per entry, and the
    session's summary is their merge, entry by entry."""
    shape, read = None, []
    for iteration in sorted(saved.files):
        parts = read_data_file(session, saved, saved.files[iteration])
        of_file = next(iter(parts.values())).shape
        if shape is not None and of_file != shape:
            raise PresentationError(f"{session.session_id}: {quantity} at iteration {iteration} has the shape {of_file} "
                                    f"and {shape} before: its entries are the same at every iteration")
        shape = of_file
        read.append({name: np.asarray(part).reshape(-1) for name, part in parts.items()})
    if shape is None:
        return None
    axis, labels, axes, of_entries = _labelled(declared, shape)
    entries = entries_of(labels, of_entries)
    for parts in read:
        gatherer.summaries(placement, entries, parts)
    return axis, role, axes


def _labelled(declared: QuantityDeclaration, shape: tuple) -> tuple[str | None, tuple, tuple[EntryAxis, ...], tuple]:
    """(the axis of a value's entries, their labels, the entries' axes each apart, each entry's label along each
    of them): a value of the shape `shape` beside its samples, its axes named and labelled as declared
    (`axis 0`, ... and each index's number without). Several axes are flattened into one (`head × layer`,
    `cls, 0`) for `axis` and the labels, and kept apart in the axes."""
    axes, sample = declared.axes, declared.sample_axis
    own = [axis for axis in axes if axis != sample] if axes is not None else [f"axis {number}" for number in range(len(shape))]
    if not shape:
        return None, (None,), (), ((),)
    labelled = [tuple(declared.labels.get(axis, tuple(map(str, range(size))))) for axis, size in zip(own, shape)]
    named = tuple(EntryAxis(axis, labels) for axis, labels in zip(own, labelled))
    if len(shape) == 1:
        return own[0], labelled[0], named, tuple((label,) for label in labelled[0])
    parts = tuple(tuple(labelled[axis][index[axis]] for axis in range(len(shape))) for index in np.ndindex(*shape))
    return " × ".join(own), tuple(", ".join(each) for each in parts), named, parts


def _weight_at(weights: Series, iteration: int) -> float:
    """What `weights` holds at `iteration`; NaN (a missing weight) when it holds nothing there."""
    at = int(np.searchsorted(weights.iterations, iteration))
    return float(weights.values[at]) if at < len(weights) and int(weights.iterations[at]) == iteration else math.nan


def _lines(named: list[tuple[str, dict]], line: list[int], at: list[float], values: list[float]) -> tuple[AcrossLine, ...]:
    """Single values, each of line `line[n]` at x `at[n]`, pushed forward onto (line, x)."""
    merged = fields.field_of_values({"line": np.array(line, np.int64), "x": np.array(at, np.float64)},
                                    np.ones(len(values), np.int64), values)
    return tuple(AcrossLine(name, settings, points)
                 for (name, settings), points in zip(named, decoding.points_of_lines(merged, len(named))))


__all__ = ["AGAINST", "ALONG", "ANALYSIS_FIELDS", "MOST_COLOURS", "PLACE_ALONG_TRAINING", "SHARE_OF_TRAINING", "SOURCE_ITERATION",
           "across_checkpoints", "analysis_against", "analysis_quantities",
           "analysis_values",
           "change_between_checkpoints", "value_over_settings", "value_over_training"]
