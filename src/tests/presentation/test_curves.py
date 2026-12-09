"""Curves (`naavik.presentation.curves`): a scalar quantity of sessions over iterations, read
from their events. A line per session, a band per seed group whose members count once each,
long lines reduced to buckets that keep their extremes, a range showing only what is inside it,
and updates that replace the buckets an append or a resume changed."""

from __future__ import annotations

import json
import math
import statistics

import pytest
import yaml

from naavik import events, presentation
from naavik.components.builtin.observability import SessionMetrics
from naavik.presentation import Budget, IterationRange, PresentationError, RecordedSession, Selection
from naavik.reporting import discover_sessions, summarize_sessions
from naavik.reporting.curves import session_curves
from naavik.session.session_events import SESSION_EVENTS_FILE


def session(root, name: str, group: str | None = None) -> RecordedSession:
    (root / name).mkdir(parents=True)
    return RecordedSession(name, str(root / name), group)


def record(recorded: RecordedSession, values, tag: str = "acc") -> None:
    """One attempt of the session (one writer) recording `values`: (iteration, value) pairs."""
    with events.EventWriter(events.FileStore(f"{recorded.session_dir}/{SESSION_EVENTS_FILE}")) as writer:
        for iteration, value in values:
            writer.emit(SessionMetrics(iteration=iteration, values={tag: value}))


def wave(iteration: int) -> float:
    """A value per iteration with no pattern a bucket would hide (a multiple of 1/4)."""
    return (iteration * 37 % 101) / 4


def bucket_of(values: dict[int, float], start: int, width: int, first: int = 1, last: int = 10 ** 9) -> dict:
    """What a bucket says of `values` (iteration -> value), worked out directly."""
    inside = {i: v for i, v in values.items() if start <= i < start + width and first <= i <= last}
    finite = {i: v for i, v in inside.items() if math.isfinite(v)}
    low, high = min(finite.values()), max(finite.values())
    return {"start": start, "count": len(finite), "nonfinite": len(inside) - len(finite),
            "mean": pytest.approx(statistics.fmean(finite.values())),
            "low": low, "low_iteration": min(i for i, v in finite.items() if v == low),
            "high": high, "high_iteration": min(i for i, v in finite.items() if v == high),
            "first_value": inside[min(inside)], "first_value_iteration": min(inside),
            "last_value": inside[max(inside)], "last_value_iteration": max(inside)}


def said(bucket) -> dict:
    return {name: getattr(bucket, name) for name in bucket.__dataclass_fields__}


def test_a_line_shows_every_recorded_value_when_they_fit_the_budget(tmp_path):
    a = session(tmp_path, "a")
    record(a, [(1, 4.0), (2, 2.0), (5, 1.0)])
    shown = presentation.curves([a], "acc")
    assert (shown.quantity, shown.bucket_width, shown.first_iteration, shown.last_iteration) == ("acc", 1, None, None)
    assert shown.bands == () and shown.notes == ()
    (line,) = shown.lines
    assert (line.session_id, line.group, line.values, line.nonfinite) == ("a", None, 3, 0)
    assert [said(bucket) for bucket in line.buckets] == [bucket_of({1: 4.0, 2: 2.0, 5: 1.0}, start, 1) for start in (1, 2, 5)]


def test_a_band_counts_each_member_once_however_often_it_recorded(tmp_path):
    """Ten zeros of one seed and a single 10 of another in one bucket: the band's mean is 5,
    not the 10/11 of the eleven values pooled."""
    often, once, silent = session(tmp_path, "often", "g"), session(tmp_path, "once", "g"), session(tmp_path, "silent", "g")
    alone = session(tmp_path, "alone", "h")
    record(often, [(iteration, 0.0) for iteration in range(1, 11)])
    record(once, [(5, 10.0)])
    record(silent, [(1, 1.0)], tag="other")
    record(alone, [(3, 2.0), (4, 4.0)])
    shown = presentation.curves([often, once, silent, alone], "acc", budget=Budget(points=4))
    assert shown.bucket_width == 16
    in_g, in_h = shown.bands
    assert (in_g.group, in_g.members, in_h.group, in_h.members) == ("g", 3, "h", 1)
    (bucket,) = in_g.buckets
    assert (bucket.start, bucket.seeds, bucket.missing, bucket.mean) == (1, 2, 1, 5.0)
    assert bucket.deviation == pytest.approx(math.sqrt(50.0))
    assert (bucket.lowest_mean, bucket.highest_mean, bucket.low, bucket.high) == (0.0, 10.0, 0.0, 10.0)
    (single,) = in_h.buckets
    assert (single.seeds, single.mean, single.deviation, single.low, single.high) == (1, 3.0, None, 2.0, 4.0)
    assert [(line.session_id, line.values, [bucket.count for bucket in line.buckets]) for line in shown.lines] == [
        ("often", 10, [10]), ("once", 1, [1]), ("silent", 0, []), ("alone", 2, [2])]
    assert "silent: acc is not written by this session" in shown.notes


