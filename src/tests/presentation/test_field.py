"""Fields (`naavik.presentation.field`): values at coordinates, summarised. Entries merge in
any order and grouping; moments about different references are brought to one before they are
added; pushing forward is a matrix product; a lift makes a statistic one value of the next level."""

from __future__ import annotations

import math
import random
import statistics

import numpy as np
import pytest

from naavik.presentation import field as fields

ORDER = {"nan": 0, "-inf": 1, "number": 2, "inf": 3}


def value_order(value: float) -> tuple[int, float]:
    """The order equal stamps are told apart by: NaN < -inf < numbers < +inf."""
    if math.isnan(value):
        return ORDER["nan"], 0.0
    if math.isinf(value):
        return (ORDER["inf"] if value > 0 else ORDER["-inf"]), 0.0
    return ORDER["number"], value


def recorded(rows) -> fields.Field:
    """`rows`: (a, b, iteration, attempt, position, value), each one recorded value."""
    a, b, iteration, attempt, position, value = (list(column) for column in zip(*rows))
    return fields.Field({"a": np.array(a), "b": np.array(b), "iteration": np.array(iteration)},
                        fields.summaries_of_values(iteration, value, attempt=attempt, position=position))


def described(field: fields.Field) -> dict:
    """Every entry by its coordinates, as plain numbers: what the summary says."""
    mean, deviation = fields.mean(field.summaries), fields.sample_deviation(field.summaries)
    said = {}
    for index, summary in enumerate(field.summaries):
        key = tuple(field.coordinates[axis][index].item() for axis in field.axes)
        holds = summary["count"] > 0
        said[key] = {
            "count": int(summary["count"]), "nonfinite": int(summary["nonfinite"]),
            "mean": float(mean[index]) if holds else None,
            "deviation": float(deviation[index]) if summary["count"] > 1 else None,
            "low": (float(summary["low"]), int(summary["low_iteration"])) if holds else None,
            "high": (float(summary["high"]), int(summary["high_iteration"])) if holds else None,
            "first": (int(summary["first_iteration"]), int(summary["first_attempt"]), int(summary["first_position"]),
                      value_order(float(summary["first_value"]))),
            "last": (int(summary["last_iteration"]), int(summary["last_attempt"]), int(summary["last_position"]),
                     value_order(float(summary["last_value"]))),
        }
    return said


def expected(rows, key) -> dict:
    """The same, worked out value by value: `key(row)` says which entry a row is merged into."""
    groups: dict = {}
    for row in rows:
        groups.setdefault(key(row), []).append(row)
    said = {}
    for coordinates, members in groups.items():
        finite = [(row[5], row[2]) for row in members if math.isfinite(row[5])]
        stamped = [((row[2], row[3], row[4]), value_order(row[5])) for row in members]
        earliest, latest = min(stamp for stamp, _ in stamped), max(stamp for stamp, _ in stamped)
        said[coordinates] = {
            "count": len(finite), "nonfinite": len(members) - len(finite),
            "mean": statistics.fmean(value for value, _ in finite) if finite else None,
            "deviation": statistics.stdev(value for value, _ in finite) if len(finite) > 1 else None,
            "low": min(finite) if finite else None,
            "high": max(finite, key=lambda pair: (pair[0], -pair[1])) if finite else None,
            "first": earliest + (max(order for stamp, order in stamped if stamp == earliest),),
            "last": latest + (max(order for stamp, order in stamped if stamp == latest),),
        }
    return said


def assert_same(got: dict, want: dict) -> None:
    assert got.keys() == want.keys()
    for key in want:
        for name, value in want[key].items():
            if name in ("mean", "deviation") and value is not None:
                assert got[key][name] == pytest.approx(value, abs=1e-9), (key, name)
            else:
                assert got[key][name] == value, (key, name)


def random_rows(rng: random.Random, count: int = 60) -> list:
    """Values that are multiples of 1/64 (their sums are exact), a few not finite, stamps that repeat."""
    rows = []
    for position in range(count):
        value = rng.choice([math.nan, math.inf, -math.inf]) if rng.random() < 0.1 else rng.randrange(-640, 640) / 64
        rows.append((rng.choice("xyz"), rng.randrange(4), rng.randrange(1, 12), rng.randrange(1, 3),
                     rng.randrange(1, 8), value))
    return rows


