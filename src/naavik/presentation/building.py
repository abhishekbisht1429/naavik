"""Building presentations from what sessions recorded.

`curves` gives one scalar quantity of several sessions over iterations, as
`Curves`; `curves_update` gives what changed since a cursor, and
`apply_update` applies it.

How curves are computed, in the operators of `naavik.presentation.field`:

- a line: the session's values in the range, pushed forward into buckets of
  iterations;
- a band: every member's buckets *lifted* by their mean (one value per member
  and bucket, however many values the member recorded there), pushed forward
  onto (group, bucket). The statistics are therefore across members, each
  counting once. The members' buckets pushed forward without the lift give
  the lowest and highest value any member recorded.

An update holds the buckets that hold a value recorded after the cursor,
each as it is now: an appended value changes the last bucket, a resumed run
changes earlier ones. The buckets replace those shown, by their start; a
bucket such a value left with nothing to show is named as removed.
Merging new values into what is shown would keep a value a resume replaced.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import math
from collections.abc import Sequence
from contextlib import ExitStack
from dataclasses import replace

import numpy as np

from naavik.presentation import field as fields
from naavik.presentation import selecting
from naavik.presentation.presentations import (Across, AcrossLine, AcrossPoint, Band, BandBucket, Budget, Curves,
                                               CurvesUpdate, IterationRange, Line, LineBucket,
                                               PresentationError, RecordedSession, Selection)
from naavik.presentation.reading import RecordedScalars, recorded_scalars, session_key
from naavik.presentation.series import Series, bucket_start


def sessions_of(sessions: Selection | Sequence[RecordedSession]) -> list[RecordedSession]:
    """The sessions to present: those a `Selection` names, or the ones given."""
    return selecting.sessions_of(sessions) if isinstance(sessions, Selection) else list(sessions)


def curves(sessions: Selection | Sequence[RecordedSession], quantity: str, *,
           iterations: IterationRange = IterationRange(), budget: Budget = Budget()) -> Curves:
    """`quantity` (a scalar's tag) of `sessions` (a `Selection`, or the
    sessions themselves) over `iterations`: a line per session, a band per
    seed group, within `budget`. A session that did not record the quantity
    has an empty line and a note."""
    return _presented(sessions_of(sessions), quantity, iterations, budget, since=None).curves


def curves_update(sessions: Selection | Sequence[RecordedSession], quantity: str, cursor: str | None, *,
                  iterations: IterationRange = IterationRange(), budget: Budget = Budget()) -> CurvesUpdate:
    """What changed in the curves (asked as `curves` is) since `cursor`, the
    cursor of the curves shown or of the last update. A reset, holding
    everything, when the cursor is None or of other curves, or when the
    buckets shown no longer mean what they did."""
    return _presented(sessions_of(sessions), quantity, iterations, budget, since=_decoded(cursor))


def apply_update(shown: Curves, update: CurvesUpdate) -> Curves:
    """`shown` brought up to date by `update`: what `curves` gives now."""
    if update.reset:
        if update.curves is None:
            raise ValueError("a reset holds the curves that replace the ones shown")
        return update.curves
    lines = {line.session_id: line for line in update.lines}
    bands = {band.group: band for band in update.bands}
    unknown = sorted(set(lines) - {line.session_id for line in shown.lines}) \
        + sorted(set(bands) - {band.group for band in shown.bands})
    if unknown:
        raise ValueError(f"the update is of other curves: it changes {', '.join(unknown)}, which these do not have")
    return replace(shown, lines=tuple(_replaced(line, lines.get(line.session_id)) for line in shown.lines),
                   bands=tuple(_replaced(band, bands.get(band.group)) for band in shown.bands),
                   notes=update.notes, cursor=update.cursor)


def _replaced(shown, changed):
    """A line or band with the buckets `changed` holds replaced or added,
    and the ones it says hold nothing now taken away."""
    if changed is None:
        return shown
    buckets = {bucket.start: bucket for bucket in shown.buckets if bucket.start not in changed.removed}
    buckets.update((bucket.start, bucket) for bucket in changed.buckets)
    return replace(changed, buckets=tuple(buckets[start] for start in sorted(buckets)), removed=())


def across(selection: Selection, quantity: str, x: str, *, field: str = "last", best: str | None = None,
           last_n: int | None = None) -> Across:
    """One value of `quantity` per selected session against the setting `x`
    the sessions differ in (a config path such as `optimizer.optimizer.kwargs.lr`,
    or `source iteration` for analyses of checkpoints). The value is
    `field`: the `last` one, the `best` one (`best` says which way: "min" or
    "max"), `mean_last_n` (the mean of the last `last_n`), or `mean` (the
    mean of all of them: for a session whose iterations are samples, as an
    analysis going through its data). A line per
    combination of the other settings; sessions that differ only in their
    seed are one line, each counting once at its x. A session without the
    value, or without a number for x, is left out and said."""
    columns, rows = selecting.reported(selection, quantity, field, best=best, last_n=last_n)
    if x not in columns:
        raise PresentationError(f"{x!r} is not a setting the sessions differ in; they differ in: "
                                + (", ".join(columns) or "nothing"))
    notes, names, settings, line, at, values = [], [], [], [], [], []
    without, nonfinite = [], []
    for row in rows:
        where = row.settings[x]
        if row.value is None:
            without.append(row.session_id)
        elif isinstance(where, bool) or not isinstance(where, (int, float)) or not math.isfinite(where):
            notes.append(f"{row.session_id}: no number for {x} ({where!r}), left out")
        elif not math.isfinite(row.value):
            nonfinite.append(row.session_id)
        else:
            own = {name: setting for name, setting in row.settings.items() if name != x}
            name = ", ".join(f"{key}={setting}" for key, setting in own.items())
            if name not in names:
                names.append(name)
                settings.append(own)
            line.append(names.index(name)); at.append(float(where)); values.append(row.value)
    if without:
        notes.append(f"no {field} of {quantity}: {', '.join(without)}")
    if nonfinite:
        notes.append(f"{field} of {quantity} is not finite, left out: {', '.join(nonfinite)}")
    # Each session's value is one value of its line at its x: the lift is done, they are pushed forward.
    merged = fields.field_of_values({"line": np.array(line, np.int64), "x": np.array(at, np.float64)},
                                    np.ones(len(values), np.int64), values)
    mean, deviation = fields.mean(merged.summaries), fields.sample_deviation(merged.summaries)
    said = fields.parts(merged.summaries)
    lines = []
    for index, name in enumerate(names):
        of = np.flatnonzero(merged.coordinates["line"] == index)
        lines.append(AcrossLine(name or quantity, settings[index], tuple(
            AcrossPoint(x=float(merged.coordinates["x"][entry]), sessions=int(said["count"][entry]),
                        mean=float(mean[entry]),
                        deviation=float(deviation[entry]) if said["count"][entry] > 1 else None,
                        low=float(said["low"][entry]), high=float(said["high"][entry]))
            for entry in of)))
    return Across(quantity=quantity, field=field, x=x, lines=tuple(lines), notes=tuple(notes))


# -- building --------------------------------------------------------------------------------


def _presented(sessions: list[RecordedSession], quantity: str, iterations: IterationRange, budget: Budget,
               since: dict | None) -> CurvesUpdate:
    if not isinstance(quantity, str) or not quantity:
        raise PresentationError("name the quantity whose curves to give")
    for what, named in (("session", [session.session_id for session in sessions]),
                        ("session directory", [session_key(session.session_dir, session.host) for session in sessions])):
        twice = sorted({name for name in named if named.count(name) > 1})
        if twice:
            raise PresentationError(f"the same {what} is given twice: {', '.join(twice)}")
    first, last = iterations.first, iterations.last

    with ExitStack() as held:       # every session read to its end, none changing while the curves are made
        recorded = {session.session_id: _given(session, quantity, held.enter_context(
                        recorded_scalars(session.session_dir, store=session.store, host=session.host)))
                    for session in sorted(sessions, key=lambda each: session_key(each.session_dir, each.host))}
        series = {session_id: scalars.series.get(quantity) for session_id, scalars in recorded.items()}
        width = _bucket_width([each for each in series.values() if each is not None], first, last, budget)
        read_to = [[session.session_id, recorded[session.session_id].identity, recorded[session.session_id].position]
                   for session in sessions]
        request = {"quantity": quantity, "width": width, "first": first, "last": last}
        continues = since is not None and _continues(since, request, read_to)
        read_before = {session_id: position for session_id, _, position in since["sessions"]} if continues else {}
        buckets, changed = {}, {}
        for session_id, recorded_series in series.items():
            if recorded_series is None:
                continue
            buckets[session_id] = recorded_series.buckets(width, first, last)
            if continues:           # the buckets holding a value recorded since the cursor
                after = recorded_series.changed_after(read_before[session_id])
                after = after[after >= first] if first is not None else after
                after = after[after <= last] if last is not None else after
                changed[session_id] = np.unique(bucket_start(after, width))
        problems = {session_id: scalars.problems for session_id, scalars in recorded.items()}

    lines, notes = [], []
    if not buckets:
        notes.append(f"{quantity} is written by no session")
    for session in sessions:
        starts, summaries = buckets.get(session.session_id, (np.empty(0, np.int64), fields.joined([])))
        said = fields.parts(summaries)
        values, nonfinite = int(said["count"].sum()), int(said["nonfinite"].sum())
        reached = changed.get(session.session_id, np.empty(0, np.int64)) if continues else None
        keep = np.ones(len(starts), bool) if reached is None else np.isin(starts, reached)
        if reached is None or len(reached):
            lines.append(Line(session.session_id, session.group, values, nonfinite,
                              _line_buckets(starts, summaries, keep), _emptied(reached, starts)))
        if session.session_id not in buckets and buckets:
            notes.append(f"{session.session_id}: {quantity} is not written by this session")
        if width > 1 and len(starts):
            notes.append(f"{session.session_id}: {values + nonfinite} values shown as {len(starts)} buckets "
                         f"of {width} iterations")
        if nonfinite:
            notes.append(f"{session.session_id}: {nonfinite} values not finite left out")
        notes.extend(f"{session.session_id}: {problem}" for problem in problems[session.session_id])
    bands = _bands(sessions, buckets, changed if continues else None)

    cursor = _encoded({**request, "sessions": read_to})
    if continues:
        return CurvesUpdate(reset=False, curves=None, lines=tuple(lines), bands=bands, notes=tuple(notes), cursor=cursor)
    whole = Curves(quantity=quantity, bucket_width=width, first_iteration=first, last_iteration=last,
                   lines=tuple(lines), bands=bands, notes=tuple(notes), cursor=cursor)
    return CurvesUpdate(reset=True, curves=whole, lines=(), bands=(), notes=tuple(notes), cursor=cursor)


def _given(session: RecordedSession, quantity: str, from_events: RecordedScalars) -> RecordedScalars:
    """What is presented of `quantity`: its values from the session's events,
    unless the session was given with other points for it (its TensorBoard
    files have the tag, and reports show theirs). Those are presented as a
    series whose identity says what the points are, so other points are
    another store."""
    points = (session.scalars or {}).get(quantity) or ()
    if not points:
        return from_events
    steps = np.array([point.step for point in points], np.int64)
    values = np.array([point.value for point in points], np.float64)
    read = from_events.series.get(quantity)
    if read is not None and np.array_equal(read.iterations, steps) and np.array_equal(read.values, values, equal_nan=True):
        return from_events
    series = Series()
    series.record(steps, np.ones(len(points), np.int64), np.arange(1, len(points) + 1), values,
                  [point.wall_time for point in points])
    said = hashlib.sha256(steps.tobytes() + values.tobytes()).hexdigest()[:16]
    return RecordedScalars(identity=f"given:{said}", position=len(points), series={quantity: series}, saved={},
                           problems=from_events.problems)


def _bucket_width(series: list, first: int | None, last: int | None, budget: Budget) -> int:
    """How many iterations a bucket spans: 1 when every line fits the budget
    as it is, else the least power of two that leaves a line at most a
    quarter of the budget's points in buckets (a bucket draws up to four)."""
    if max((each.count_between(first, last) for each in series), default=0) <= budget.points:
        return 1
    extents = [extent for each in series if (extent := each.extent(first, last)) is not None]
    span = max(latest for _, latest in extents) - min(earliest for earliest, _ in extents) + 1
    width = 2
    while math.ceil(span / width) > budget.points // 4:
        width *= 2
    return width