def test_a_long_line_is_reduced_to_buckets_that_keep_its_extremes(tmp_path):
    a = session(tmp_path, "a")
    values = {iteration: wave(iteration) for iteration in range(1, 101)}
    record(a, values.items())
    shown = presentation.curves([a], "acc", budget=Budget(points=16))
    (line,) = shown.lines
    assert shown.bucket_width == 32 and line.values == 100
    assert [said(bucket) for bucket in line.buckets] == [bucket_of(values, start, 32) for start in (1, 33, 65, 97)]
    assert shown.notes == ("a: 100 values shown as 4 buckets of 32 iterations",)
    assert presentation.curves([a], "acc", budget=Budget(points=100)).bucket_width == 1     # they fit: none reduced


def test_a_range_that_cuts_a_bucket_shows_only_the_values_inside_it(tmp_path):
    """A spike just outside the range is in the bucket the range cuts, and is not shown."""
    a = session(tmp_path, "a")
    values = {iteration: wave(iteration) for iteration in range(1, 101)}
    values[2], values[91] = 1000.0, -1000.0
    record(a, values.items())
    whole = presentation.curves([a], "acc", budget=Budget(points=16)).lines[0].buckets
    assert whole[0].high == 1000.0 and whole[2].low == -1000.0

    shown = presentation.curves([a], "acc", iterations=IterationRange(3, 90), budget=Budget(points=16))
    assert (shown.bucket_width, shown.first_iteration, shown.last_iteration) == (32, 3, 90)
    cut_start, inside, cut_end = shown.lines[0].buckets
    assert said(cut_start) == bucket_of(values, 1, 32, first=3) and cut_start.high < 1000.0 and cut_start.count == 30
    assert inside == whole[1]                                   # a bucket wholly inside is the one of the whole line
    assert said(cut_end) == bucket_of(values, 65, 32, last=90) and cut_end.low > -1000.0 and cut_end.count == 26
    assert shown.lines[0].values == 88

    def buckets(first, last, points):
        line = presentation.curves([a], "acc", iterations=IterationRange(first, last), budget=Budget(points=points))
        return line.bucket_width, [said(bucket) for bucket in line.lines[0].buckets]

    assert buckets(40, None, 16) == (16, [bucket_of(values, start, 16, first=40) for start in (33, 49, 65, 81, 97)])
    assert buckets(None, 20, 16) == (8, [bucket_of(values, start, 8, last=20) for start in (1, 9, 17)])
    assert buckets(9, 16, 4) == (8, [bucket_of(values, 9, 8)])                              # exactly one bucket
    assert buckets(10, 15, 4) == (8, [bucket_of(values, 9, 8, first=10, last=15)])          # inside one bucket
    assert buckets(3, 10, 4) == (8, [bucket_of(values, 1, 8, first=3), bucket_of(values, 9, 8, last=10)])
    assert buckets(5, 9, 16) == (1, [bucket_of(values, start, 1) for start in range(5, 10)])  # they fit: every value
    assert buckets(200, 300, 16) == (1, [])


