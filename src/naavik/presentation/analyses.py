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
  moved from the checkpoint before, or stands from the last.

What an analysis's iterations are to a quantity is its *role*
(`naavik.quantities`): `sample` unless the quantity declares `progress`.
Over samples only what does not depend on their order is a value: a mean, a
lowest, a highest. A last value is one of a quantity whose iterations are
the steps of one process.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from contextlib import ExitStack
from dataclasses import dataclass
from typing import Any

import numpy as np

from naavik.presentation import decoding, linking, selecting
from naavik.presentation import field as fields
from naavik.presentation.computing import operators
from naavik.presentation.expressions import SOURCE_ITERATION
from naavik.presentation.presentations import (Across, AcrossLine, AnalysisCell, AnalysisValues, OverTrainingLine,
                                               PresentationError, RecordedSession, Selection, ValueOverTraining)
from naavik.presentation.reading import RecordedScalars, SavedData, read_data_file, recorded_scalars
from naavik.presentation.series import Series
from naavik.quantities import QuantityDeclaration

#: The values an analysis has of a quantity, by the quantity's role; the first is the one given unasked.
ANALYSIS_FIELDS = {"sample": ("mean", "min", "max"), "progress": ("last", "mean", "min", "max")}
#: What a change between checkpoints is measured against.
AGAINST = ("previous", "final")
#: The most values of one file reduced here; a larger tensor is summarised where it is recorded.
MOST_VALUES_OF_A_FILE = 2_000_000


@dataclass(frozen=True)
class _Reduced:
    """One placement's quantity, reduced over its samples: a summary per entry."""

    placed: linking.Placed
    #: Each entry's label: a family's key, a tensor's label; None for a scalar's one entry.
    entries: tuple
    #: One summary per entry (the summary operators' own).
    summaries: Any


# -- the presentations ---------------------------------------------------------------------------


def analysis_values(selection: Selection, quantity: str, *, field: str | None = None,
                    repeats: str = "newest") -> AnalysisValues:
    """`quantity` of the selected analyses: a cell per analysis, checkpoint
    and entry, each with the value asked for (`field`: `mean`, `min` or
    `max`, and `last` for a quantity whose iterations are progress; None:
    the first its role has) and what it says over its samples: how many it
    counts and left out, their mean, spread and extremes. An analysis run
    again on a checkpoint is shown by its newest repeat (`repeats="pooled"`:
    every repeat's samples as one analysis's)."""
    reduced, axis, role, field, notes = _analysed(selection, quantity, field, repeats)
    cells, unweighed = [], 0
    for each in reduced:
        shown = each.placed.shown
        settings = dict(shown.analysis[1])
        name = ", ".join(f"{key}={value}" for key, value in settings.items()) or shown.analysis[0] or quantity
        said, values = fields.parts(each.summaries), _values(each, field)
        mean, deviation = fields.mean(each.summaries), fields.sample_deviation(each.summaries)
        for index, entry in enumerate(each.entries):
            count = int(said["count"][index])
            unweighed += int(said["missing_weight"][index])
            cells.append(AnalysisCell(
                analysis=name, settings=settings, launch=shown.trained[0], experiment=shown.trained[1],
                checkpoint=shown.checkpoint, entry=entry, session_id=shown.session.session_id,
                repeats=each.placed.repeats, value=values[index], samples=count,
                nonfinite=int(said["nonfinite"][index]), missing_weight=int(said["missing_weight"][index]),
                mean=decoding.finite(mean[index]), deviation=decoding.finite(deviation[index]) if count > 1 else None,
                low=decoding.finite(said["low"][index]), high=decoding.finite(said["high"][index])))
    if unweighed:
        notes.append(f"{unweighed} values of {quantity} have no weight where one is declared: left out of the means")
    return AnalysisValues(quantity=quantity, field=field, role=role, repeats=repeats, axis=axis, cells=tuple(cells),
                          notes=tuple(notes))