def _emptied(reached: np.ndarray | None, starts: np.ndarray) -> tuple[int, ...]:
    """Of the buckets a change reached, the starts of those holding nothing now."""
    return () if reached is None else tuple(int(start) for start in reached[~np.isin(reached, starts)])


def _finite(value) -> float | None:
    return float(value) if math.isfinite(value) else None


def _line_buckets(starts: np.ndarray, summaries, keep: np.ndarray) -> tuple[LineBucket, ...]:
    mean, said = fields.mean(summaries), fields.parts(summaries)
    made = []
    for index in np.flatnonzero(keep):
        summary = {name: part[index] for name, part in said.items()}
        holds = summary["count"] > 0
        made.append(LineBucket(
            start=int(starts[index]), count=int(summary["count"]), nonfinite=int(summary["nonfinite"]),
            mean=float(mean[index]) if holds else None,
            low=float(summary["low"]) if holds else None,
            low_iteration=int(summary["low_iteration"]) if holds else None,
            high=float(summary["high"]) if holds else None,
            high_iteration=int(summary["high_iteration"]) if holds else None,
            first_value=_finite(summary["first_value"]), first_value_iteration=int(summary["first_iteration"]),
            last_value=_finite(summary["last_value"]), last_value_iteration=int(summary["last_iteration"])))
    return tuple(made)


