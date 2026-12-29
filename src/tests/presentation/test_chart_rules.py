"""Which choices make a chart (`presentation.chart_fields`, `check_chart`; spec rules 14-19): any field in
any slot, in any order, as long as what is placed can still be a chart; and why not when it cannot."""

from __future__ import annotations

import json

import pytest

from naavik import presentation
from naavik.presentation import PLACE_ALONG_TRAINING as PLACE
from naavik.presentation import ChartField, ChartFields, ChartMeasure, ChartPick, PresentationError, Selection
from tests.presentation.test_analyses import analysed, per_layer  # noqa: F401

LR = "optimizer:optimizer.kwargs.lr"
FIELDS = ChartFields((
    ChartField(PLACE, "coordinate", "place", ordered=True),
    ChartField("lr", "coordinate", "setting", ordered=True, values=(0.1, 0.5)),
    ChartField("wd", "coordinate", "setting", ordered=True, values=(0.0, 1.0)),
    ChartField("optimizer", "coordinate", "setting", values=("sgd", "adam")),
    ChartField("layer", "coordinate", "entries", values=("fc1", "fc2"), axes=("layer",)),
    ChartField("head", "coordinate", "entries", values=("cls", "sep"), axes=("head",)),
    ChartField("acc", "measure", "value", fields=("mean", "sum", "min", "max", "last")),
    ChartField("loss", "measure", "value", fields=("mean", "sum", "min", "max", "last")),
    ChartField("norm", "measure", "entries", values=("fc1", "fc2"), axes=("layer",), fields=("mean", "sum", "min", "max", "last")),
    ChartField("attention", "measure", "entries", values=("cls", "sep"), axes=("head",), fields=("mean", "sum", "min", "max", "last")),
))


def at(**slots) -> dict:
    """Picks by slot: a string names a coordinate, a ChartMeasure is a measure."""
    return {slot: ChartPick(measure=pick) if isinstance(pick, ChartMeasure) else ChartPick(coordinate=pick)
            for slot, pick in slots.items()}


def check(**slots):
    return presentation.check_chart(FIELDS, at(**slots))


def offer(checked, field: str, slot: str, one_value: bool = False):
    (found,) = [each for each in checked.offers if (each.field, each.slot, each.one_value) == (field, slot, one_value)]
    return found


ACC, LOSS, NORM = ChartMeasure("acc"), ChartMeasure("loss"), ChartMeasure("norm")


@pytest.mark.parametrize(("slots", "form", "keep"), [
    (dict(x=PLACE, y=ACC), "lines", (PLACE,)),
    (dict(x=ACC, y=PLACE), "lines", (PLACE,)),                         # turned: the same chart
    (dict(y=ACC), "spread", ()),
    (dict(x=ACC, y=LOSS), "against", ()),
    (dict(x=ACC, y=LOSS, z=ChartMeasure("norm", entry="fc1")), "against", ()),
    (dict(x="optimizer", y=ACC), "categories", ("optimizer",)),
    (dict(x=ACC, y=PLACE, z=LOSS), "path", (PLACE,)),                  # training and two values, in any order
    (dict(x="lr", y="wd", colour=ACC), "grid", ("lr", "wd")),
    (dict(x="wd", y=ACC, z="lr"), "surface", ("wd", "lr")),
    (dict(x=PLACE, y="layer", colour=NORM), "grid", (PLACE, "layer")),
    (dict(x=PLACE, y=NORM, colour="layer"), "lines", (PLACE,)),        # a line per layer, coloured by it
    (dict(x=PLACE, y=ChartMeasure("norm", change="previous")), "lines", (PLACE,)),
])
def test_any_field_in_any_slot_makes_the_chart_its_fields_make(slots, form, keep):
    checked = check(**slots)
    assert (checked.complete, checked.form, checked.keep, checked.reason) == (True, form, keep, None)
    assert checked.measures == tuple(pick for slot in ("x", "y", "z", "colour") for pick in [slots.get(slot)]
                                     if isinstance(pick, ChartMeasure))


@pytest.mark.parametrize(("slots", "said"), [
    ({}, "place a measure or a coordinate"),
    (dict(x=PLACE), "place a measure"),
    (dict(x="lr", y="wd"), "place a measure"),
    (dict(x="lr", y="wd", colour=ACC, z=None), None),
    (dict(z=ACC), "fill across (x) and up (y) before deep (z)"),
    (dict(x="layer"), "place the measure whose entries the entry axis is, keeping its entries"),
])
def test_an_incomplete_choice_says_what_it_needs(slots, said):
    checked = check(**{slot: pick for slot, pick in slots.items() if pick is not None})
    assert checked.reason == said
    assert checked.complete is (said is None)