def test_an_update_holds_the_buckets_an_append_and_a_resume_changed(tmp_path):
    """Applied, an update gives what asking anew gives: after an append (the last bucket
    changes) and after a resume that records a spike's iteration again (an earlier one does)."""
    dense, sparse = session(tmp_path, "dense", "g"), session(tmp_path, "sparse", "g")
    record(dense, [(iteration, 50.0 if iteration == 2 else 1.0) for iteration in range(1, 41)])
    record(sparse, [(iteration, 3.0) for iteration in range(4, 41, 4)])
    asked = dict(budget=Budget(points=8))
    shown = presentation.curves([dense, sparse], "acc", **asked)
    assert shown.bucket_width == 32 and shown.lines[0].buckets[0].high == 50.0
    assert shown.bands[0].buckets[0].mean == pytest.approx((statistics.fmean([50.0] + [1.0] * 31) + 3.0) / 2)

    record(dense, [(41, 9.0)])                                                 # an append
    update = presentation.curves_update([dense, sparse], "acc", shown.cursor, **asked)
    assert not update.reset and update.curves is None
    assert [(line.session_id, line.values, [bucket.start for bucket in line.buckets]) for line in update.lines] == \
        [("dense", 41, [33])]
    assert [(band.group, [bucket.start for bucket in band.buckets]) for band in update.bands] == [("g", [33])]
    shown = presentation.apply_update(shown, update)
    assert shown == presentation.curves([dense, sparse], "acc", **asked)
    assert (shown.lines[0].buckets[1].last_value, shown.lines[0].buckets[1].count) == (9.0, 9)

    record(dense, [(2, 1.5)])                                                  # a resume replaces the spike
    update = presentation.curves_update([dense, sparse], "acc", shown.cursor, **asked)
    assert [(line.session_id, [bucket.start for bucket in line.buckets]) for line in update.lines] == [("dense", [1])]
    shown = presentation.apply_update(shown, update)
    assert shown == presentation.curves([dense, sparse], "acc", **asked)
    assert (shown.lines[0].buckets[0].high, shown.lines[0].buckets[0].high_iteration) == (1.5, 2)
    assert shown.bands[0].buckets[0].high == 3.0                               # the spike left the band too

    nothing = presentation.curves_update([dense, sparse], "acc", shown.cursor, **asked)
    assert (nothing.reset, nothing.lines, nothing.bands) == (False, (), ())
    assert presentation.apply_update(shown, nothing) == shown

    record(sparse, [(44, 3.0)])                                                # only the other member records
    update = presentation.curves_update([dense, sparse], "acc", shown.cursor, **asked)
    assert [line.session_id for line in update.lines] == ["sparse"] and len(update.bands) == 1
    shown = presentation.apply_update(shown, update)
    assert shown == presentation.curves([dense, sparse], "acc", **asked)


def test_an_update_takes_away_a_band_bucket_whose_values_were_recorded_again_as_not_finite(tmp_path):
    a, b = session(tmp_path, "a", "g"), session(tmp_path, "b", "g")
    record(a, [(1, 1.0), (2, 2.0), (3, 3.0)])
    record(b, [(1, 5.0)])
    shown = presentation.curves([a, b], "acc")
    assert [bucket.start for bucket in shown.bands[0].buckets] == [1, 2, 3]
    record(a, [(2, math.nan), (3, 4.0)])                       # a resume: nothing finite at 2 any more
    update = presentation.curves_update([a, b], "acc", shown.cursor)
    (band,) = update.bands
    assert ([bucket.start for bucket in band.buckets], band.removed) == ([3], (2,))
    (line,) = update.lines                                      # the line's bucket stays: it says what is not finite
    assert ([bucket.start for bucket in line.buckets], line.removed) == ([2, 3], ())
    shown = presentation.apply_update(shown, update)
    assert shown == presentation.curves([a, b], "acc")
    assert [bucket.start for bucket in shown.bands[0].buckets] == [1, 3] and shown.bands[0].removed == ()
    assert presentation.CurvesUpdate.from_json(json.loads(json.dumps(update.as_json()))) == update


def test_an_update_of_unreduced_curves_adds_the_new_values(tmp_path):
    a, b = session(tmp_path, "a", "g"), session(tmp_path, "b", "g")
    record(a, [(1, 1.0), (2, 2.0)])
    record(b, [(1, 3.0)])
    shown = presentation.curves([a, b], "acc")
    record(a, [(3, 4.0)])
    record(b, [(2, 5.0), (3, 6.0)])
    update = presentation.curves_update([a, b], "acc", shown.cursor)
    assert [[bucket.start for bucket in line.buckets] for line in update.lines] == [[3], [2, 3]]
    assert [bucket.start for bucket in update.bands[0].buckets] == [2, 3]
    assert presentation.apply_update(shown, update) == presentation.curves([a, b], "acc")


