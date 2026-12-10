"""Recorded tensors and tables (`presentation.recorded_value`, `compared_values`): read from the
files `data_recorder` wrote and given as a view draws them, within a budget."""

from __future__ import annotations

import base64
import json
import math

import numpy as np
import pytest

from naavik import events, presentation
from naavik.components.builtin.data_recording import SessionDataSaved
from naavik.presentation import Budget, PresentationError, RecordedSession
from naavik.session.session_events import SESSION_EVENTS_FILE


def saved(session_dir, name, iteration, value, view=None, kind=None) -> RecordedSession:
    """`value` (an array, or a CSV text) written as `data_recorder` writes it, with its event."""
    table = isinstance(value, str)
    path = f"data/{name}/{iteration}.{'csv' if table else 'npy'}"
    (session_dir / path).parent.mkdir(parents=True, exist_ok=True)
    if table:
        (session_dir / path).write_text(value, encoding="utf-8")
        header = value.splitlines()[0].split(",") if value else []
        described = dict(kind="table", shape=(max(len(value.splitlines()) - 1, 0), len(header)), columns=tuple(header))
    else:
        np.save(session_dir / path, value)
        described = dict(kind=kind or "tensor", shape=tuple(np.shape(value)), dtype=np.asarray(value).dtype.name)
    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
        writer.emit(SessionDataSaved(name=name, iteration=iteration, path=path, view=view, **described))
    return RecordedSession(session_dir.name, str(session_dir))


def test_a_tensor_opens_as_its_config_suggests_or_as_its_shape_does(tmp_path):
    a = saved(tmp_path, "scalar", 1, np.float32(2.5))
    saved(tmp_path, "vector", 1, np.arange(4.0))
    saved(tmp_path, "matrix", 1, np.arange(6.0).reshape(2, 3))
    saved(tmp_path, "picture", 1, np.zeros((3, 2, 2), np.uint8))
    saved(tmp_path, "stack", 1, np.zeros((5, 2, 2)))
    saved(tmp_path, "counted", 1, np.arange(6.0).reshape(2, 3), view="histogram")
    saved(tmp_path, "mistaken", 1, np.arange(4.0), view="image")
    opened = {name: presentation.recorded_value(a, name) for name in
              ("scalar", "vector", "matrix", "picture", "stack", "counted", "mistaken")}
    assert {name: value.view for name, value in opened.items()} == {
        "scalar": "table", "vector": "line", "matrix": "heatmap", "picture": "image", "stack": "heatmap",
        "counted": "histogram", "mistaken": "line"}
    assert opened["scalar"].views == ("histogram", "table") and opened["vector"].views == ("line", "histogram", "table")
    assert opened["matrix"].views == ("line", "heatmap", "image", "histogram", "scatter", "table")
    assert opened["stack"].views == ("line", "heatmap", "histogram")
    assert {quantity.name: quantity.views for quantity in presentation.quantities([a])}["picture"] == opened["picture"].views
    assert (opened["scalar"].table.columns, opened["scalar"].table.rows, opened["scalar"].dtype) == (("value",), ((2.5,),), "float32")
    assert opened["vector"].lines[0].x == (0.0, 1.0, 2.0, 3.0) and opened["vector"].lines[0].y == (0.0, 1.0, 2.0, 3.0)
    assert presentation.RecordedValue.from_json(json.loads(json.dumps(opened["matrix"].as_json()))) == opened["matrix"]
    assert presentation.RecordedValue.from_json(json.loads(json.dumps(opened["scalar"].as_json()))) == opened["scalar"]