@pytest.mark.parametrize(("slots", "said"), [
    (dict(x=ACC, y=ACC), "acc is placed twice"),
    (dict(x="lr", y="wd", z="optimizer"), "rule 14: a chart keeps at most 2 coordinates"),
    (dict(x=ACC, y=LOSS, z=ChartMeasure("norm", entry="fc1"), colour=ChartMeasure("norm", entry="fc2")),
     "rule 14: a chart measures at most 3 values"),
    (dict(x=NORM, y=ChartMeasure("attention")), "rule 15: measures that keep their entries join only along the same axes"),
    (dict(x="head", y=NORM), "rule 15: head is not an axis of norm's entries"),
    (dict(x="lr", y=ACC, colour=PLACE), "rule 19: the place along training colours points only when"),
])
def test_what_can_make_no_chart_says_which_rule(slots, said):
    checked = check(**slots)
    assert not checked.complete and checked.reason.startswith(said)


def test_each_field_is_offered_where_it_can_still_make_a_chart_and_why_not_elsewhere():
    two_settings = check(x="lr", y="wd")
    assert offer(two_settings, "acc", "colour").fits and offer(two_settings, "acc", "z").fits
    assert offer(two_settings, "optimizer", "z").reason.startswith("rule 14")
    assert offer(two_settings, PLACE, "colour").reason.startswith("rule 19: the place along training colours")
    one_value = check(x=ACC)
    assert offer(one_value, PLACE, "y").fits and offer(one_value, "lr", "y").fits and offer(one_value, "loss", "y").fits
    assert offer(one_value, "acc", "y").fits                                       # moved from x
    with_norm = check(x=PLACE, y=NORM)
    assert offer(with_norm, "layer", "colour").fits and not offer(with_norm, "head", "colour").fits
    assert not offer(with_norm, "attention", "z").fits                             # its entries along other axes
    assert offer(with_norm, "attention", "z", one_value=True).fits                 # one entry: a path
    assert offer(check(x=NORM), "norm", "y", one_value=True).fits                  # another entry of it


def test_malformed_picks_are_refused():
    with pytest.raises(PresentationError, match="a chart's slots are x, y, z, colour"):
        presentation.check_chart(FIELDS, {"w": ChartPick(coordinate=PLACE)})
    with pytest.raises(PresentationError, match="no coordinate 'depth' is on offer"):
        presentation.check_chart(FIELDS, at(x="depth"))
    with pytest.raises(PresentationError, match="holds a coordinate or a measure, one of them"):
        presentation.check_chart(FIELDS, {"x": ChartPick()})


def test_the_fields_on_offer_are_what_the_analyses_measured_and_their_entries_axes(per_layer):
    found = presentation.chart_fields(presentation.analysis_quantities(Selection(directories=(str(per_layer),))))
    by_name = {(each.kind, each.name): each for each in found.fields}
    assert by_name[("coordinate", PLACE)].of == "place"
    assert (by_name[("coordinate", "layer")].of, by_name[("coordinate", "layer")].values) == ("entries", ("fc1", "fc2"))
    assert (by_name[("measure", "norm")].of, by_name[("measure", "norm")].axes) == ("entries", ("layer",))
    assert by_name[("measure", "norm")].fields == ("mean", "sum", "min", "max", "last")
    assert ChartFields.from_json(json.loads(json.dumps(found.as_json()))) == found


def test_the_settings_on_offer_are_those_the_analyses_differ_in_seeds_only_apart(analysed):
    grouped = presentation.chart_fields(presentation.analysis_quantities(Selection(directories=(str(analysed),))))
    names = [each.name for each in grouped.fields if each.kind == "coordinate"]
    assert names == [PLACE, LR]                                                     # seeds averaged, not offered
    apart = presentation.chart_fields(presentation.analysis_quantities(
        Selection(directories=(str(analysed),), seed_groups=False)))
    assert "session_config.rng_seed" in [each.name for each in apart.fields]


def test_what_the_check_asks_for_is_a_chart_of_the_analyses(analysed):
    selection = Selection(directories=(str(analysed),))
    fields = presentation.chart_fields(presentation.analysis_quantities(selection))
    checked = presentation.check_chart(fields, at(x=ChartMeasure("acc"), y=PLACE, colour=LR))
    assert (checked.form, checked.keep) == ("lines", (PLACE,))
    chart = presentation.analysis_chart(selection, checked.measures, checked.keep)
    assert [each.settings for each in chart.series] == [{LR: 0.1}, {LR: 0.5}]       # coloured by the series' setting
