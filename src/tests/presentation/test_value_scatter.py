"""Recorded points drawn as a scatter (`presentation.recorded_value` with
view `scatter`): a tensor of N points of two or three coordinates, or a
table's two or three columns of numbers; coloured by a column or by a
quantity recorded with them; a crowd past the budget thinned evenly."""

from __future__ import annotations

import json

import numpy as np
import pytest

from naavik import presentation
from naavik.components.builtin import data_recording
from naavik.presentation import Budget, PresentationError
from naavik.quantities import QuantityDeclaration
from tests.presentation.test_value_grid_axes import declared
from tests.presentation.test_values import saved


def test_points_of_two_or_three_coordinates_can_be_a_scatter_and_nothing_else_can(tmp_path):
    session = saved(tmp_path, "flat", 1, np.arange(8.0).reshape(4, 2))
    for name, value in (("solid", np.arange(12.0).reshape(4, 3)), ("wide", np.zeros((4, 5))), ("cube", np.zeros((2, 2, 2))),
                        ("line", np.arange(3.0))):
        saved(tmp_path, name, 1, value)
    saved(tmp_path, "table", 1, "a,b\n1,2\n")
    saved(tmp_path, "narrow", 1, "a\n1\n")
    can = {name: "scatter" in presentation.recorded_value(session, name).views
           for name in ("flat", "solid", "wide", "cube", "line", "table", "narrow")}
    assert can == {"flat": True, "solid": True, "wide": False, "cube": False, "line": False, "table": True, "narrow": False}
    flat = presentation.recorded_value(session, "flat", view="scatter").scatter
    assert (flat.x_axis, flat.y_axis, flat.z_axis, flat.x, flat.y, flat.z, flat.recorded) == ("x", "y", None, (0.0, 2.0, 4.0, 6.0),
                                                                                             (1.0, 3.0, 5.0, 7.0), None, 4)
    solid = presentation.recorded_value(session, "solid", view="scatter")
    assert (solid.scatter.z_axis, solid.scatter.z) == ("z", (2.0, 5.0, 8.0, 11.0))
    assert presentation.RecordedValue.from_json(json.loads(json.dumps(solid.as_json()))) == solid
    with pytest.raises(PresentationError, match="cannot be drawn as 'scatter'"):
        presentation.recorded_value(session, "wide", view="scatter")


def test_a_tensors_coordinates_are_named_by_its_declared_labels(tmp_path):
    declared(tmp_path, embedding=QuantityDeclaration(axes=("token", "component"), labels={"component": ("pc1", "pc2")}))
    scatter = presentation.recorded_value(saved(tmp_path, "embedding", 1, np.ones((3, 2))), "embedding", view="scatter").scatter
    assert (scatter.x_axis, scatter.y_axis) == ("pc1", "pc2")


def test_a_tables_columns_are_the_coordinates_and_a_column_colours_them(tmp_path):
    session = saved(tmp_path, "points", 1, "name,loss,acc,class,depth\na,1,0.5,cat,1.5\nb,2,0.25,dog,2.5\nc,3,0.75,cat,nan\n")
    default = presentation.recorded_value(session, "points", view="scatter").scatter
    assert (default.x_axis, default.y_axis, default.x, default.colour_by) == ("loss", "acc", (1.0, 2.0, 3.0), None)
    three = presentation.recorded_value(session, "points", view="scatter", columns=["acc", "loss", "depth"]).scatter
    assert (three.z_axis, three.z) == ("depth", (1.5, 2.5, None))
    by_class = presentation.recorded_value(session, "points", view="scatter", colour_by="class").scatter
    assert (by_class.colour_by, by_class.labels, by_class.label_order, by_class.shades) == ("class", ("cat", "dog", "cat"), ("cat", "dog"), None)
    by_depth = presentation.recorded_value(session, "points", view="scatter", colour_by="depth").scatter
    assert (by_depth.labels, by_depth.shades) == (None, (1.5, 2.5, None))
    for wrong, said in (({"columns": ["loss"]}, "two or three columns of numbers; got loss"),
                        ({"columns": ["loss", "class"]}, "no column of numbers to draw among loss, class"),
                        ({"colour_by": "colour"}, "no column 'colour' to colour by")):
        with pytest.raises(PresentationError, match=said):
            presentation.recorded_value(session, "points", view="scatter", **wrong)
    with pytest.raises(PresentationError, match="only a scatter is coloured"):
        presentation.recorded_value(session, "points", view="table", colour_by="class")


def test_points_are_coloured_by_a_quantity_recorded_with_them(tmp_path):
    session = saved(tmp_path, "latent", 1, np.arange(8.0).reshape(4, 2))
    saved(tmp_path, "classes", 1, np.array([0, 1, 1, 2]))
    saved(tmp_path, "scores", 1, np.array([0.5, 0.25, np.nan, 1.0]))
    saved(tmp_path, "classes", 2, np.array([0, 1]))
    saved(tmp_path, "latent", 2, np.arange(8.0).reshape(4, 2))
    saved(tmp_path, "latent", 3, np.arange(8.0).reshape(4, 2))
    by_class = presentation.recorded_value(session, "latent", iteration=1, view="scatter", colour_by="classes").scatter
    assert (by_class.labels, by_class.label_order) == (("0", "1", "1", "2"), ("0", "1", "2"))
    by_score = presentation.recorded_value(session, "latent", iteration=1, view="scatter", colour_by="scores").scatter
    assert by_score.shades == (0.5, 0.25, None, 1.0)
    with pytest.raises(PresentationError, match=r"does not hold one value per point \(4\)"):
        presentation.recorded_value(session, "latent", iteration=2, view="scatter", colour_by="classes")
    with pytest.raises(PresentationError, match="did not record classes at iteration 3"):
        presentation.recorded_value(session, "latent", iteration=3, view="scatter", colour_by="classes")


def test_a_crowd_past_the_budget_is_thinned_evenly_its_colours_with_it(tmp_path):
    session = saved(tmp_path, "crowd", 1, np.stack([np.arange(100.0), np.zeros(100)], axis=1))
    saved(tmp_path, "kind", 1, np.arange(100) % 2)
    shown = presentation.recorded_value(session, "crowd", view="scatter", colour_by="kind", budget=Budget(scatter_points=10))
    assert (len(shown.scatter.x), shown.scatter.recorded, shown.scatter.x[0], shown.scatter.x[-1]) == (10, 100, 0.0, 99.0)
    assert shown.scatter.labels == tuple(str(int(x) % 2) for x in shown.scatter.x)
    assert shown.notes == ("100 points shown as 10, spread evenly",)
    with pytest.raises(PresentationError, match="scatter_points is an integer of at least 1"):
        Budget(scatter_points=0)


def test_two_sessions_points_are_compared_side_by_side_without_a_difference(tmp_path):
    for name in ("a", "b"):
        saved(tmp_path / name, "latent", 1, np.ones((3, 2)))
    session = lambda name: presentation.RecordedSession(name, str(tmp_path / name))  # noqa: E731
    compared = presentation.compared_values(session("a"), session("b"), "latent", view="scatter")
    assert (compared.a.scatter.x, compared.b.scatter.y, compared.difference) == ((1.0, 1.0, 1.0), (1.0, 1.0, 1.0), None)


def test_a_recorder_may_suggest_every_view_the_presentation_draws():
    assert set(data_recording.DATA_VIEWS) == set(presentation.VIEWS)