def test_a_view_draws_the_trailing_axes_of_the_slice_the_leading_ones_are_fixed_at(tmp_path):
    cube = np.arange(24.0).reshape(2, 3, 4)
    a = saved(tmp_path, "cube", 5, cube)
    saved(tmp_path, "cube", 9, cube + 100)
    latest = presentation.recorded_value(a, "cube", view="heatmap", at=[1])
    assert (latest.iteration, latest.iterations, latest.at, latest.shape) == (9, (5, 9), (1,), (2, 3, 4))
    assert (latest.cells.rows, latest.cells.columns) == (3, 4) and latest.cells.values == tuple(cube[1].ravel() + 100)
    assert (latest.cells.low, latest.cells.high) == (112.0, 123.0)
    earlier = presentation.recorded_value(a, "cube", iteration=5, view="line", at=[0, 7])       # 7 is past the axis: its last
    assert earlier.at == (0, 2) and earlier.lines[0].y == tuple(cube[0, 2])
    assert presentation.recorded_value(a, "cube", iteration=5, view="heatmap").at == (0,)
    over = presentation.recorded_value(a, "cube", iteration=5, view="heatmap", over=(0.0, 50.0)).cells
    assert (over.low, over.high) == (0.0, 50.0)
    as_table = presentation.recorded_value(a, "cube", iteration=5, view="histogram", bins=3).histogram
    assert (as_table.edges, as_table.counts, as_table.nonfinite) == ((0.0, 23 / 3, 46 / 3, 23.0), (8, 8, 8), 0)


def test_a_long_line_keeps_its_extremes_and_a_large_grid_is_pooled(tmp_path):
    values = np.sin(np.arange(1000) / 7.0)
    values[[123, 777]] = [50.0, -50.0]
    a = saved(tmp_path, "signal", 1, values)
    shown = presentation.recorded_value(a, "signal", budget=Budget(points=40))
    (line,) = shown.lines
    assert len(line.x) <= 40 and 123.0 in line.x and 777.0 in line.x and (line.x[0], line.x[-1]) == (0.0, 999.0)
    assert max(line.y) == 50.0 and min(line.y) == -50.0
    assert shown.notes == (f"1000 values shown as {len(line.x)}: the first, lowest, highest and last of every 128",)

    grid = np.arange(36.0).reshape(6, 6)
    grid[0, 0], grid[5, 5] = math.nan, math.inf
    saved(tmp_path, "grid", 1, grid)
    pooled = presentation.recorded_value(a, "grid", budget=Budget(cells=9))
    assert (pooled.cells.rows, pooled.cells.columns) == (3, 3)
    assert pooled.cells.values[0] == pytest.approx((1 + 6 + 7) / 3) and pooled.cells.values[-1] == pytest.approx((28 + 29 + 34) / 3)
    assert pooled.notes == ("6 × 6 cells shown as 3 × 3: each the mean of a block of up to 2 × 2",)
    whole = presentation.recorded_value(a, "grid")
    assert whole.cells.values[0] is None and whole.cells.values[-1] is None and (whole.cells.low, whole.cells.high) == (1.0, 34.0)
    rows = presentation.recorded_value(a, "grid", view="table", budget=Budget(rows=2))
    assert (rows.table.columns, len(rows.table.rows), rows.table.total_rows) == (tuple("012345"), 2, 6)
    assert rows.table.rows[0][0] is None and rows.notes == ("the first 2 of 6 rows",)


def test_a_histogram_counts_what_is_finite_and_inside(tmp_path):
    a = saved(tmp_path, "values", 1, np.array([1.0, 2.0, 2.0, 5.0, math.nan, math.inf]))
    saved(tmp_path, "same", 1, np.array([3.0, 3.0]))
    saved(tmp_path, "none", 1, np.array([math.nan, math.nan]))
    counted = presentation.recorded_value(a, "values", view="histogram", bins=4).histogram
    assert (counted.edges, counted.counts, counted.nonfinite) == ((1.0, 2.0, 3.0, 4.0, 5.0), (1, 2, 0, 1), 2)
    within = presentation.recorded_value(a, "values", view="histogram", bins=2, over=(0.0, 2.0)).histogram
    assert (within.edges, within.counts, within.nonfinite) == ((0.0, 1.0, 2.0), (0, 3), 3)         # 5 is outside
    same = presentation.recorded_value(a, "same", view="histogram").histogram
    assert (same.edges, same.counts) == ((2.5, 3.5), (2,))
    none = presentation.recorded_value(a, "none", view="histogram").histogram
    assert (none.edges, none.counts, none.nonfinite) == ((), (), 2)
    assert presentation.recorded_value(a, "none", view="line").lines[0].y == (None, None)
    assert (presentation.recorded_value(a, "none", view="table").table.rows) == ((None,), (None,))