def _bands(sessions: list[RecordedSession], buckets: dict, changed: dict | None) -> tuple[Band, ...]:
    """A band per seed group; with `changed` (the bucket starts changed per
    session), only the bands and buckets a change reaches."""
    groups = list(dict.fromkeys(session.group for session in sessions if session.group is not None))
    members = {group: sum(session.group == group for session in sessions) for group in groups}
    of_group = [(groups.index(session.group), member, *buckets[session.session_id])
                for member, session in enumerate(sessions)
                if session.group is not None and session.session_id in buckets]
    across = pooled = None
    if of_group:
        every = fields.Field(
            {"group": np.concatenate([np.full(len(starts), group) for group, _, starts, _ in of_group]),
             "member": np.concatenate([np.full(len(starts), member) for _, member, starts, _ in of_group]),
             "start": np.concatenate([starts for _, _, starts, _ in of_group])},
            fields.joined([summaries for _, _, _, summaries in of_group]))
        holding = fields.restrict(every, fields.parts(every.summaries)["count"] > 0)
        onto = {"group": holding.coordinates["group"], "start": holding.coordinates["start"]}
        across = fields.push_forward(fields.lift(holding, fields.mean(holding.summaries)), onto)
        pooled = fields.push_forward(holding, onto)
    bands = []
    for index, group in enumerate(groups):
        reached = None
        if changed is not None:
            reached = np.unique(np.concatenate([np.empty(0, np.int64)] + [
                changed[session.session_id] for session in sessions
                if session.group == group and session.session_id in changed]))
            if len(reached) == 0:
                continue
        made, holding_starts = [], np.empty(0, np.int64)
        if across is not None:
            of = across.coordinates["group"] == index
            holding_starts = across.coordinates["start"][of]
            if reached is not None:
                of &= np.isin(across.coordinates["start"], reached)
            mean, deviation = fields.mean(across.summaries), fields.sample_deviation(across.summaries)
            of_means, of_all = fields.parts(across.summaries), fields.parts(pooled.summaries)
            for at in np.flatnonzero(of):
                seeds = int(of_means["count"][at])
                made.append(BandBucket(
                    start=int(across.coordinates["start"][at]), seeds=seeds, missing=members[group] - seeds,
                    mean=float(mean[at]), deviation=float(deviation[at]) if seeds > 1 else None,
                    lowest_mean=float(of_means["low"][at]), highest_mean=float(of_means["high"][at]),
                    low=float(of_all["low"][at]), high=float(of_all["high"][at])))
        bands.append(Band(group, members[group], tuple(made), _emptied(reached, holding_starts)))
    return tuple(bands)