def across_checkpoints(selection: Selection, quantity: str, *, field: str | None = None,
                       repeats: str = "newest") -> Across:
    """`quantity` of the selected analyses against the training iteration of
    the checkpoint each analysed: an analysis's value (`field`, as
    `analysis_values`) is one value of its line at its checkpoint. A line is
    the analyses that differ only in a seed -- the analysis's own, or the
    training's -- each counting once: its spread is across those analyses,
    not over any one's samples. A quantity with an axis has a line per entry."""
    reduced, axis, _, field, notes = _analysed(selection, quantity, field, repeats)
    lines: dict[tuple, tuple[str, dict]] = {}
    line, at, values, undefined = [], [], [], []
    for each in reduced:
        shown = each.placed.shown
        for entry, value in zip(each.entries, _values(each, field)):
            if value is None:
                undefined.append(shown.session.session_id)
                continue
            key = (shown.group, entry)
            if key not in lines:
                settings = {**shown.group_settings, **({} if entry is None else {axis: entry})}
                lines[key] = (", ".join(f"{name}={setting}" for name, setting in settings.items()) or quantity, settings)
            line.append(list(lines).index(key)); at.append(float(shown.checkpoint)); values.append(value)
    if undefined:
        notes.append(f"no {field} of {quantity}, left out: {', '.join(dict.fromkeys(undefined))}")
    return Across(quantity=quantity, field=field, x=SOURCE_ITERATION, lines=_lines(list(lines.values()), line, at, values),
                  notes=tuple(notes))


def value_over_training(selection: Selection, quantity: str, *, field: str | None = None,
                        repeats: str = "newest") -> ValueOverTraining:
    """A quantity with an axis (a family, a tensor with an axis beside its
    samples) of the selected analyses, as a grid per line: its entries down,
    the checkpoints across, each cell the mean over the line's analyses
    (those that differ only in a seed, each counting once) of each one's
    value of that entry (`field`, as `analysis_values`)."""
    reduced, axis, role, field, notes = _analysed(selection, quantity, field, repeats)
    if axis is None:
        raise PresentationError(f"{quantity} is one value per analysis: it has no axis to lay against the checkpoints "
                                "(it is drawn across checkpoints)")
    entries = list(dict.fromkeys(entry for each in reduced for entry in each.entries))
    groups: dict[tuple, list[_Reduced]] = {}
    for each in reduced:
        groups.setdefault(each.placed.shown.group, []).append(each)
    made, shown_values = [], []
    for members in groups.values():
        settings = members[0].placed.shown.group_settings
        checkpoints = sorted({each.placed.shown.checkpoint for each in members})
        row, column, values = [], [], []
        for each in members:
            for entry, value in zip(each.entries, _values(each, field)):
                if value is not None:
                    row.append(entries.index(entry)); column.append(checkpoints.index(each.placed.shown.checkpoint))
                    values.append(value)
        # Each analysis's value is one value of its line's cell: lifted already, pushed forward onto the cell.
        cell = fields.field_of_values({"entry": np.array(row, np.int64), "checkpoint": np.array(column, np.int64)},
                                      np.ones(len(values), np.int64), values)
        mean = decoding.numbers(fields.mean(cell.summaries))
        at = {(int(entry), int(checkpoint)): mean[index]
              for index, (entry, checkpoint) in enumerate(zip(cell.coordinates["entry"], cell.coordinates["checkpoint"]))}
        grid = tuple(tuple(at.get((entry, checkpoint)) for checkpoint in range(len(checkpoints)))
                     for entry in range(len(entries)))
        shown_values.extend(value for value in mean if value is not None)
        made.append(OverTrainingLine(
            name=", ".join(f"{name}={setting}" for name, setting in settings.items()) or quantity, settings=settings,
            checkpoints=tuple(checkpoints), values=grid,
            analyses=tuple(sum(each.placed.shown.checkpoint == checkpoint for each in members) for checkpoint in checkpoints)))
    span = operators().finite_range(shown_values) if shown_values else None
    return ValueOverTraining(quantity=quantity, field=field, role=role, repeats=repeats, axis=axis,
                             entries=tuple(str(entry) for entry in entries), lines=tuple(made),
                             low=None if span is None else span[0], high=None if span is None else span[1],
                             notes=tuple(notes))