def test_an_image_is_its_pixels(tmp_path):
    def pixels(image):
        return np.frombuffer(base64.b64decode(image.rgba), np.uint8).reshape(image.height, image.width, 4)

    colour = np.zeros((3, 1, 2), np.uint8)
    colour[0, 0, 0], colour[1, 0, 1], colour[2, 0, 1] = 255, 128, 7
    a = saved(tmp_path, "colour", 1, colour)
    saved(tmp_path, "grey", 1, np.array([[0.0, 0.5], [1.0, math.nan]]))
    saved(tmp_path, "see_through", 1, np.stack([np.full((1, 1), value) for value in (1.0, 0.0, 0.0, 0.5)]))
    shown = presentation.recorded_value(a, "colour").image
    assert (shown.width, shown.height, shown.low, shown.high) == (2, 1, 0.0, 255.0)                # uint8 as it is
    assert pixels(shown).tolist() == [[[255, 0, 0, 255], [0, 128, 7, 255]]]
    grey = presentation.recorded_value(a, "grey", view="image").image
    assert (grey.low, grey.high) == (0.0, 1.0)
    assert pixels(grey)[..., 0].tolist() == [[0, 128], [255, 0]]                                   # not finite: black
    assert pixels(presentation.recorded_value(a, "grey", view="image", over=(0.0, 2.0)).image)[1, 0, 0] == 128
    assert pixels(presentation.recorded_value(a, "see_through").image).tolist() == [[[255, 0, 0, 128]]]


TABLE = "class,support,accuracy,note\na,10,0.5,ok\nb,12,0.75,\nc,9,nan,late\n"


def test_a_table_is_its_rows_its_columns_as_lines_or_a_column_counted(tmp_path):
    a = saved(tmp_path, "stats", 3, TABLE)
    opened = presentation.recorded_value(a, "stats")
    assert (opened.kind, opened.view, opened.views, opened.shape, opened.dtype) == (
        "table", "table", ("line", "histogram", "scatter", "table"), (3, 4), None)
    assert opened.columns == ("class", "support", "accuracy", "note") and opened.table.rows[1] == ("b", "12", "0.75", "")
    cut = presentation.recorded_value(a, "stats", budget=Budget(rows=2))
    assert (len(cut.table.rows), cut.table.total_rows, cut.notes) == (2, 3, ("the first 2 of 3 rows",))
    (by_row,) = presentation.recorded_value(a, "stats", view="line").lines                        # the first numeric column
    assert (by_row.name, by_row.x, by_row.y) == ("support", (0.0, 1.0, 2.0), (10.0, 12.0, 9.0))
    (across,) = presentation.recorded_value(a, "stats", view="line", across="support").lines       # the next, against it
    assert (across.name, across.x, across.y) == ("accuracy", (10.0, 12.0, 9.0), (0.5, 0.75, None))
    both = presentation.recorded_value(a, "stats", view="line", columns=["accuracy", "support"], budget=Budget(points=4))
    assert [line.name for line in both.lines] == ["accuracy", "support"] and both.notes == ()
    counted = presentation.recorded_value(a, "stats", view="histogram", columns=["accuracy"], bins=2).histogram
    assert (counted.edges, counted.counts, counted.nonfinite) == ((0.5, 0.625, 0.75), (1, 1), 1)
    assert presentation.recorded_value(a, "stats", view="histogram", bins=1).histogram.counts == (3,)
    saved(tmp_path, "long", 1, "x\n" + "\n".join(map(str, range(9))) + "\n")
    long = presentation.recorded_value(a, "long", view="line", budget=Budget(points=4))
    assert (long.lines[0].y, long.notes) == ((0.0, 1.0, 2.0, 3.0), ("the first 4 of 9 rows",))
    saved(tmp_path, "only_x", 1, "x\n1\n2\n")
    assert presentation.recorded_value(a, "only_x", view="line", across="x").lines[0].name == "x"


