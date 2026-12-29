"""Which choices make a chart of the analyses (spec §12.5, rules 14-19): what
can be placed in which slot, decided once here so no client decides it.

`chart_fields` says every coordinate and measure on offer (from what the
analyses measured, `analysis_quantities`); `check_chart` takes what is
placed in which slot (`x`, `y`, `z`, `colour`) and says whether it is a
chart and of which form, what to ask `analysis_chart` for, and for every
field and slot whether placing it there (in place of what is there, or
moving it there) can still make one, and if not, by which rule. It reads
nothing: a client may ask it at every drag.

The forms (rule 19), by what is across, up and deep (positional) and what
colours:

- one measure and no coordinate: a **spread** of each analysis's value;
- 2-3 measures and no coordinate: **against** each other, a series' points
  joined along training;
- one coordinate and one measure: **lines** (an ordered coordinate) or
  **categories** (one only told apart);
- one coordinate and two measures: a 3-D **path**;
- two coordinates and a measure in colour: a **grid**; with the measure
  deep: a **surface**.

Colour may hold a measure, or a coordinate whose values then tell the
series apart.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from itertools import product

from naavik.presentation.analyses import PLACE_ALONG_TRAINING
from naavik.presentation.charts import CHANGES, MOST_KEPT, MOST_MEASURES
from naavik.presentation.presentations import (AnalysisQuantities, ChartCheck, ChartField, ChartFields, ChartMeasure,
                                               ChartOffer, ChartPick, PresentationError)

#: The slots of a chart: across, up, deep, and what colours its marks.
SLOTS = ("x", "y", "z", "colour")
POSITIONAL = ("x", "y", "z")
#: The positional slots a chart may fill: across or up alone, both, or all three.
FILLED = ({"x"}, {"y"}, {"x", "y"}, {"x", "y", "z"})
FORMS = ("spread", "against", "lines", "categories", "path", "grid", "surface")


def chart_fields(quantities: AnalysisQuantities) -> ChartFields:
    """Every coordinate and measure a chart of these analyses can place: the
    place along training; each setting they differ in, by the name their
    series give it (a training setting the analysis also has is `training
    <name>`; seeds, when grouped, are averaged over and not offered); each
    axis of some measure's entries; and each quantity they measured."""
    made = [ChartField(PLACE_ALONG_TRAINING, "coordinate", "place", ordered=True)]
    own = {each.name for each in quantities.settings if each.of == "analysis" and not each.seed}
    for each in quantities.settings:
        if each.seed:
            continue
        name = f"training {each.name}" if each.of == "training" and each.name in own else each.name
        made.append(ChartField(name, "coordinate", "setting", ordered=all(_number(value) for value in each.values),
                               values=tuple(each.values)))
    settings = {each.name for each in made}
    axes: dict[str, dict] = {}
    for quantity in quantities.quantities:
        for axis in quantity.axes:
            axes.setdefault(axis.name, {}).update(dict.fromkeys(axis.labels))
    made += [ChartField(name, "coordinate", "entries", values=tuple(labels), axes=(name,))
             for name, labels in axes.items() if name not in settings]
    made += [ChartField(quantity.name, "measure", "entries" if quantity.axes else "value", values=quantity.entries,
                        axes=tuple(axis.name for axis in quantity.axes), fields=quantity.fields,
                        combine=quantity.combine)
             for quantity in quantities.quantities if quantity.kind != "table"]     # a table has no value per analysis
    return ChartFields(tuple(made))


def check_chart(fields: ChartFields, placed: Mapping[str, ChartPick]) -> ChartCheck:
    """What `placed` (a pick per slot of `SLOTS`) makes: see the module."""
    by_name = {(each.kind, each.name): each for each in fields.fields}
    typed = {slot: _typed(by_name, slot, pick) for slot, pick in placed.items()}
    form, reason, _ = _verdict(typed, fields)
    offers = []
    for field in fields.fields:
        for one_value in ((False, True) if field.of == "entries" and field.kind == "measure" else (False,)):
            pick = _offered(field, one_value, placed)
            for slot in SLOTS:
                offered = _typed(by_name, slot, pick)
                moved = {other: each for other, each in typed.items() if other != slot and each.key != offered.key}
                moved[slot] = offered
                _, why, possible = _verdict(moved, fields)
                offers.append(ChartOffer(field.name, one_value, slot, possible, None if possible else why))
    ordered = [slot for slot in SLOTS if slot in typed]
    return ChartCheck(
        complete=form is not None, form=form,
        measures=tuple(typed[slot].measure for slot in ordered if typed[slot].measure is not None),
        keep=tuple(typed[slot].name for slot in POSITIONAL if slot in typed and typed[slot].kind == "coordinate"),
        reason=reason, offers=tuple(offers))