def change_between_checkpoints(selection: Selection, quantity: str, *, against: str = "previous",
                               field: str | None = None, repeats: str = "newest") -> Across:
    """How far `quantity` moved as the model trained: for each analysis of
    one training session, the distance between its values (`field`, every
    entry of the quantity together) at a checkpoint and at the checkpoint
    before it (`against="previous"`), or at its last one (`"final"`). Those
    distances are placed as `across_checkpoints` places values: a line per
    seed group, each analysed training session counting once."""
    if against not in AGAINST:
        raise PresentationError(f"a change is measured against one of {', '.join(AGAINST)}; got {against!r}")
    reduced, _, _, field, notes = _analysed(selection, quantity, field, repeats)
    entries = list(dict.fromkeys(entry for each in reduced for entry in each.entries))
    runs: dict[tuple, list[tuple[int, _Reduced, list[float]]]] = {}
    for each in reduced:
        held = dict(zip(each.entries, _values(each, field)))
        vector = [math.nan if held.get(entry) is None else held[entry] for entry in entries]   # nothing there: not compared
        runs.setdefault(each.placed.shown.run, []).append((each.placed.shown.checkpoint, each, vector))
    lines: dict[tuple, tuple[str, dict]] = {}
    line, at, values, apart = [], [], [], []
    for of_run in runs.values():
        of_run.sort(key=lambda item: item[0])
        for index, (checkpoint, each, vector) in enumerate(of_run):
            if against == "previous" and index == 0:
                continue                                   # nothing before the first
            other = of_run[index - 1][2] if against == "previous" else of_run[-1][2]
            distance = operators().distance(vector, other)
            shown = each.placed.shown
            if not math.isfinite(distance):
                apart.append(f"{shown.trained[1]} at {checkpoint}")
                continue
            if shown.group not in lines:
                settings = shown.group_settings
                lines[shown.group] = (", ".join(f"{name}={setting}" for name, setting in settings.items()) or quantity, settings)
            line.append(list(lines).index(shown.group)); at.append(float(checkpoint)); values.append(distance)
    if apart:
        notes.append(f"no value of {quantity} in common to compare, left out: {', '.join(apart)}")
    said = "change since the checkpoint before" if against == "previous" else "change from the last checkpoint"
    return Across(quantity=quantity, field=f"{said} ({field})", x=SOURCE_ITERATION,
                  lines=_lines(list(lines.values()), line, at, values), notes=tuple(notes))


# -- from the selection to each placement's quantity, reduced over its samples -----------------------


def _analysed(selection: Selection, quantity: str, field: str | None, repeats: str):
    """(each placement's `quantity` reduced, the quantity's axis, its role,
    the field given, the notes so far)."""
    if not isinstance(quantity, str) or not quantity:
        raise PresentationError("name the quantity of the analyses to give")
    _, _, analysed = selecting.settings_of(selection)
    if not analysed:
        raise PresentationError("no selected session analysed a checkpoint: there is nothing to place at one")
    found = linking.placed(analysed, repeats)
    reduced, axis, role, notes = _reduced(found, quantity)
    allowed = ANALYSIS_FIELDS[role]
    field = allowed[0] if field is None else field
    if field not in allowed:
        raise PresentationError(
            f"{quantity} of an analysis is one of {', '.join(allowed)}; got {field!r}"
            + (" (its iterations are samples in no order; a quantity whose iterations are the steps of one process "
               "declares role: progress where it is recorded)" if role == "sample" and field in ANALYSIS_FIELDS["progress"] else ""))
    return reduced, axis, role, field, linking.repeat_notes(found, repeats) + notes


