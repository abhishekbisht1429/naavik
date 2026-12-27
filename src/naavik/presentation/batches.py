"""Charts of one session's numbers, batch by batch.

An analysis session's iterations are its data's batches, and each number it
records is one value per batch. A chart of them is the chart of the
analyses' values (`charts`, the same expression and the same rules,
`chart_rules.check_chart`) over other points: a point is a batch (and an
entry of a family that keeps its entries), its place the coordinate
`BATCH`. Nothing is combined: every value is the one recorded.

`batch_fields` says what such a chart can place: `BATCH`, each family's
axis of entries, and each number recorded (a family as one measure with its
entries; its members are not offered again by their own tags).
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from naavik.presentation import decoding
from naavik.presentation.charts import _asked, _chart, _join, _Read, _Space
from naavik.presentation.presentations import (AnalysisChart, ChartField, ChartFields, ChartMeasure, PresentationError,
                                               RecordedSession)
from naavik.presentation.reading import RecordedScalars, recorded_scalars

#: The coordinate a session's values are placed along: the batch (the session's iteration) that recorded them.
BATCH = "batch"
#: The most values a chart of batches reads: past it, it is refused (one entry named, or fewer measures).
MOST_BATCH_VALUES = 500_000

_BATCHES = _Space(BATCH, "the session's batches", "batch", "at batch {last:g}: the last one recorded")


def batch_fields(session: RecordedSession) -> ChartFields:
    """Every coordinate and measure a chart of `session`'s batches can
    place."""
    with recorded_scalars(session.session_dir, store=session.store, host=session.host) as scalars:
        offered = _offered(scalars)
    made = [ChartField(BATCH, "coordinate", "place", ordered=True)]
    axes: dict[str, dict] = {}
    for axis, keys in offered.values():
        if axis is not None and axis != BATCH:
            axes.setdefault(axis, {}).update(dict.fromkeys(keys))
    made += [ChartField(axis, "coordinate", "entries", values=tuple(labels), axes=(axis,)) for axis, labels in axes.items()]
    made += [ChartField(name, "measure", "value" if axis is None else "entries", values=keys,
                        axes=() if axis is None else (axis,)) for name, (axis, keys) in offered.items()]
    return ChartFields(tuple(made))


def batch_chart(session: RecordedSession, measures: Sequence[ChartMeasure], keep: Sequence[str] = (), *,
                held: Mapping[str, Any] | None = None, bins: int | None = None) -> AnalysisChart:
    """A chart of `session`'s numbers batch by batch: `measures` (1 to 3,
    each a number it recorded: `ChartMeasure(quantity)`, or one `entry` of a
    family) at each value of the coordinates in `keep` (at most two: `BATCH`,
    a family's axis). A coordinate not kept is a series, unless `held` at
    one value; `BATCH`, when not kept or held, is each series' points in
    order (nothing kept) or held at the last batch recorded. `bins`: one
    measure, nothing kept, counted over the batches in that many equal bins
    per series. A measure has no `field` and no `change` here: a batch's
    value is the one recorded, and a session has no checkpoints to change
    between."""
    measures, keep, held, _ = _asked(measures, keep, held, (), bins)
    with recorded_scalars(session.session_dir, store=session.store, host=session.host) as scalars:
        offered = _offered(scalars)
        read = [_read(scalars, offered, measure) for measure in measures]
    notes = list(dict.fromkeys(note for each in read for note in each.notes))
    joined, axes, left_out = _join(read, measures, lambda batch: ({BATCH: batch}, None))
    if left_out:
        notes.append(f"{left_out} batches have a value of only some of "
                     f"{', '.join(measure.name for measure in measures)}: left out")
    return _chart(joined, axes, measures, keep, held, (), bins, notes, _BATCHES, BATCH, "newest")


def _offered(scalars: RecordedScalars) -> dict[str, tuple[str | None, tuple[str, ...]]]:
    """Each number the session recorded, as a chart measures it: {name: (its family's axis, its entries)};
    (None, ()): one value per batch. A family's members stand under it, not beside it."""
    families: dict[str, tuple[str | None, tuple[str, ...]]] = {}
    for name, declared in scalars.declared.items():
        if declared.family is None:
            continue
        prefix = name + "/"
        keys = tuple(tag[len(prefix):] for tag in sorted(scalars.series)
                     if tag.startswith(prefix) and "/" not in tag[len(prefix):] and len(scalars.series[tag]))
        if keys:
            families[name] = (declared.family, keys)
    members = {f"{name}/{key}" for name, (_, keys) in families.items() for key in keys}
    alone = {tag: (None, ()) for tag, series in scalars.series.items() if tag not in members and len(series)}
    return dict(sorted({**alone, **families}.items()))


def _read(scalars: RecordedScalars, offered, measure: ChartMeasure) -> _Read:
    """The measure's values: {(batch, entry parts): value}."""
    quantity = measure.quantity
    if quantity not in offered:
        raise PresentationError(f"the session recorded no number called {quantity!r}; it recorded: "
                                + (", ".join(offered) or "none"))
    if measure.change is not None:
        raise PresentationError(f"{quantity}: a change is measured between checkpoints; a session's batches have none")
    if measure.field is not None:
        raise PresentationError(f"{quantity}: a batch's value is the one recorded; it has no {measure.field!r}")
    axis, keys = offered[quantity]
    if measure.entry is not None:
        if measure.entry not in keys:
            raise PresentationError(f"{quantity} has no entry {measure.entry!r}" + (f"; it has: {', '.join(keys)}" if keys else ""))
        members, entries = [((), scalars.series[f"{quantity}/{measure.entry}"])], ()
    elif axis is None:
        members, entries = [((), scalars.series[quantity])], ()
    elif axis == BATCH:
        raise PresentationError(f"{quantity}'s entries are along an axis called {BATCH!r}, the chart's own coordinate: "
                                "name one entry of it")
    else:
        members, entries = [((key,), scalars.series[f"{quantity}/{key}"]) for key in keys], (axis,)
    values = sum(len(series) for _, series in members)
    if values > MOST_BATCH_VALUES:
        raise PresentationError(f"{measure.name} has {values} values batch by batch, more than the {MOST_BATCH_VALUES} "
                                "a chart reads" + ("; name one entry of it" if entries else ""))
    read = _Read(None, [], entries)
    undefined = 0
    for parts, series in members:
        for batch, value in zip(series.iterations.tolist(), decoding.numbers(series.values)):
            if value is None:
                undefined += 1
                continue
            read.values[(batch, parts)] = value
    if undefined:
        read.notes.append(f"{undefined} values of {measure.name} are not finite: left out")
    return read


__all__ = ["BATCH", "batch_chart", "batch_fields"]