# -- a placed pick, typed -------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Typed:
    kind: str                       # coordinate | measure
    name: str
    #: What tells two picks apart: a coordinate's name, a measure's (`norm/fc1`, `norm: change ...`).
    key: str
    of: str
    ordered: bool
    #: A measure that keeps its entries: their axes; an entry coordinate: its axis.
    axes: tuple[str, ...]
    measure: ChartMeasure | None


def _typed(by_name, slot: str, pick: ChartPick) -> _Typed:
    if slot not in SLOTS:
        raise PresentationError(f"a chart's slots are {', '.join(SLOTS)}; got {slot!r}")
    if (pick.coordinate is None) == (pick.measure is None):
        raise PresentationError(f"{slot} holds a coordinate or a measure, one of them")
    if pick.coordinate is not None:
        field = by_name.get(("coordinate", pick.coordinate))
        if field is None:
            raise PresentationError(f"no coordinate {pick.coordinate!r} is on offer")
        return _Typed("coordinate", field.name, field.name, field.of, field.ordered, field.axes, None)
    measure = pick.measure
    field = by_name.get(("measure", measure.quantity))
    if field is None:
        raise PresentationError(f"no measure {measure.quantity!r} is on offer")
    if measure.change is not None and measure.change not in CHANGES:
        raise PresentationError(f"a change is measured from one of {', '.join(CHANGES)}; got {measure.change!r}")
    keeps = field.of == "entries" and measure.entry is None and measure.change is None
    return _Typed("measure", field.name, measure.name, "entries" if keeps else "value", False,
                  field.axes if keeps else (), measure)


def _offered(field: ChartField, one_value: bool, placed: Mapping[str, ChartPick]) -> ChartPick:
    """The pick that stands for offering `field`: a measure with entries as one value is one of its entries
    not placed yet."""
    if field.kind == "coordinate":
        return ChartPick(coordinate=field.name)
    if not one_value:
        return ChartPick(measure=ChartMeasure(field.name))
    taken = {pick.measure.entry for pick in placed.values() if pick.measure is not None and pick.measure.quantity == field.name}
    entry = next((label for label in field.values if label not in taken), field.values[0] if field.values else None)
    return ChartPick(measure=ChartMeasure(field.name, entry=entry))


# -- the verdict ----------------------------------------------------------------------------------------


def _verdict(typed: Mapping[str, _Typed], fields: ChartFields) -> tuple[str | None, str | None, bool]:
    """(the form when complete, why not, whether it can still be completed)."""
    broken = _broken(typed)
    if broken is not None:
        return None, broken, False
    positional = {slot: each for slot, each in typed.items() if slot in POSITIONAL}
    colour = typed.get("colour")
    form = _form(positional, colour)
    if form is not None:
        return form, None, True
    possible = _completable(typed, fields)
    return None, (_missing(typed) if possible else _impossible(typed)), possible


def _broken(typed: Mapping[str, _Typed]) -> str | None:
    """Why what is placed can make no chart whatever is added (rules 14, 15, 19); None: nothing yet."""
    keys = [each.key for each in typed.values()]
    twice = sorted({key for key in keys if keys.count(key) > 1})
    if twice:
        return f"{', '.join(twice)} is placed twice"
    positional = [each for slot, each in typed.items() if slot in POSITIONAL]
    if sum(each.kind == "coordinate" for each in positional) > MOST_KEPT:
        return f"rule 14: a chart keeps at most {MOST_KEPT} coordinates on its axes"
    if sum(each.kind == "measure" for each in typed.values()) > MOST_MEASURES:
        return f"rule 14: a chart measures at most {MOST_MEASURES} values"
    keeping = [each for each in typed.values() if each.of == "entries" and each.kind == "measure"]
    if any(each.axes != keeping[0].axes for each in keeping[1:]):
        return "rule 15: measures that keep their entries join only along the same axes; name one entry of one"
    for each in typed.values():
        if each.kind == "coordinate" and each.of == "entries" and keeping and each.name not in keeping[0].axes:
            return f"rule 15: {each.name} is not an axis of {keeping[0].name}'s entries"
    colour = typed.get("colour")
    if colour is not None and colour.of == "place" and any(each.kind == "coordinate" for each in positional):
        return "rule 19: the place along training colours points only when no coordinate is on an axis"
    return None


def _form(positional: Mapping[str, _Typed], colour: _Typed | None) -> str | None:
    """The form of rule 19 that what is placed is, or None."""
    if set(positional) not in FILLED:
        return None
    coordinates = [each for each in positional.values() if each.kind == "coordinate"]
    measures = [each for each in positional.values() if each.kind == "measure"]
    in_colour = colour is not None and colour.kind == "measure"
    told_apart = coordinates + ([colour] if colour is not None and colour.kind == "coordinate" else [])
    if any(each.of == "entries" for each in told_apart) and not any(
            each.of == "entries" and each.kind == "measure" for each in (*measures, *([colour] if in_colour else []))):
        return None                                        # an entry axis needs the measure whose entries it is
    if not coordinates:
        return None if not measures else "spread" if len(measures) == 1 else "against"
    if len(coordinates) == 1:
        if len(measures) == 1:
            return "lines" if coordinates[0].ordered else "categories"
        return "path" if len(measures) == 2 else None
    if not measures:
        return "grid" if in_colour else None
    return "surface" if len(measures) == 1 else None


