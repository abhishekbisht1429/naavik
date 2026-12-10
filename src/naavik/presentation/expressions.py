"""Expressions: each presentation as a composition of the field operators
(`naavik.presentation.field`) on what sessions recorded.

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

- across: each session's value of a quantity (a readout of the one summary
  of its values) as one value of its line at its x, pushed forward onto
  (line, x), so sessions that differ only in their seed each count once.

What an expression gives is a field; `decoding` makes it the numbers a
presentation holds, and `updates` the cursor of what was read.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Sequence
from contextlib import ExitStack

import numpy as np

from naavik.presentation import decoding, linking, selecting, updates
from naavik.presentation import field as fields
from naavik.presentation.computing import operators
from naavik.presentation.presentations import (Across, AcrossLine, Band, Budget, Curves, CurvesUpdate, IterationRange,
                                               Line, PresentationError, RecordedSession, Selection)
from naavik.presentation.reading import RecordedScalars, recorded_scalars, session_key
from naavik.presentation.series import Series, bucket_start

#: What a session's one value of a scalar may be (`across`).
FIELDS = ("last", "best", "mean_last_n", "mean")
#: The setting an analysis of a checkpoint has for that checkpoint's training iteration.
SOURCE_ITERATION = "source iteration"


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
    return _presented(sessions_of(sessions), quantity, iterations, budget, since=updates.decoded(cursor))


def across(selection: Selection, quantity: str, x: str, *, field: str = "last", best: str | None = None,
           last_n: int | None = None) -> Across:
    """One value of `quantity` per selected session against the setting `x`
    the sessions differ in (a config path such as `optimizer.optimizer.kwargs.lr`,
    or `source iteration` for analyses of checkpoints). The value is
    `field`: the `last` one, the `best` one (`best` says which way: "min" or
    "max"), `mean_last_n` (the mean of the last `last_n`), or `mean` (the
    mean of all of them: for a session whose iterations are samples, as an
    analysis going through its data). A mean is of the finite values; those
    left out are said. A line per combination of the other settings;
    sessions that differ only in their seed are one line, each counting
    once at its x. A session without the value, or without a number for x,
    is left out and said."""
    if field not in FIELDS:
        raise PresentationError(f"a session's value is one of {', '.join(FIELDS)}; got {field!r}")
    if field == "best" and best not in ("min", "max"):
        raise PresentationError(f"the best value needs to know which way is best: best=\"min\" or \"max\"; got {best!r}")
    if field == "mean_last_n" and last_n is None:
        raise PresentationError("the mean of the last points needs how many: last_n")
    columns, placed, analysed = selecting.settings_of(selection)
    if x not in columns:
        raise PresentationError(f"{x!r} is not a setting the sessions differ in; they differ in: "
                                + (", ".join(columns) or "nothing"))
    notes, names, settings, line, at, values = [], [], [], [], [], []
    if x == SOURCE_ITERATION:
        # Against the checkpoint analysed, an analysis run again on one stands by its newest repeat.
        found = linking.placed(analysed)
        standing = {each.shown.session.session_id for each in found}
        placed = [(session, own) for session, own in placed
                  if session.session_id in standing or session.session_id not in {each.session.session_id for each in analysed}]
        notes.extend(linking.repeat_notes(found, "newest"))
    read = _session_values([session for session, _ in placed], quantity, field, best, last_n)
    without, nonfinite = [], []
    for session, own_settings in placed:
        where, (value, left_out) = own_settings[x], read[session.session_id]
        if value is None:
            without.append(session.session_id)
        elif isinstance(where, bool) or not isinstance(where, (int, float)) or not math.isfinite(where):
            notes.append(f"{session.session_id}: no number for {x} ({where!r}), left out")
        elif not math.isfinite(value):
            nonfinite.append(session.session_id)
        else:
            own = {name: setting for name, setting in own_settings.items() if name != x}
            name = ", ".join(f"{key}={setting}" for key, setting in own.items())
            if name not in names:
                names.append(name)
                settings.append(own)
            line.append(names.index(name)); at.append(float(where)); values.append(value)
            if left_out:
                notes.append(f"{session.session_id}: {left_out} values not finite left out of its mean")
    if without:
        notes.append(f"no {field} of {quantity}: {', '.join(without)}")
    if nonfinite:
        notes.append(f"{field} of {quantity} is not finite, left out: {', '.join(nonfinite)}")
    # Each session's value is one value of its line at its x: the lift is done, they are pushed forward.
    merged = fields.field_of_values({"line": np.array(line, np.int64), "x": np.array(at, np.float64)},
                                    np.ones(len(values), np.int64), values)
    lines = tuple(AcrossLine(name or quantity, settings[index], points)
                  for index, (name, points) in enumerate(zip(names, decoding.points_of_lines(merged, len(names)))))
    return Across(quantity=quantity, field=field, x=x, lines=lines, notes=tuple(notes))


def _session_values(sessions: list[RecordedSession], quantity: str, field: str, best: str | None,
                    last_n: int | None) -> dict[str, tuple[float | None, int]]:
    """Each session's `field` of `quantity`, read off the summary of its
    values (of its last `last_n`, for `mean_last_n`): (the value, None when
    the session recorded none; how many values not finite a mean left out).
    Every session's values are one field over the sessions, reduced at once."""
    found: dict[str, tuple[float | None, int]] = {session.session_id: (None, 0) for session in sessions}
    written: set[str] = set()
    session_of, columns = [], []
    with ExitStack() as held:
        for index, session in enumerate(sessions):
            from_events = held.enter_context(recorded_scalars(session.session_dir, store=session.store, host=session.host))
            written.update(from_events.series, session.scalars or ())
            series = _given(session, quantity, from_events).series.get(quantity)
            stamped = None if series is None else series.stamped(last_points=last_n if field == "mean_last_n" else None)
            if stamped is not None and len(stamped["value"]):
                session_of.append(index)
                columns.append(stamped)
        if columns:
            lengths = np.array([len(each["value"]) for each in columns], np.int64)
            whole = fields.field_of_values(
                {"session": np.repeat(np.array(session_of, np.int64), lengths)},
                **{name: np.concatenate([each[name] for each in columns]) for name in columns[0]})
            said, mean = fields.parts(whole.summaries), fields.mean(whole.summaries)
            for entry, index in enumerate(whole.coordinates["session"]):
                if field == "last":
                    value, left_out = float(said["last_value"][entry]), 0
                elif field == "best":
                    value, left_out = float(said["low" if best == "min" else "high"][entry]), 0
                else:
                    value, left_out = float(mean[entry]), int(said["nonfinite"][entry])
                found[sessions[int(index)].session_id] = (value, left_out)
    if sessions and all(value is None for value, _ in found.values()):
        raise PresentationError(f"no session writes the tag {quantity!r}; the tags written are: "
                                f"{', '.join(sorted(written)) or '(none)'}")
    return found