def test_what_cannot_be_read_or_drawn_is_refused_with_why(tmp_path):
    a = saved(tmp_path, "matrix", 1, np.arange(6.0).reshape(2, 3))
    saved(tmp_path, "names", 1, "name,kind\na,x\nb,y\n")
    saved(tmp_path, "uneven", 1, "a,b\n1,2\n3\n")
    saved(tmp_path, "complex", 1, np.array([1j]))
    saved(tmp_path, "empty", 1, "")
    with events.EventWriter(events.FileStore(tmp_path / SESSION_EVENTS_FILE)) as writer:
        writer.emit(SessionDataSaved(name="gone", iteration=1, path="data/gone/1.npy", kind="tensor", shape=(1,)))
        writer.emit(SessionDataSaved(name="outside", iteration=1, path="../elsewhere.npy", kind="tensor", shape=(1,)))
    for asked, why in (
            (dict(quantity="nothing"), "recorded no tensor or table named nothing \\(it recorded: complex, empty, gone"),
            (dict(quantity="matrix", iteration=7), "did not record matrix at iteration 7 \\(it did at: 1\\)"),
            (dict(quantity="matrix", view="pie"), "cannot be drawn as 'pie' \\(it can as: line, heatmap"),
            (dict(quantity="matrix", view="histogram", bins=0), "bins is an integer of at least 1"),
            (dict(quantity="names", view="line"), "names: no column of numbers to draw"),
            (dict(quantity="names", view="line", columns=["kind"]), "no column of numbers to draw among kind"),
            (dict(quantity="names", view="line", across="depth"), "has no column 'depth' \\(it has: name, kind\\)"),
            (dict(quantity="uneven"), "row 2 has 1 cells, the header 2"),
            (dict(quantity="complex"), "an array of complex128 is not presented"),
            (dict(quantity="gone"), "data/gone/1.npy cannot be read"),
            (dict(quantity="outside"), "leads outside the session directory")):
        with pytest.raises(PresentationError, match=why):
            presentation.recorded_value(a, **asked)
    assert presentation.recorded_value(a, "empty").table.total_rows == 0
    for cells, rows in ((0, 5), (5, 0)):
        with pytest.raises(PresentationError, match="is an integer of at least 1"):
            Budget(cells=cells, rows=rows)
    with pytest.raises(ValueError, match="not a recorded value"):
        presentation.RecordedValue.from_json({"quantity": "x"})


def test_a_session_elsewhere_is_read_through_the_function_it_is_given_with(tmp_path):
    here = saved(tmp_path, "matrix", 1, np.arange(4.0).reshape(2, 2))
    saved(tmp_path, "stats", 1, TABLE)
    asked = []

    def read_file(path):
        asked.append(path)
        return (tmp_path / path).read_bytes()

    elsewhere = RecordedSession("there", "/remote/session", store=events.FileStore(tmp_path / SESSION_EVENTS_FILE),
                                host="cluster", read_file=read_file)
    assert presentation.recorded_value(elsewhere, "matrix") == presentation.recorded_value(here, "matrix")
    assert presentation.recorded_value(elsewhere, "stats").table.total_rows == 3
    assert asked == ["data/matrix/1.npy", "data/stats/1.csv"]


def test_two_tensors_are_drawn_on_one_scale_with_their_difference(tmp_path):
    a = saved(tmp_path / "a", "weights", 1, np.array([[1.0, 2.0], [3.0, 4.0]]))
    saved(tmp_path / "a", "weights", 5, np.array([[1.0, 2.0], [3.0, math.nan]]))
    b = saved(tmp_path / "b", "weights", 5, np.array([[1.0, 0.0], [9.0, 4.0]]))
    saved(tmp_path / "b", "weights", 8, np.zeros((2, 2)))
    compared = presentation.compared_values(a, b, "weights")
    assert (compared.iteration, compared.iterations, compared.table, compared.notes) == (5, (5,), None, ())
    assert (compared.a.view, compared.a.views) == ("heatmap", ("line", "heatmap", "image", "histogram", "scatter"))
    assert (compared.a.cells.low, compared.a.cells.high) == (compared.b.cells.low, compared.b.cells.high) == (0.0, 9.0)
    assert compared.difference.cells.values == (0.0, 2.0, -6.0, None)
    assert (compared.difference.cells.low, compared.difference.cells.high) == (-6.0, 6.0)          # centred on 0
    summary = compared.summary
    assert (summary.elements, summary.differing, summary.nonfinite, summary.greatest, summary.mean) == (4, 2, 1, 6.0, 8 / 3)
    as_image = presentation.compared_values(a, b, "weights", view="image")
    assert (as_image.a.view, as_image.difference.view) == ("image", "heatmap")                     # its sign matters
    counted = presentation.compared_values(a, b, "weights", view="histogram", bins=3)
    assert counted.difference.histogram.edges == pytest.approx((-6.0, -10 / 3, -2 / 3, 2.0))       # its own range
    assert presentation.ValuesCompared.from_json(json.loads(json.dumps(compared.as_json()))) == compared

    saved(tmp_path / "b", "same", 1, np.ones(3))
    saved(tmp_path / "a", "same", 1, np.ones(3))
    equal = presentation.compared_values(a, b, "same")
    assert (equal.summary.differing, equal.summary.greatest, equal.difference.lines[0].y) == (0, 0.0, (0.0, 0.0, 0.0))
    saved(tmp_path / "a", "scalar", 1, np.float64(1.0))
    saved(tmp_path / "b", "scalar", 1, np.float64(3.0))
    assert presentation.compared_values(a, b, "scalar").a.view == "histogram"                      # not as a table
    saved(tmp_path / "a", "shaped", 1, np.ones(3))
    saved(tmp_path / "b", "shaped", 1, np.ones(4))
    unlike = presentation.compared_values(a, b, "shaped")
    assert (unlike.difference, unlike.summary, unlike.notes) == (None, None, ("their shapes differ: no difference is drawn",))