def _completable(typed: Mapping[str, _Typed], fields: ChartFields) -> bool:
    """Whether fields still on offer can fill the slots left so that what is placed is a chart: every way to
    fill them with a coordinate or a measure, counted against what is left of each."""
    used = {each.key for each in typed.values()}
    keeping = [each for each in typed.values() if each.of == "entries" and each.kind == "measure"]
    entry_axes = {each.name for each in typed.values() if each.kind == "coordinate" and each.of == "entries"}
    coordinates_left = sum(1 for field in fields.fields if field.kind == "coordinate" and field.name not in used
                           and (field.of != "entries" or (keeping and field.name in keeping[0].axes)))
    measures_left = sum(1 if field.of == "value" else len(field.values) + 1 + len(CHANGES)
                        for field in fields.fields if field.kind == "measure") - sum(
        each.kind == "measure" for each in typed.values())
    # An entry axis placed without the measure it is an axis of: one must be added, keeping its entries.
    wanting = bool(entry_axes) and not keeping and not any(
        field.kind == "measure" and field.of == "entries" and entry_axes <= set(field.axes) for field in fields.fields)
    if wanting:
        return False
    must_add_keeping = bool(entry_axes) and not keeping
    filled = {slot for slot in POSITIONAL if slot in typed}
    stand_in = {"coordinate": _Typed("coordinate", "", "", "setting", False, (), None),
                "measure": _Typed("measure", "", "", "entries" if must_add_keeping else "value", False, (), None)}
    for target in FILLED:
        if not filled <= target:
            continue
        empty = sorted(target - filled)
        colour_ways = (None, "measure") if "colour" not in typed else ("kept",)
        for kinds in product(("coordinate", "measure"), repeat=len(empty)):
            for colour_way in colour_ways:
                added = list(kinds) + (["measure"] if colour_way == "measure" else [])
                if added.count("coordinate") > coordinates_left or added.count("measure") > measures_left:
                    continue
                if must_add_keeping and "measure" not in added:
                    continue
                positional = {slot: typed[slot] for slot in filled}
                positional.update({slot: stand_in[kind] for slot, kind in zip(empty, kinds)})
                colour = typed.get("colour") if colour_way == "kept" else (stand_in["measure"] if colour_way else None)
                if _form(positional, colour) is not None and not _too_many(positional, colour):
                    return True
    return False


def _too_many(positional: Mapping[str, _Typed], colour: _Typed | None) -> bool:
    measures = sum(each.kind == "measure" for each in positional.values()) + (colour is not None and colour.kind == "measure")
    return measures > MOST_MEASURES


def _missing(typed: Mapping[str, _Typed]) -> str:
    """What a placement that can still be a chart needs next."""
    positional = {slot: each for slot, each in typed.items() if slot in POSITIONAL}
    measures = [each for each in typed.values() if each.kind == "measure"]
    coordinates = [each for each in positional.values() if each.kind == "coordinate"]
    if not typed:
        return "place a measure or a coordinate"
    if "z" in positional and not {"x", "y"} <= set(positional):
        return "fill across (x) and up (y) before deep (z)"
    if any(each.of == "entries" for each in coordinates) and not any(each.of == "entries" for each in measures):
        return "place the measure whose entries the entry axis is, keeping its entries"
    if not measures:
        return "place a measure"
    if len(coordinates) == 2:
        return "place the measure in colour (a grid) or deep (a surface)"
    if coordinates and not any(each.kind == "measure" for each in positional.values()):
        return "place a measure on another axis"
    if not positional:
        return "place something across (x) or up (y)"
    return "place more"


def _impossible(typed: Mapping[str, _Typed]) -> str:
    """Why a placement can no longer be completed (rule 19)."""
    positional = {slot: each for slot, each in typed.items() if slot in POSITIONAL}
    coordinates = sum(each.kind == "coordinate" for each in positional.values())
    measures = sum(each.kind == "measure" for each in typed.values())
    return (f"rule 19: no chart has {coordinates} coordinate{'s' * (coordinates != 1)} on its axes and "
            f"{measures} measure{'s' * (measures != 1)}" + (" deep without across and up" if "z" in positional and
                                                            not {"x", "y"} <= set(positional) else ""))


def _number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


__all__ = ["FORMS", "SLOTS", "chart_fields", "check_chart"]