# -- the cursor: what was read, and of which curves -----------------------------------------


def _encoded(read: dict) -> str:
    return base64.urlsafe_b64encode(json.dumps(read, separators=(",", ":")).encode()).decode()


def _decoded(cursor: str | None) -> dict | None:
    """What `cursor` holds; None when it is not one of ours."""
    if not cursor or not isinstance(cursor, str):
        return None
    try:
        read = json.loads(base64.urlsafe_b64decode(cursor.encode()))
        return {"quantity": str(read["quantity"]), "width": int(read["width"]), "first": read["first"],
                "last": read["last"],
                "sessions": [[str(session_id), str(identity), int(position)]
                             for session_id, identity, position in read["sessions"]]}
    except (ValueError, TypeError, KeyError, binascii.Error):
        return None


def _continues(since: dict, request: dict, read_to: list) -> bool:
    """Whether what `since` was read of are these curves, further on: the
    same quantity, range and bucket width, the same sessions and stores."""
    if any(since[name] != request[name] for name in request) or len(since["sessions"]) != len(read_to):
        return False
    return all(session_id == now_id and identity == now_identity
               for (session_id, identity, _), (now_id, now_identity, _) in zip(since["sessions"], read_to))


__all__ = ["across", "apply_update", "curves", "curves_update", "sessions_of"]