def test_values_at_the_same_coordinates_are_merged_into_one_summary():
    field = fields.field_of_values({"session": ["s", "s", "s", "s", "t"]}, [1, 2, 3, 4, 9],
                                   [4.0, 1.0, math.nan, 1.0, 7.0], attempt=[1, 1, 1, 2, 1], position=[1, 2, 3, 4, 1],
                                   wall_time=[10.0, 20.0, 30.0, 40.0, 5.0])
    assert field.axes == ("session",) and len(field) == 2 and list(field.coordinates["session"]) == ["s", "t"]
    s, t = field.summaries
    assert (s["count"], s["nonfinite"]) == (3, 1)
    assert fields.mean(field.summaries)[0] == pytest.approx(2.0)
    assert fields.sample_deviation(field.summaries)[0] == pytest.approx(math.sqrt(3.0))
    assert (s["low"], s["low_iteration"]) == (1.0, 2)             # the earliest iteration the lowest was reached at
    assert (s["high"], s["high_iteration"]) == (4.0, 1)
    assert (s["first_iteration"], s["first_value"], s["first_wall_time"]) == (1, 4.0, 10.0)
    assert (s["last_iteration"], s["last_attempt"], s["last_position"], s["last_value"], s["last_wall_time"]) == \
        (4, 2, 4, 1.0, 40.0)
    assert t["count"] == 1 and math.isnan(fields.sample_deviation(field.summaries)[1])


def test_a_summary_without_a_finite_value_counts_what_it_left_out():
    field = fields.field_of_values({"session": ["s", "s"]}, [1, 2], [math.nan, math.inf])
    (summary,) = field.summaries
    assert (summary["count"], summary["nonfinite"]) == (0, 2)
    assert math.isnan(fields.mean(field.summaries)[0]) and math.isnan(fields.sample_deviation(field.summaries)[0])
    assert (summary["low"], summary["high"]) == (math.inf, -math.inf)
    assert summary["low_iteration"] == summary["high_iteration"] == fields.NO_ITERATION
    assert (summary["first_iteration"], summary["last_iteration"]) == (1, 2) and math.isinf(summary["last_value"])


def test_summaries_about_different_references_are_brought_to_one_before_they_are_added():
    """Each value is held about itself (sum and squares 0): adding those as they are would
    give a mean of 100 and no spread."""
    apart = fields.field_of_values({"session": ["a", "b"]}, [1, 1], [100.0, 200.0])
    assert list(apart.summaries["reference"]) == [100.0, 200.0] and list(apart.summaries["total"]) == [0.0, 0.0]
    together = fields.push_forward(apart, {"group": ["g", "g"]})
    assert fields.mean(together.summaries)[0] == 150.0
    assert fields.sample_deviation(together.summaries)[0] ** 2 == pytest.approx(5000.0)
    large = fields.field_of_values({"session": ["a"] * 4}, [1, 2, 3, 4], [1e8 + 1, 1e8 + 2, 1e8 + 3, 1e8 + 4])
    assert fields.sample_deviation(large.summaries)[0] == pytest.approx(statistics.stdev([1, 2, 3, 4]))


@pytest.mark.parametrize("seed", range(20))
def test_pushing_forward_merges_the_entries_that_land_together(seed):
    rows = random_rows(random.Random(seed))
    field = recorded(rows)
    onto_a = fields.push_forward(field, {"a": field.coordinates["a"]})
    assert_same(described(onto_a), expected(rows, lambda row: (row[0],)))
    onto_both = fields.push_forward(field, {"a": field.coordinates["a"], "b": field.coordinates["b"]})
    assert_same(described(onto_both), expected(rows, lambda row: (row[0], row[1])))
    everything = fields.push_forward(field, {})
    assert_same(described(everything), expected(rows, lambda row: ()))
    assert [tuple(key) for key in described(onto_both)] == sorted(described(onto_both))     # in coordinate order


