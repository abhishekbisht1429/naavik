"""One analysis's quantity combined over its batches, as a chart of it draws.

An analysis records a quantity once per batch. Its combine strategy
(`naavik.quantities.COMBINES`: said where it is recorded, or chosen where
results are shown) makes them one value. `combined_value` gives that value
as `values.recorded_value` gives one recorded at an iteration, drawn by the
same views:

- `mean`, `sum`, `min`, `max`, `last`: one value of the quantity's own shape
  (a tensor's sample axis left out: its samples and its batches together are
  what is combined), read from the same summaries `analysis_values` reads.
- `concat`: every value kept. A number per batch: the numbers in order. A
  family: a row per batch, a column per key. A tensor: its batches joined
  along its sample axis. A table: its batches' rows, appended.

Nothing chooses a strategy when none is said (`CombineNotChosen`), and a
`concat` of more values than are read when presenting is refused, saying
what to do: it is never sampled.
"""

from __future__ import annotations

import dataclasses
import math
from collections.abc import Sequence

import numpy as np

from naavik.presentation import field as fields
from naavik.presentation.analyses import (COMBINES_OF, MOST_VALUES_OF_A_FILE, Combines, _chosen, _entries, _Gathered,
                                          _of_analysis, _sampled_along, analyses_of)
from naavik.presentation.presentations import (Budget, CombineNotChosen, PresentationError, RecordedAnalysis, RecordedSession,
                                               RecordedValue, Selection)
from naavik.presentation.reading import read_data_file, recorded_scalars
from naavik.presentation.values import DEFAULT_BINS, _bins, _table, _tensor, suggested_view, views_of
from naavik.quantities import REDUCING_COMBINES, CombineChoice, QuantityDeclaration


def combined_value(selection: Selection | RecordedAnalysis, quantity: str, *, analysis: str | None = None, combines: Combines | None = None,
                   view: str | None = None, at=(), bins: int = DEFAULT_BINS, over: tuple[float, float] | None = None,
                   across: str | None = None, columns: Sequence[str] | None = None,
                   budget: Budget = Budget()) -> RecordedValue:
    """`quantity` of the one analysis selected (`analysis`: of those that ran
    that analysis session file), combined over its batches by its strategy
    (as `combines` chooses for its session file, else as it was recorded),
    as `view` draws it (None: the suggested one). `at`, `bins`, `over`,
    `across` and `columns` are `recorded_value`'s."""
    analysed = _of_analysis(analyses_of(selection), analysis)
    sessions = {each.session.session_id: each for each in analysed}
    if len(sessions) != 1:
        raise PresentationError(f"a quantity is combined over the batches of one analysis; {len(sessions)} are selected: "
                                + ", ".join(sorted(sessions)[:5]) + (", ..." if len(sessions) > 5 else ""))
    (one,) = sessions.values()
    return session_combined(one.session, quantity, (combines or {}).get((one.analysis[0], quantity)), view=view, at=at,
                            bins=bins, over=over, across=across, columns=columns, budget=budget)


def session_combined(session: RecordedSession, quantity: str, choice: CombineChoice | None = None, *,
                     view: str | None = None, at=(), bins: int = DEFAULT_BINS, over: tuple[float, float] | None = None,
                     across: str | None = None, columns: Sequence[str] | None = None,
                     budget: Budget = Budget()) -> RecordedValue:
    """`quantity` of `session` combined over its batches: by `choice`, else
    as the session declares."""
    with recorded_scalars(session.session_dir, store=session.store, host=session.host) as scalars:
        saved = scalars.saved.get(quantity)
        declared = scalars.declared.get(quantity, QuantityDeclaration())
        members = sorted(tag for tag in scalars.series if declared.family is not None and tag.startswith(f"{quantity}/"))
        if saved is None and quantity not in scalars.series and not members:
            written = sorted({*scalars.saved, *(tag for tag in scalars.series)})
            raise PresentationError(f"{session.session_id} recorded nothing named {quantity} "
                                    f"(it recorded: {', '.join(written) or 'none'})")
        kind = saved.kind if saved is not None else ("family" if members else "scalar")
        if kind == "picture":
            raise PresentationError(f"{quantity} is a picture: it is shown as it was recorded, batch by batch")
        chosen = _chosen(declared, choice)
        if chosen.strategy is None:
            raise CombineNotChosen(quantity, ("concat",) if kind == "table" else COMBINES_OF[kind])
        if kind == "table" and chosen.strategy != "concat":
            raise PresentationError(f"{quantity} is a table: its batches' rows are appended (concat); they have no "
                                    f"{chosen.strategy}")
        if kind == "summary" and chosen.strategy == "concat":
            raise PresentationError(f"{quantity} is recorded as a summary, already reduced over its samples: its values "
                                    f"are not kept to concat; it is combined by one of {', '.join(REDUCING_COMBINES)}")
        if chosen.strategy == "concat":
            value, told, batches, iterations = _concatenated(session, quantity, kind, scalars, saved, chosen, members)
        else:
            value, told, batches, iterations = _reduced_value(session, quantity, scalars, saved, choice, members)
    table = kind == "table"
    shape = (len(value[1]), len(value[0])) if table else tuple(value.shape)
    possible = views_of("table" if table else "tensor", shape)
    view = suggested_view("table" if table else "tensor", shape, None if saved is None else saved.view) if view is None else view
    if view not in possible:
        raise PresentationError(f"{quantity} combined by {chosen.strategy} cannot be drawn as {view!r} "
                                f"(it can as: {', '.join(possible)})")
    shown = RecordedValue(
        quantity=quantity, kind="table" if table else "tensor", iteration=iterations[-1], iterations=tuple(iterations),
        shape=shape, dtype=None if table else value.dtype.name, columns=tuple(value[0]) if table else None, view=view,
        views=possible, at=(), combine=chosen.strategy, batches=batches)
    if table:
        return _table(shown, value, _bins(bins), across, columns, budget)
    return _tensor(shown, value, at, _bins(bins), over, budget, told)