# -- curves -----------------------------------------------------------------------------------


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
        continues = since is not None and updates.continues(since, request, read_to)
        read_before = {session_id: position for session_id, _, position in since["sessions"]} if continues else {}
        changed = {}
        if continues:               # the buckets holding a value recorded since the cursor
            for session_id, recorded_series in series.items():
                if recorded_series is None:
                    continue
                after = recorded_series.changed_after(read_before[session_id])
                after = after[after >= first] if first is not None else after
                after = after[after <= last] if last is not None else after
                changed[session_id] = np.unique(bucket_start(after, width))
        whole = _bucketed([series[session.session_id] for session in sessions], width, first, last)
        problems = {session_id: scalars.problems for session_id, scalars in recorded.items()}

    written = {session_id for session_id, recorded_series in series.items() if recorded_series is not None}
    lines, notes = [], []
    if not written:
        notes.append(f"{quantity} is written by no session")
    if whole is not None:
        said, mean = fields.parts(whole.summaries), fields.mean(whole.summaries)
        of_session = whole.coordinates["session"]
        bounds = np.searchsorted(of_session, np.arange(len(sessions) + 1), "left")
        per_session = fields.push_forward(whole, {"session": of_session})
        totals = fields.parts(per_session.summaries)
        counted = {int(index): (int(count), int(nonfinite)) for index, count, nonfinite
                   in zip(per_session.coordinates["session"], totals["count"], totals["nonfinite"])}
    for index, session in enumerate(sessions):
        entries = np.arange(bounds[index], bounds[index + 1]) if whole is not None else np.empty(0, np.int64)
        starts = whole.coordinates["start"][entries] if whole is not None else np.empty(0, np.int64)
        values, nonfinite = counted.get(index, (0, 0)) if whole is not None else (0, 0)
        reached = changed.get(session.session_id, np.empty(0, np.int64)) if continues else None
        keep = np.ones(len(starts), bool) if reached is None else np.isin(starts, reached)
        if reached is None or len(reached):
            lines.append(Line(session.session_id, session.group, values, nonfinite,
                              decoding.line_buckets(whole, said, mean, entries[keep]) if whole is not None else (),
                              _emptied(reached, starts)))
        if session.session_id not in written and written:
            notes.append(f"{session.session_id}: {quantity} is not written by this session")
        if width > 1 and len(starts):
            notes.append(f"{session.session_id}: {values + nonfinite} values shown as {len(starts)} buckets "
                         f"of {width} iterations")
        if nonfinite:
            notes.append(f"{session.session_id}: {nonfinite} values not finite left out")
        notes.extend(f"{session.session_id}: {problem}" for problem in problems[session.session_id])
    bands = _bands(sessions, whole, changed if continues else None)

    cursor = updates.encoded({**request, "sessions": read_to})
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
                           declared=from_events.declared, problems=from_events.problems)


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