def test_two_tables_are_matched_row_by_row(tmp_path):
    a = saved(tmp_path / "a", "stats", 1, "class,support,accuracy,note,extra\na,10,0.5,ok,1\nb,12,0.75,,2\n")
    b = saved(tmp_path / "b", "stats", 1, "class,accuracy,support,note,other\nb,0.5,12,fine,1\nc,0.9,3,new,2\n")
    table = presentation.compared_values(a, b, "stats").table
    assert (table.key_column, table.columns, table.total_rows) == ("class", (("support", True), ("accuracy", True), ("note", False)), 3)
    assert (table.only_a, table.only_b) == (("extra",), ("other",))
    assert table.rows == (("a", ("10", "0.5", "ok"), (None, None, None), (None, None, None)),
                          ("b", ("12", "0.75", ""), ("12", "0.5", "fine"), (0.0, 0.25, None)),
                          ("c", (None, None, None), ("3", "0.9", "new"), (None, None, None)))
    saved(tmp_path / "a", "plain", 1, "x\n1\n2\n")
    saved(tmp_path / "b", "plain", 1, "x\n1\nnan\n")
    by_row = presentation.compared_values(a, b, "plain", budget=Budget(rows=5)).table
    assert (by_row.key_column, by_row.rows) == (None, (("0", ("1",), ("1",), (0.0,)), ("1", ("2",), ("nan",), (None,))))
    roundtrip = presentation.compared_values(a, b, "stats")
    assert presentation.ValuesCompared.from_json(json.loads(json.dumps(roundtrip.as_json()))) == roundtrip


def test_what_cannot_be_compared_is_refused_with_why(tmp_path):
    a = saved(tmp_path / "a", "weights", 1, np.ones((2, 2)))
    b = saved(tmp_path / "b", "weights", 2, np.ones((2, 2)))
    saved(tmp_path / "a", "mixed", 1, np.ones(2))
    saved(tmp_path / "b", "mixed", 1, "x\n1\n")
    saved(tmp_path / "b", "weights", 1, np.ones((2, 2)))
    for asked, why in ((dict(quantity="mixed"), "A's mixed is a tensor and B's a table"),
                       (dict(quantity="weights", iteration=2), "did not both record weights at iteration 2 \\(both did at: 1\\)"),
                       (dict(quantity="weights", view="table"), "cannot be compared as 'table'")):
        with pytest.raises(PresentationError, match=why):
            presentation.compared_values(a, b, **asked)
    saved(tmp_path / "a", "apart", 1, np.ones(2))
    saved(tmp_path / "b", "apart", 2, np.ones(2))
    with pytest.raises(PresentationError, match="they recorded apart at no iteration in common"):
        presentation.compared_values(a, b, "apart")
    with pytest.raises(ValueError, match="not compared values"):
        presentation.ValuesCompared.from_json({"quantity": "x"})