def _reduced_value(session, quantity: str, scalars, saved, choice: CombineChoice | None, members):
    """(the quantity's value by its reducing strategy, of its own shape; what is told of its axes; the batches
    combined; the iterations it was recorded at)."""
    gatherer = _Gathered()
    got = _entries(session, quantity, scalars, lambda labels, parts: np.arange(len(labels), dtype=np.int64), 0, gatherer,
                   choice)
    if got is None or not gatherer:
        raise PresentationError(f"{session.session_id} recorded no value of {quantity} to combine")
    _, _, axes, strategy = got
    reduced = gatherer.field()
    summaries = reduced.summaries
    read = {"mean": lambda: fields.mean(summaries), "sum": lambda: fields.total(summaries),
            "min": lambda: fields.parts(summaries)["low"], "max": lambda: fields.parts(summaries)["high"],
            "last": lambda: fields.parts(summaries)["last_value"]}[strategy]()
    shape = tuple(len(axis.labels) for axis in axes)
    value = np.full(shape, math.nan).reshape(-1)
    value[np.asarray(reduced.coordinates["entry"], np.int64)] = np.asarray(read, np.float64)
    told = QuantityDeclaration(axes=tuple(axis.name for axis in axes) or None,
                               labels={axis.name: tuple(axis.labels) for axis in axes})
    iterations = _iterations(scalars, saved, quantity, members)
    return value.reshape(shape), told, len(iterations), iterations


def _iterations(scalars, saved, quantity: str, members) -> list[int]:
    if saved is not None:
        return sorted(saved.files)
    series = [scalars.series[tag] for tag in (members or [quantity])]
    return sorted({int(iteration) for each in series for iteration in each.iterations})


def _concatenated(session, quantity: str, kind: str, scalars, saved, chosen, members):
    """(every value of the quantity; what is told of its axes; the batches joined; their iterations)."""
    iterations = _iterations(scalars, saved, quantity, members)
    if not iterations:
        raise PresentationError(f"{session.session_id} recorded no value of {quantity} to combine")

    def within(count: int) -> None:
        if count > MOST_VALUES_OF_A_FILE:
            raise PresentationError(
                f"{quantity} over {len(iterations)} batches holds more than {MOST_VALUES_OF_A_FILE} values, more than "
                "are read when presenting: combine it by a reducing strategy (mean, sum, min, max, last), or record "
                "its summary where it is computed (data_recorder's summaries)")

    if kind == "scalar":
        series = scalars.series[quantity]
        within(len(series))
        return np.asarray(series.values, np.float64), QuantityDeclaration(axes=("batch",)), len(iterations), iterations
    if kind == "family":
        keys = [tag[len(quantity) + 1:] for tag in members]
        within(len(iterations) * len(keys))
        row_of = {iteration: row for row, iteration in enumerate(iterations)}
        value = np.full((len(iterations), len(keys)), math.nan)
        for column, tag in enumerate(members):
            series = scalars.series[tag]
            value[[row_of[int(iteration)] for iteration in series.iterations], column] = np.asarray(series.values, np.float64)
        family = chosen.declared.family
        return value, QuantityDeclaration(axes=("batch", family), labels={family: tuple(keys)}), len(iterations), iterations
    if kind == "table":
        header, rows = None, []
        for iteration in iterations:
            of_file, of_rows = read_data_file(session, saved, saved.files[iteration])
            if header is not None and tuple(of_file) != header:
                raise PresentationError(f"{session.session_id}: {quantity} at iteration {iteration} has the columns "
                                        f"{', '.join(of_file)} and {', '.join(header)} before: rows of the same columns "
                                        "are appended")
            header = tuple(of_file)
            rows.extend(of_rows)
            within(len(rows) * len(header))
        return (header, rows), None, len(iterations), iterations
    declared, read, held = chosen.declared, [], 0
    for iteration in iterations:
        values = np.asarray(read_data_file(session, saved, saved.files[iteration]))
        where = f"{session.session_id}: {quantity} at iteration {iteration}"
        if chosen.sample is not None and declared.sample_axis != chosen.sample:
            declared = _sampled_along(quantity, declared, chosen.sample, values.ndim)
        if declared.sample_axis is None:
            axes = declared.axes or tuple(f"axis {number}" for number in range(values.ndim))
            raise PresentationError(f"{quantity} has no sample axis: its batches are joined along the axis that holds "
                                    f"their samples; choose it (its axes: {', '.join(axes)})")
        if values.ndim != len(declared.axes):
            raise PresentationError(f"{where} has {values.ndim} axes; its declaration names {len(declared.axes)} "
                                    f"({', '.join(declared.axes)})")
        values = np.moveaxis(values, declared.axes.index(declared.sample_axis), 0)
        if read and values.shape[1:] != read[0].shape[1:]:
            raise PresentationError(f"{where} has the shape {values.shape[1:]} and {read[0].shape[1:]} before: only "
                                    "the sample axis may differ in length")
        held += values.size
        within(held)
        read.append(values)
    own = (declared.sample_axis, *(axis for axis in declared.axes if axis != declared.sample_axis))
    told = dataclasses.replace(declared, axes=own, sample_axis=None, weight=None, combine=None,
                               labels={axis: labels for axis, labels in declared.labels.items() if axis != declared.sample_axis})
    return np.concatenate(read), told, len(iterations), iterations


__all__ = ["combined_value", "session_combined"]