def test_an_update_resets_when_the_buckets_shown_no_longer_mean_what_they_did(tmp_path):
    a, b = session(tmp_path, "a", "g"), session(tmp_path, "b", "g")
    record(a, [(iteration, 1.0) for iteration in range(1, 41)])
    record(b, [(iteration, 2.0) for iteration in range(1, 41)])
    asked = dict(budget=Budget(points=8))
    shown = presentation.curves([a, b], "acc", **asked)

    def reset(sessions, quantity, cursor, **options):
        update = presentation.curves_update(sessions, quantity, cursor, **options)
        fresh = presentation.curves(sessions, quantity, **options)
        assert update.reset and update.curves == fresh and (update.lines, update.bands) == ((), ())
        assert presentation.apply_update(shown, update) == fresh
        return fresh

    for not_a_cursor in (None, "", "not a cursor", "bm90IGpzb24=", "eyJxdWFudGl0eSI6MX0="):
        reset([a, b], "acc", not_a_cursor, **asked)
    record(a, [(1, 7.0)], tag="other")
    reset([a, b], "other", shown.cursor, **asked)                                   # another quantity
    reset([a, b], "acc", shown.cursor, iterations=IterationRange(1, 36), **asked)   # another range
    reset([a, b], "acc", shown.cursor, budget=Budget(points=16))                    # another bucket width
    reset([a], "acc", shown.cursor, **asked)                                        # other sessions
    reset([b, a], "acc", shown.cursor, **asked)

    record(a, [(iteration, 1.0) for iteration in range(41, 71)])                    # grown past the bucket width
    assert reset([a, b], "acc", shown.cursor, **asked).bucket_width == 64


def test_a_session_whose_events_are_another_file_now_is_read_again(tmp_path):
    a, elsewhere = session(tmp_path, "a"), session(tmp_path, "elsewhere")
    shown = presentation.curves([a], "acc")
    assert shown.lines[0].buckets == () and shown.notes == ("acc is written by no session",)
    record(a, [(1, 1.0), (2, 2.0)])                                                  # its events appear
    update = presentation.curves_update([a], "acc", shown.cursor)
    assert update.reset and [bucket.start for bucket in update.curves.lines[0].buckets] == [1, 2]

    record(elsewhere, [(5, 0.5)])
    (tmp_path / "elsewhere" / SESSION_EVENTS_FILE).replace(tmp_path / "a" / SESSION_EVENTS_FILE)   # e.g. fetched again
    replaced = presentation.curves_update([a], "acc", update.cursor)
    assert replaced.reset and [(bucket.start, bucket.mean) for bucket in replaced.curves.lines[0].buckets] == [(5, 0.5)]


def test_values_that_are_not_finite_are_left_out_and_counted(tmp_path):
    a, b = session(tmp_path, "a", "g"), session(tmp_path, "b", "g")
    record(a, [(1, 1.0), (2, math.nan), (3, math.inf), (4, 3.0)])
    record(b, [(1, 2.0), (2, 4.0)])
    shown = presentation.curves([a, b], "acc")
    line = shown.lines[0]
    assert (line.values, line.nonfinite) == (2, 2) and "a: 2 values not finite left out" in shown.notes
    not_a_number = line.buckets[1]
    assert (not_a_number.start, not_a_number.count, not_a_number.nonfinite) == (2, 0, 1)
    assert (not_a_number.mean, not_a_number.low, not_a_number.low_iteration, not_a_number.high) == (None, None, None, None)
    assert (not_a_number.first_value, not_a_number.first_value_iteration, not_a_number.last_value) == (None, 2, None)
    by_start = {bucket.start: bucket for bucket in shown.bands[0].buckets}
    assert sorted(by_start) == [1, 2, 4]                       # no member has a finite value at 3
    assert (by_start[2].seeds, by_start[2].missing, by_start[2].mean) == (1, 1, 4.0)

    record(a, [(5, 5.0), (6, -math.inf)])
    reduced = presentation.curves([a], "acc", budget=Budget(points=4))
    (bucket,) = reduced.lines[0].buckets
    assert (reduced.bucket_width, bucket.count, bucket.nonfinite, bucket.mean) == (8, 3, 3, 3.0)
    assert (bucket.first_value, bucket.last_value, bucket.last_value_iteration) == (1.0, None, 6)
    assert reduced.notes == ("a: 6 values shown as 1 buckets of 8 iterations", "a: 3 values not finite left out")