@pytest.mark.parametrize("seed", range(20))
def test_merging_in_steps_or_in_another_order_gives_the_same(seed):
    rng = random.Random(seed)
    rows = random_rows(rng)
    field = recorded(rows)
    by_a = lambda each: {"a": each.coordinates["a"]}                                         # noqa: E731
    once = described(fields.push_forward(field, by_a(field)))
    # In two steps (drop the iteration, then b), and with the axes dropped the other way round.
    stepwise = fields.push_forward(field, {"a": field.coordinates["a"], "b": field.coordinates["b"]})
    assert_same(described(fields.push_forward(stepwise, by_a(stepwise))), once)
    other_way = fields.push_forward(field, {"a": field.coordinates["a"], "iteration": field.coordinates["iteration"]})
    assert_same(described(fields.push_forward(other_way, by_a(other_way))), once)
    # The rows in another order, and merged from two parts.
    shuffled = rows[:]
    rng.shuffle(shuffled)
    again = recorded(shuffled)
    assert_same(described(fields.push_forward(again, by_a(again))), once)
    first, second = recorded(rows[:25]), recorded(rows[25:])
    parts = fields.merge(fields.push_forward(first, by_a(first)), fields.push_forward(second, by_a(second)))
    assert_same(described(parts), once)


@pytest.mark.parametrize("seed", range(10))
def test_pushing_forward_is_a_matrix_product(seed):
    """For the counts and sums an ordinary 0/1 matrix; for the highest value the same matrix
    with max in place of + (and + in place of ×)."""
    rows = [row for row in random_rows(random.Random(seed)) if math.isfinite(row[5])]
    field = fields.push_forward(recorded(rows), {"a": [row[0] for row in rows], "b": [row[1] for row in rows]})
    onto = fields.push_forward(field, {"a": field.coordinates["a"]})
    lands = np.array([list(onto.coordinates["a"]).index(a) for a in field.coordinates["a"]])
    matrix = np.zeros((len(onto), len(field)))
    matrix[lands, np.arange(len(field))] = 1
    sums = fields.mean(field.summaries) * field.summaries["count"]
    assert np.array_equal(matrix @ field.summaries["count"], onto.summaries["count"])
    assert np.allclose(matrix @ sums, fields.mean(onto.summaries) * onto.summaries["count"])
    tropical = np.where(matrix == 1, 0.0, -np.inf)
    assert np.array_equal((tropical + field.summaries["high"][None, :]).max(axis=1), onto.summaries["high"])
    assert np.array_equal(-(tropical - field.summaries["low"][None, :]).max(axis=1), onto.summaries["low"])


@pytest.mark.parametrize("seed", range(10))
def test_restricting_first_or_after_pushing_forward_is_the_same(seed):
    rows = random_rows(random.Random(seed))
    field = recorded(rows)
    wanted = np.isin(field.coordinates["a"], ["x", "z"])
    onto = fields.push_forward(field, {"a": field.coordinates["a"]})
    after = fields.restrict(onto, np.isin(onto.coordinates["a"], ["x", "z"]))
    before = fields.restrict(field, wanted)
    assert_same(described(fields.push_forward(before, {"a": before.coordinates["a"]})), described(after))
    assert_same(described(fields.restrict(fields.restrict(field, wanted), field.coordinates["b"][wanted] > 1)),
                described(fields.restrict(field, wanted & (field.coordinates["b"] > 1))))


def test_a_lift_enters_each_entrys_statistic_as_one_value():
    """Ten zeros of seed A and one 10 of seed B: pooled, their mean is 10/11; with each seed's
    mean lifted, the seeds count once each."""
    recorded_values = fields.field_of_values({"seed": ["A"] * 10 + ["B"]}, list(range(1, 11)) + [5], [0.0] * 10 + [10.0])
    pooled = fields.push_forward(recorded_values, {})
    assert fields.mean(pooled.summaries)[0] == pytest.approx(10 / 11) and pooled.summaries["count"][0] == 11
    lifted = fields.lift(recorded_values, fields.mean(recorded_values.summaries))
    assert list(lifted.summaries["count"]) == [1, 1] and list(lifted.summaries["last_iteration"]) == [10, 5]
    across = fields.push_forward(lifted, {})
    assert (across.summaries["count"][0], fields.mean(across.summaries)[0]) == (2, 5.0)
    assert fields.sample_deviation(across.summaries)[0] == pytest.approx(math.sqrt(50.0))
    assert (across.summaries["low"][0], across.summaries["high"][0]) == (0.0, 10.0)
    # One seed alone has a spread of its values, but none across seeds.
    alone = fields.field_of_values({"seed": ["A"] * 3}, [1, 2, 3], [1.0, 2.0, 6.0])
    assert fields.sample_deviation(alone.summaries)[0] > 0
    assert math.isnan(fields.sample_deviation(fields.lift(alone, fields.mean(alone.summaries)).summaries)[0])