def _reduced(found: Sequence[linking.Placed], quantity: str) -> tuple[list[_Reduced], str | None, str, list[str]]:
    reduced, without, written, unread = [], [], set(), []
    axes: dict[str | None, str] = {}
    roles: dict[str, str] = {}
    with ExitStack() as held:                # every session read to its end, none changing meanwhile
        for each in found:
            parts = []
            for analysed in each.sessions:
                session = analysed.session
                scalars = held.enter_context(recorded_scalars(session.session_dir, store=session.store, host=session.host))
                written.update(scalars.series, scalars.saved)
                unread.extend(f"{session.session_id}: {problem}" for problem in scalars.problems)
                got = _entries(session, quantity, scalars)
                if got is not None:
                    parts.append(got)
                    axes.setdefault(got[0], session.session_id)
                    roles.setdefault(got[3], session.session_id)
            if not parts:
                without.append(each.shown.session.session_id)
                continue
            labels = list(dict.fromkeys(label for _, of_part, _, _ in parts for label in of_part))
            summaries = parts[0][2]
            if len(parts) > 1:               # pooled: every repeat's samples, entry by entry
                group = np.array([labels.index(label) for _, of_part, _, _ in parts for label in of_part], np.int64)
                summaries = operators().merged(operators().joined([part[2] for part in parts]), group, len(labels))
            reduced.append(_Reduced(each, tuple(labels), summaries))
    if not reduced:
        raise PresentationError(f"no analysis writes {quantity!r}; they write: {', '.join(sorted(written)) or '(none)'}")
    for what, seen in (("axis", axes), ("role", roles)):
        if len(seen) > 1:
            said = "; ".join(f"{value!r} in {session_id}" for value, session_id in seen.items())
            raise PresentationError(f"the analyses do not agree on the {what} of {quantity}: {said}")
    notes = [f"{quantity} is not written by: {', '.join(without)}"] if without else []
    return reduced, next(iter(axes)), next(iter(roles)), notes + list(dict.fromkeys(unread))


def _entries(session: RecordedSession, quantity: str, scalars: RecordedScalars):
    """(the axis of the quantity's entries, their labels, a summary per entry
    over the session's samples, the quantity's role); None when the session
    did not record it."""
    declared = scalars.declared.get(quantity, QuantityDeclaration())
    role = declared.role or "sample"
    # A weight declared and not recorded: every value's weight is missing, and said.
    weights = None if declared.weight is None else scalars.series.get(declared.weight, Series())
    if declared.family is not None:
        prefix = quantity + "/"
        if any(name.startswith(prefix) for name in scalars.saved):
            raise PresentationError(f"{quantity} is a family of tensors: each is presented by its own name ({prefix}<key>)")
        members = sorted(tag for tag in scalars.series if tag.startswith(prefix) and "/" not in tag[len(prefix):])
        made = [(tag[len(prefix):], scalars.series[tag].summary(weights=weights)) for tag in members]
        made = [(label, summary) for label, summary in made if operators().size(summary)]
        if not made:
            return None
        return declared.family, tuple(label for label, _ in made), operators().joined([summary for _, summary in made]), role
    if quantity in scalars.series:
        summary = scalars.series[quantity].summary(weights=weights)
        return None if operators().size(summary) == 0 else (None, (None,), summary, role)
    if quantity in scalars.saved:
        return _tensor_entries(session, quantity, scalars.saved[quantity], declared, weights, role)
    return None


def _tensor_entries(session: RecordedSession, quantity: str, saved: SavedData, declared: QuantityDeclaration,
                    weights: Series | None, role: str):
    """A recorded tensor's entries over the session's samples: its declared
    sample axis and its iterations together are the samples, every other
    index an entry."""
    if saved.kind == "summary":
        return _summary_entries(session, quantity, saved, declared, role)
    if saved.kind != "tensor":
        raise PresentationError(f"{quantity} is a {saved.kind}: a scalar, a family of scalars or a tensor is placed at "
                                "a checkpoint")
    axes, sample = declared.axes, declared.sample_axis
    shape, entries, made = None, 0, []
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
        samples = values.shape[0]
        entries = values.reshape(samples, -1).shape[1] if samples else entries     # how many indices beside the samples
        weight = None if weights is None else np.full(values.size, _weight_at(weights, iteration))
        single = operators().of_values(np.full(values.size, iteration, np.int64), values.reshape(-1), weight=weight)
        made.append(operators().merged(single, np.tile(np.arange(entries), samples), entries))
    if not made:
        return None
    summaries = operators().merged(operators().joined(made), np.tile(np.arange(entries), len(made)), entries)
    return _labelled(declared, shape, summaries, role)