def test_a_value_recorded_again_replaces_the_earlier_one(tmp_path):
    a = session(tmp_path, "a")
    record(a, [(1, 1.0), (5, 5.0), (5, 5.5), (9, 9.0)])            # twice at 5 in one attempt: the later
    assert [(bucket.start, bucket.mean) for bucket in presentation.curves([a], "acc").lines[0].buckets] == [
        (1, 1.0), (5, 5.5), (9, 9.0)]
    record(a, [(3, 3.0), (5, 6.0)])                                  # a resume from before 3: never recorded, and 5 again
    line = presentation.curves([a], "acc").lines[0]
    assert [(bucket.start, bucket.mean) for bucket in line.buckets] == [(1, 1.0), (3, 3.0), (5, 6.0), (9, 9.0)]
    record(a, [(iteration, float(iteration)) for iteration in range(10, 2600)])      # more than one read of the store
    grown = presentation.curves([a], "acc", budget=Budget(points=4000)).lines[0]
    assert grown.values == 2594 and grown.buckets[-1].last_value == 2599.0


def test_curves_are_those_reporting_gives_when_nothing_is_reduced(tmp_path):
    def written(name, lr, seed, values):
        directory = tmp_path / name / "session_20261031_120000"
        directory.mkdir(parents=True)
        config = {"session_config": {"rng_seed": seed, "sessions_dir": str(tmp_path / name), "max_iterations": 10,
                                     "components_package": "my_project.components"},
                  "optimizer": {"optimizer": {"kind": "sgd", "kwargs": {"lr": lr}}}}
        (directory / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
        record(RecordedSession(name, str(directory)), values)

    written("a1", 0.5, 1, [(1, 4.0), (2, 2.0), (3, 1.0)])
    written("a2", 0.5, 2, [(1, 6.0), (2, 4.0)])
    written("b1", 0.1, 1, [(1, 5.0), (3, 2.0)])
    summary = summarize_sessions(discover_sessions(str(tmp_path)), ["acc"])
    shown = presentation.curves(Selection(directories=(str(tmp_path),)), "acc")
    theirs = session_curves(summary, ["acc"])
    lines = {line.session_id: line for line in shown.lines}
    for curve in theirs.sessions:
        assert [(bucket.start, bucket.last_value) for bucket in lines[curve.session_id].buckets] == \
            [(point.step, point.value) for point in curve.points]
        assert lines[curve.session_id].group == next(item.group for item in summary.sessions
                                                     if item.session_id == curve.session_id)
    bands = {band.group: band for band in shown.bands}
    assert len(theirs.bands) == len(bands) == 2
    for band in theirs.bands:
        assert [(bucket.start, bucket.seeds, bucket.missing, bucket.mean, bucket.deviation, bucket.low, bucket.high)
                for bucket in bands[band.group].buckets] == [
            (point.step, point.stats.n, point.stats.missing, pytest.approx(point.stats.mean),
             None if point.stats.std is None else pytest.approx(point.stats.std), point.stats.min, point.stats.max)
            for point in band.points]


def test_presentations_go_to_json_and_back(tmp_path):
    a, b = session(tmp_path, "a", "g"), session(tmp_path, "b", "g")
    record(a, [(1, 1.0), (2, math.nan), (3, 2.0)])
    record(b, [(1, 3.0)])
    shown = presentation.curves([a, b], "acc", iterations=IterationRange(1, 9))
    assert presentation.Curves.from_json(json.loads(json.dumps(shown.as_json()))) == shown
    record(a, [(4, 4.0)])
    for update in (presentation.curves_update([a, b], "acc", shown.cursor, iterations=IterationRange(1, 9)),
                   presentation.curves_update([a, b], "acc", None)):
        assert presentation.CurvesUpdate.from_json(json.loads(json.dumps(update.as_json()))) == update
    with pytest.raises(ValueError, match="not curves"):
        presentation.Curves.from_json({"quantity": "acc"})
    with pytest.raises(ValueError, match="not a curves update"):
        presentation.CurvesUpdate.from_json({"reset": True})


def test_what_cannot_be_presented_is_refused_with_why(tmp_path):
    a = session(tmp_path, "a")
    record(a, [(1, 1.0)])
    with pytest.raises(PresentationError, match="the same session is given twice: a"):
        presentation.curves([a, a], "acc")
    with pytest.raises(PresentationError, match="the same session directory is given twice"):
        presentation.curves([a, RecordedSession("again", a.session_dir)], "acc")
    with pytest.raises(PresentationError, match="name the quantity"):
        presentation.curves([a], "")
    for points in (3, True, 2.5):
        with pytest.raises(PresentationError, match="points is an integer of at least 4"):
            Budget(points=points)
    for bounds, why in (((0, None), "first iteration is an integer of at least 1"),
                        ((None, 1.5), "last iteration is an integer of at least 1"),
                        ((5, 2), "ends at or after its start; got 5 to 2")):
        with pytest.raises(PresentationError, match=why):
            IterationRange(*bounds)


def test_an_update_applies_only_to_the_curves_it_is_of(tmp_path):
    a, b = session(tmp_path, "a", "g"), session(tmp_path, "b", "h")
    record(a, [(1, 1.0)])
    record(b, [(1, 1.0)])
    of_a, of_b = presentation.curves([a], "acc"), presentation.curves([b], "acc")
    record(b, [(2, 2.0)])
    update = presentation.curves_update([b], "acc", of_b.cursor)
    with pytest.raises(ValueError, match="the update is of other curves: it changes b, h"):
        presentation.apply_update(of_a, update)
    with pytest.raises(ValueError, match="a reset holds the curves"):
        presentation.apply_update(of_a, presentation.CurvesUpdate(True, None, (), (), (), ""))


def test_an_event_that_cannot_be_read_is_said_and_stays_said(tmp_path):
    a = session(tmp_path, "a")
    with events.EventWriter(events.FileStore(f"{a.session_dir}/{SESSION_EVENTS_FILE}")) as writer:
        writer.emit(SessionMetrics(iteration=1, values={"acc": 1.0}))
        writer.emit(SessionMetrics(iteration=2, values={"acc": "high"}))
        writer.emit(SessionMetrics(iteration=3, values={"acc": 3.0}))
    path = tmp_path / "a" / SESSION_EVENTS_FILE
    lines = path.read_bytes().split(b"\n")
    lines[3] = lines[3][:10]                              # the third metrics event (after writer.opened), cut
    path.write_bytes(b"\n".join(lines))
    for _ in range(2):                                    # read, and read again from where it stopped
        shown = presentation.curves([a], "acc")
        assert [bucket.start for bucket in shown.lines[0].buckets] == [1]
        assert sum("a session.metrics event (seq 3) cannot be read" in note for note in shown.notes) == 1
        assert sum(note.startswith(f"a: {SESSION_EVENTS_FILE}: skipping the corrupt event") for note in shown.notes) == 1


def test_sessions_read_long_ago_are_forgotten_and_read_again(tmp_path, monkeypatch):
    monkeypatch.setattr("naavik.presentation.reading.REMEMBERED_VALUES", 3)
    a, b = session(tmp_path, "a"), session(tmp_path, "b")
    record(a, [(1, 1.0), (2, 2.0)])
    record(b, [(1, 3.0), (2, 4.0), (3, 5.0)])
    shown = presentation.curves([a], "acc")
    presentation.curves([b], "acc")                        # more than is remembered: a is forgotten
    record(a, [(3, 6.0)])
    update = presentation.curves_update([a], "acc", shown.cursor)
    assert not update.reset and [bucket.start for bucket in update.lines[0].buckets] == [3]
    assert presentation.apply_update(shown, update) == presentation.curves([a], "acc")
