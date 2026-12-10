"""A recorded tensor's grid says its axes as the recorder declared them
(`QuantityDeclaration.axes` and `labels`): a heatmap of layers by heads
says "layer" and "head", and the heads' names, instead of row and column."""

from __future__ import annotations

import json

import numpy as np

from naavik import events, presentation
from naavik.presentation import Budget
from naavik.quantities import QuantityDeclaration, SessionQuantitiesDeclared
from naavik.session.session_events import SESSION_EVENTS_FILE
from tests.presentation.test_values import saved


def declared(session_dir, **quantities: QuantityDeclaration) -> None:
    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
        writer.emit(SessionQuantitiesDeclared(quantities={name: each.as_json() for name, each in quantities.items()}))


def test_a_grid_is_named_and_labelled_as_its_axes_are_declared(tmp_path):
    declared(tmp_path, attention=QuantityDeclaration(axes=("step", "layer", "head"), labels={"head": ("q", "k", "v")}))
    session = saved(tmp_path, "attention", 1, np.arange(12.0).reshape(2, 2, 3))
    cells = presentation.recorded_value(session, "attention", at=(1,)).cells
    assert (cells.row_axis, cells.column_axis, cells.row_labels, cells.column_labels) == ("layer", "head", None, ("q", "k", "v"))
    assert cells.values == (6.0, 7.0, 8.0, 9.0, 10.0, 11.0)
    value = presentation.recorded_value(session, "attention")
    assert presentation.RecordedValue.from_json(json.loads(json.dumps(value.as_json()))) == value


def test_a_grid_is_said_by_index_where_nothing_or_something_else_is_declared(tmp_path):
    declared(tmp_path / "a", other=QuantityDeclaration(axes=("x",)))
    declared(tmp_path / "b", grid=QuantityDeclaration(axes=("only",)))                # fewer axes than the tensor has
    declared(tmp_path / "c", grid=QuantityDeclaration(axes=("layer", "head"), labels={"head": ("q", "k")}))   # labels too few
    for session_dir, expected in ((tmp_path / "a", ("row", "column", None)), (tmp_path / "b", ("row", "column", None)),
                                  (tmp_path / "c", ("layer", "head", None))):
        cells = presentation.recorded_value(saved(session_dir, "grid", 1, np.ones((2, 3))), "grid").cells
        assert (cells.row_axis, cells.column_axis, cells.column_labels) == expected
    # JSON written before grids said their axes still reads, by index.
    old = presentation.recorded_value(saved(tmp_path / "d", "grid", 1, np.ones((2, 3))), "grid").as_json()
    old["cells"] = {key: old["cells"][key] for key in ("rows", "columns", "values", "low", "high")}
    assert presentation.RecordedValue.from_json(old).cells.row_axis == "row"


def test_a_pooled_grid_keeps_its_axes_names_and_leaves_out_their_labels(tmp_path):
    declared(tmp_path, big=QuantityDeclaration(axes=("token", "feature"), labels={"feature": tuple(f"f{i}" for i in range(40))}))
    cells = presentation.recorded_value(saved(tmp_path, "big", 1, np.ones((40, 40))), "big", budget=Budget(cells=100)).cells
    assert (cells.rows, cells.row_axis, cells.column_axis, cells.column_labels) == (10, "token", "feature", None)


def test_two_sessions_compared_name_the_axes_they_both_declare(tmp_path):
    for name, labels in (("a", ("q", "k")), ("b", ("q", "k")), ("c", ("x", "y"))):
        declared(tmp_path / name, grid=QuantityDeclaration(axes=("layer", "head"), labels={"head": labels}))
        saved(tmp_path / name, "grid", 1, np.ones((2, 2)))
    session = lambda name: presentation.RecordedSession(name, str(tmp_path / name))  # noqa: E731
    same = presentation.compared_values(session("a"), session("b"), "grid")
    assert [shown.cells.column_labels for shown in (same.a, same.b, same.difference)] == [("q", "k")] * 3
    differ = presentation.compared_values(session("a"), session("c"), "grid")
    assert (differ.a.cells.row_axis, differ.a.cells.column_labels) == ("row", None)