def _summary_entries(session: RecordedSession, quantity: str, saved: SavedData, declared: QuantityDeclaration, role: str):
    """A quantity recorded as its summary (reduced over its samples where it
    was computed): each iteration's file holds a summary per entry, and the
    session's summary is their merge, entry by entry."""
    shape, entries, made = None, 0, []
    for iteration in sorted(saved.files):
        parts = read_data_file(session, saved, saved.files[iteration])
        of_file = next(iter(parts.values())).shape
        if shape is not None and of_file != shape:
            raise PresentationError(f"{session.session_id}: {quantity} at iteration {iteration} has the shape {of_file} "
                                    f"and {shape} before: its entries are the same at every iteration")
        shape = of_file
        single = operators().of_parts({name: part.reshape(-1) for name, part in parts.items()})
        entries = operators().size(single)
        made.append(single)
    if not made:
        return None
    summaries = operators().merged(operators().joined(made), np.tile(np.arange(entries), len(made)), entries)
    return _labelled(declared, shape, summaries, role)


def _labelled(declared: QuantityDeclaration, shape: tuple, summaries: Any, role: str):
    """(the axis of a value's entries, their labels, the summaries, the role): a
    value of the shape `shape` beside its samples, its axes named and
    labelled as declared (`axis 0`, ... and each index's number without)."""
    axes, sample = declared.axes, declared.sample_axis
    own = [axis for axis in axes if axis != sample] if axes is not None else [f"axis {number}" for number in range(len(shape))]
    if not shape:
        return None, (None,), summaries, role
    if len(shape) == 1:
        return own[0], tuple(declared.labels.get(own[0], map(str, range(shape[0])))), summaries, role
    labelled = [declared.labels.get(axis, tuple(map(str, range(size)))) for axis, size in zip(own, shape)]
    return (" × ".join(own), tuple(", ".join(labelled[axis][index[axis]] for axis in range(len(shape)))
                                   for index in np.ndindex(*shape)), summaries, role)


def _weight_at(weights: Series, iteration: int) -> float:
    """What `weights` holds at `iteration`; NaN (a missing weight) when it holds nothing there."""
    at = int(np.searchsorted(weights.iterations, iteration))
    return float(weights.values[at]) if at < len(weights) and int(weights.iterations[at]) == iteration else math.nan


def _values(each: _Reduced, field: str) -> list[float | None]:
    """The `field` of each entry of a placement's quantity; None where it is not defined."""
    said = fields.parts(each.summaries)
    read = {"mean": lambda: fields.mean(each.summaries), "min": lambda: said["low"], "max": lambda: said["high"],
            "last": lambda: said["last_value"]}[field]()
    return list(decoding.numbers(read))


def _lines(named: list[tuple[str, dict]], line: list[int], at: list[float], values: list[float]) -> tuple[AcrossLine, ...]:
    """Single values, each of line `line[n]` at x `at[n]`, pushed forward onto (line, x)."""
    merged = fields.field_of_values({"line": np.array(line, np.int64), "x": np.array(at, np.float64)},
                                    np.ones(len(values), np.int64), values)
    return tuple(AcrossLine(name, settings, decoding.across_points(merged, np.flatnonzero(merged.coordinates["line"] == index)))
                 for index, (name, settings) in enumerate(named))


__all__ = ["AGAINST", "ANALYSIS_FIELDS", "SOURCE_ITERATION", "across_checkpoints", "analysis_values",
           "change_between_checkpoints", "value_over_training"]