def test_a_lift_leaves_out_the_entries_its_statistic_is_not_defined_for():
    field = fields.field_of_values({"seed": ["A", "B"]}, [1, 1], [3.0, math.nan])
    lifted = fields.lift(field, fields.mean(field.summaries), defined=field.summaries["count"] > 0)
    assert list(lifted.coordinates["seed"]) == ["A"] and fields.mean(lifted.summaries)[0] == 3.0
    kept = fields.lift(field, field.summaries["last_value"])            # a value that is not finite stays, counted
    assert list(kept.summaries["nonfinite"]) == [0, 1]


def test_a_lift_before_or_after_a_merge_is_not_the_same():
    """Which is why an expression says where it lifts: the mean of the seeds' means is not the
    mean of all their values when they recorded unequally often."""
    values = fields.field_of_values({"seed": ["A", "A", "A", "B"]}, [1, 2, 3, 1], [0.0, 0.0, 0.0, 8.0])
    lifted_then_merged = fields.push_forward(fields.lift(values, fields.mean(values.summaries)), {})
    merged_then_lifted = fields.lift(fields.push_forward(values, {}), fields.mean(fields.push_forward(values, {}).summaries))
    assert fields.mean(lifted_then_merged.summaries)[0] == 4.0 and fields.mean(merged_then_lifted.summaries)[0] == 2.0


def test_equal_stamps_keep_the_larger_value():
    for values, larger in (([1.0, 2.0], 2.0), ([2.0, math.inf], math.inf), ([-math.inf, 0.0], 0.0),
                           ([math.nan, -math.inf], -math.inf)):
        for order in (values, values[::-1]):
            field = fields.field_of_values({"at": ["x", "x"]}, [7, 7], order, attempt=[1, 1], position=[3, 3])
            assert field.summaries["first_value"][0] == field.summaries["last_value"][0] == larger


def test_the_first_and_last_value_follow_the_iteration_then_the_attempt_then_the_position():
    field = fields.field_of_values({"at": ["x"] * 4}, [5, 5, 5, 2], [1.0, 2.0, 3.0, 9.0],
                                   attempt=[1, 2, 2, 3], position=[9, 1, 2, 1])
    (summary,) = field.summaries
    assert (summary["first_iteration"], summary["first_value"]) == (2, 9.0)
    assert (summary["last_attempt"], summary["last_position"], summary["last_value"]) == (2, 2, 3.0)


def test_two_fields_are_merged_where_their_coordinates_match():
    one = fields.field_of_values({"session": ["a", "b"]}, [1, 1], [1.0, 2.0])
    other = fields.field_of_values({"session": ["b", "c"]}, [2, 2], [4.0, 8.0])
    both = fields.merge(one, other)
    assert list(both.coordinates["session"]) == ["a", "b", "c"] and list(both.summaries["count"]) == [1, 2, 1]
    assert list(fields.mean(both.summaries)) == [1.0, 3.0, 8.0]
    with pytest.raises(ValueError, match="different axes"):
        fields.merge(one, fields.field_of_values({"seed": [1]}, [1], [1.0]))


def test_a_field_without_entries_stays_one():
    empty = fields.field_of_values({"session": []}, [], [])
    assert len(empty) == 0 and len(fields.push_forward(empty, {"group": []})) == 0
    assert len(fields.merge(empty, empty)) == 0 and len(fields.lift(empty, [])) == 0
    assert len(fields.restrict(fields.field_of_values({"session": ["a"]}, [1], [1.0]), [False])) == 0


def test_a_field_refuses_what_does_not_fit_its_entries():
    summaries = fields.summaries_of_values([1, 2], [1.0, 2.0])
    with pytest.raises(ValueError, match="'session' has 1 coordinates for 2 entries"):
        fields.Field({"session": np.array(["a"])}, summaries)
    with pytest.raises(TypeError, match="dtype SUMMARY"):
        fields.Field({"session": np.array(["a", "b"])}, np.zeros(2))
    field = fields.Field({"session": np.array(["a", "b"])}, summaries)
    with pytest.raises(ValueError, match="'group' has 1 coordinates for 2 entries"):
        fields.push_forward(field, {"group": ["g"]})