def _bucketed(series: list[Series | None], width: int, first: int | None, last: int | None) -> fields.Field | None:
    """The buckets of every session's series (`series[n]`: session n's, None
    when it has none) from `first` to `last`, as one field over (session,
    start): the buckets of their levels wholly inside the range taken at once,
    and the values of the buckets the range cuts (every value, without a
    level) summarised at once. None when no session has a value there."""
    from_levels = []                                 # (session, level, inside_from, inside_to)
    values_of, values, references = [], [], []       # the values to summarise: session, columns, its reference
    for index, each in enumerate(series):
        if each is None:
            continue
        level, inside_from, inside_to, around = each.pieces(width, first, last)
        if level is not None:
            from_levels.append((index, level, inside_from, inside_to))
        for low, high in around:
            if high > low:
                values_of.append(index)
                values.append(each.columns(low, high))
                references.append(each.reference)
    made = []
    if from_levels:
        offsets, offset = [], 0                      # where each level's buckets begin among them all
        for _, level, _, _ in from_levels:
            offsets.append(offset)
            offset += len(level.starts)
        taken = np.concatenate([np.arange(inside_from, inside_to) + offset
                                for (_, _, inside_from, inside_to), offset in zip(from_levels, offsets)])
        made.append(fields.Field(
            {"session": np.repeat(np.array([index for index, _, _, _ in from_levels], np.int64),
                                  np.array([inside_to - inside_from for _, _, inside_from, inside_to in from_levels], np.int64)),
             "start": np.concatenate([level.starts[inside_from:inside_to] for _, level, inside_from, inside_to in from_levels])},
            operators().taken(fields.joined(level.summaries for _, level, _, _ in from_levels), taken)))
    if values:
        # A run per bucket of each piece: its values summarised at once, each about its session's reference.
        lengths = np.array([len(each["value"]) for each in values], np.int64)
        piece = np.repeat(np.arange(len(values)), lengths)
        iteration = np.concatenate([each["iteration"] for each in values])
        start = bucket_start(iteration, width) if width > 1 else iteration
        cut = np.flatnonzero(np.r_[True, (piece[1:] != piece[:-1]) | (start[1:] != start[:-1])])
        made.append(fields.Field(
            {"session": np.array(values_of, np.int64)[piece[cut]], "start": start[cut]},
            operators().of_runs(iteration, np.concatenate([each["value"] for each in values]), cut,
                                **{name: np.concatenate([each[name] for each in values])
                                   for name in ("attempt", "position", "wall_time")},
                                reference=np.array(references, np.float64)[piece[cut]])))
    if not made:
        return None
    whole = made[0] if len(made) == 1 else fields.Field(
        {axis: np.concatenate([each.coordinates[axis] for each in made]) for axis in ("session", "start")},
        fields.joined(each.summaries for each in made))
    return fields.push_forward(whole, whole.coordinates)


def _bands(sessions: list[RecordedSession], whole: fields.Field | None, changed: dict | None) -> tuple[Band, ...]:
    """A band per seed group, from the buckets of every session (`whole`, over
    (session, start)); with `changed` (the bucket starts changed per session),
    only the bands and buckets a change reaches."""
    groups = list(dict.fromkeys(session.group for session in sessions if session.group is not None))
    members = {group: sum(session.group == group for session in sessions) for group in groups}
    read = None
    if whole is not None and groups:
        group_of = np.array([groups.index(session.group) if session.group is not None else -1 for session in sessions],
                            np.int64)[whole.coordinates["session"]]
        kept = (group_of >= 0) & (fields.parts(whole.summaries)["count"] > 0)      # a member's buckets holding a value
        if kept.any():
            holding = fields.restrict(whole, kept)
            holding = fields.Field({"group": group_of[kept], "member": holding.coordinates["session"],
                                    "start": holding.coordinates["start"]}, holding.summaries)
            onto = {"group": holding.coordinates["group"], "start": holding.coordinates["start"]}
            read = decoding.BandStatistics.of(fields.push_forward(fields.lift(holding, fields.mean(holding.summaries)), onto),
                                              fields.push_forward(holding, onto))
    bounds = (np.searchsorted(read.across.coordinates["group"], np.arange(len(groups) + 1), "left")
              if read is not None else None)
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
        if read is not None:
            of = np.arange(bounds[index], bounds[index + 1])
            holding_starts = read.across.coordinates["start"][of]
            if reached is not None:
                of = of[np.isin(holding_starts, reached)]
            made = decoding.band_buckets(read, of, members[group])
        bands.append(Band(group, members[group], tuple(made), _emptied(reached, holding_starts)))
    return tuple(bands)


__all__ = ["FIELDS", "across", "curves", "curves_update", "sessions_of"]
