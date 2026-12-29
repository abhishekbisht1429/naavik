"""The laws every implementation of the summary operators keeps (`naavik.summaries`): each is held
against a plain reading of the definition, and against the others, on random recorded values.

Values are multiples of 1/64 and weights small whole numbers, so sums are exact; statistics that
divide are compared to within rounding."""

from __future__ import annotations

import math
import random
import statistics

import numpy as np
import pytest
import torch

from naavik.summaries import NO_ITERATION, PARTS, SUMMARY_OPERATORS, SummaryOperators, summary_operators

EXACT = [name for name, _ in PARTS if name not in ("reference", "total", "squares", "first_wall_time", "last_wall_time")]


def implementations() -> list[tuple[str, dict]]:
    """Every implementation, and torch on a GPU too where there is one."""
    made = [(name, {}) for name in SUMMARY_OPERATORS]
    return made + ([("torch", {"device": "cuda"})] if torch.cuda.is_available() else [])


@pytest.fixture(params=implementations(), ids=lambda made: "-".join([made[0], *made[1].values()]))
def operators(request) -> SummaryOperators:
    name, options = request.param
    return summary_operators(name, **options)


def order_of(value: float) -> tuple:
    """NaN < -inf < numbers < +inf: what breaks a tie between equal stamps."""
    if math.isnan(value):
        return (0, 0.0)
    if math.isinf(value):
        return (1, 0.0) if value < 0 else (3, 0.0)
    return (2, value)


def defined(records) -> dict:
    """A summary of `records` -- (iteration, attempt, position, value, weight or None for a missing one)
    -- read straight off the definition."""
    finite = [r for r in records if math.isfinite(r[3])]
    counted = [r for r in finite if r[4] is not None]
    weight = sum(r[4] for r in counted)
    mean = sum(r[4] * r[3] for r in counted) / weight if counted else math.nan
    low = min((r[3] for r in finite), default=math.inf)
    high = max((r[3] for r in finite), default=-math.inf)
    first = min(records, key=lambda r: (r[0], r[1], r[2], tuple(-x for x in order_of(r[3]))))
    last = max(records, key=lambda r: (r[0], r[1], r[2], order_of(r[3])))
    spread = math.nan
    if len(counted) > 1:
        between = sum(r[4] * (r[3] - mean) ** 2 for r in counted)
        spread = math.sqrt(between / (weight * (len(counted) - 1) / len(counted)))
    return {
        "count": len(counted), "weight": float(weight), "nonfinite": len(records) - len(finite),
        "missing_weight": len(finite) - len(counted), "low": low, "high": high,
        "low_iteration": min((r[0] for r in finite if r[3] == low), default=NO_ITERATION),
        "high_iteration": min((r[0] for r in finite if r[3] == high), default=NO_ITERATION),
        "first_iteration": first[0], "first_attempt": first[1], "first_position": first[2], "first_value": first[3],
        "last_iteration": last[0], "last_attempt": last[1], "last_position": last[2], "last_value": last[3],
        "mean": mean, "sample_deviation": spread,
    }


def read(operators: SummaryOperators, summaries) -> list[dict]:
    """Each summary as what it says: its exact parts and its statistics."""
    parts = operators.parts(summaries)
    mean, deviation = operators.mean(summaries), operators.sample_deviation(summaries)
    return [{**{name: parts[name][entry].item() for name in EXACT}, "mean": float(mean[entry]),
             "sample_deviation": float(deviation[entry])} for entry in range(operators.size(summaries))]


def same(a: dict, b: dict) -> bool:
    def equal(x, y):
        if isinstance(x, float) and isinstance(y, float) and (math.isnan(x) or math.isnan(y)):
            return math.isnan(x) and math.isnan(y)
        return x == y
    return (a.keys() == b.keys() and all(equal(a[name], b[name]) for name in a if name not in ("mean", "sample_deviation"))
            and all(math.isclose(a[name], b[name], rel_tol=1e-9, abs_tol=1e-9) or equal(a[name], b[name])
                    for name in ("mean", "sample_deviation")))


def random_records(rng: random.Random, count: int, weighted: bool) -> list[tuple]:
    records = []
    for position in range(count):
        value = rng.choice([math.nan, math.inf, -math.inf]) if rng.random() < 0.08 else rng.randrange(-640, 640) / 64
        weight = 1 if not weighted else None if rng.random() < 0.1 else rng.choice([1, 2, 4, 8])
        records.append((rng.randrange(1, 12), rng.choice([1, 1, 2]), position, value, weight))
    return records


def made(operators: SummaryOperators, records, weighted: bool):
    """`records` as single-value summaries."""
    columns = list(zip(*records)) if records else [(), (), (), (), ()]
    weight = None if not weighted else [math.nan if w is None else w for w in columns[4]]
    return operators.of_values(columns[0], columns[3], attempt=columns[1], position=columns[2], weight=weight)


@pytest.mark.parametrize("weighted", [False, True])
def test_merging_single_values_gives_the_summary_the_definition_gives(operators, weighted):
    rng = random.Random(3)
    for _ in range(60):
        records = random_records(rng, rng.randrange(1, 40), weighted)
        groups = rng.randrange(1, 6)
        group = [rng.randrange(groups) for _ in records]
        merged = read(operators, operators.merged(made(operators, records, weighted), np.array(group), groups))
        for number in range(groups):
            members = [record for record, of in zip(records, group) if of == number]
            if members:
                assert same(merged[number], defined(members)), (number, members)
            else:                                       # a group no entry names: a summary of nothing
                assert (merged[number]["count"], merged[number]["nonfinite"], merged[number]["missing_weight"]) == (0, 0, 0)
                assert math.isnan(merged[number]["mean"]) and merged[number]["low"] == math.inf


def test_merging_in_steps_is_merging_at_once_and_a_summary_of_nothing_changes_nothing(operators):
    rng = random.Random(5)
    for _ in range(60):
        records = random_records(rng, rng.randrange(2, 40), weighted=True)
        fine = [rng.randrange(6) for _ in records]
        coarse = [rng.randrange(3) for _ in range(6)]                       # where each fine group goes
        single = made(operators, records, True)
        in_steps = operators.merged(operators.merged(single, np.array(fine), 6), np.array(coarse), 3)
        at_once = operators.merged(single, np.array([coarse[of] for of in fine]), 3)
        assert all(same(a, b) for a, b in zip(read(operators, in_steps), read(operators, at_once)))
        # In any order, and in two halves joined.
        order = list(range(len(records)))
        rng.shuffle(order)
        shuffled = operators.merged(operators.taken(single, np.array(order)), np.array([coarse[fine[i]] for i in order]), 3)
        assert all(same(a, b) for a, b in zip(read(operators, shuffled), read(operators, at_once)))
        half = len(records) // 2
        halves = operators.joined([operators.merged(operators.taken(single, np.arange(half)), np.array(fine[:half]), 6),
                                   operators.merged(operators.taken(single, np.arange(half, len(records))), np.array(fine[half:]), 6)])
        joined = operators.merged(halves, np.array([coarse[of] for of in range(6)] * 2), 3)
        assert all(same(a, b) for a, b in zip(read(operators, joined), read(operators, at_once)))


@pytest.mark.parametrize("weighted", [False, True])
def test_runs_of_consecutive_values_are_those_values_merged_run_by_run(operators, weighted):
    rng = random.Random(7)
    for _ in range(60):
        records = sorted(random_records(rng, rng.randrange(1, 40), weighted), key=lambda r: (r[0], r[1], r[2]))
        starts = sorted({0, *rng.sample(range(len(records)), k=min(len(records), rng.randrange(1, 5)))})
        run = np.repeat(np.arange(len(starts)), np.diff([*starts, len(records)]))
        columns = list(zip(*records))
        weight = None if not weighted else [math.nan if w is None else w for w in columns[4]]
        by_runs = operators.of_runs(columns[0], columns[3], starts, attempt=columns[1], position=columns[2],
                                    weight=weight, reference=rng.randrange(-64, 64) / 8)
        merged = operators.merged(made(operators, records, weighted), run, len(starts))
        assert all(same(a, b) for a, b in zip(read(operators, by_runs), read(operators, merged)))
    assert operators.size(operators.of_runs([], [], [])) == 0


def test_a_reference_per_run_or_entry_is_each_ones_own(operators):
    rng = random.Random(13)
    records = sorted(random_records(rng, 30, weighted=True), key=lambda r: (r[0], r[1], r[2]))
    columns = list(zip(*records))
    weight = [math.nan if w is None else w for w in columns[4]]
    starts = [0, 7, 8, 19]
    references = [rng.randrange(-64, 64) / 8 for _ in starts]
    together = operators.of_runs(columns[0], columns[3], starts, attempt=columns[1], position=columns[2],
                                 weight=weight, reference=references)
    for index, (low, high) in enumerate(zip(starts, [*starts[1:], len(records)])):
        alone = operators.of_runs(columns[0][low:high], columns[3][low:high], [0], attempt=columns[1][low:high],
                                  position=columns[2][low:high], weight=weight[low:high], reference=references[index])
        assert {name: float(part[0]) for name, part in operators.parts(alone).items()} == pytest.approx(
            {name: float(part[index]) for name, part in operators.parts(together).items()}, nan_ok=True)
    moved = operators.about(together, references[::-1])
    assert operators.parts(moved)["reference"].tolist() == references[::-1]
    assert all(same(a, b) for a, b in zip(read(operators, moved), read(operators, together)))


def test_what_a_summary_says_does_not_depend_on_what_its_moments_are_taken_about(operators):
    rng = random.Random(11)
    records = random_records(rng, 30, weighted=True)
    merged = operators.merged(made(operators, records, True), np.array([i % 4 for i in range(30)]), 4)
    moved = operators.about(merged, 123.5)
    assert all(same(a, b) for a, b in zip(read(operators, moved), read(operators, merged)))
    assert set(operators.parts(moved)["reference"].tolist()) == {123.5}
    # Summaries taken about different values are brought to one before they are added: {100} and {200}
    # are each "one value, nothing about its own reference", and together are not that.
    two = operators.merged(operators.of_values([1, 1], [100.0, 200.0]), np.array([0, 0]), 1)
    assert float(operators.mean(two)[0]) == 150.0
    assert math.isclose(float(operators.sample_deviation(two)[0]) ** 2, 5000.0)
    # About a reference near the values, a large mean costs no precision.
    values = [1e8 + step for step in (-1.0, 0.0, 1.0, 2.0)]
    near = operators.merged(operators.of_values([1, 2, 3, 4], values), np.zeros(4, np.int64), 1)
    assert math.isclose(float(operators.sample_deviation(near)[0]), statistics.stdev(values), rel_tol=1e-12)


def test_the_total_is_the_sum_of_the_counted_values_each_times_its_weight(operators):
    rng = random.Random(17)
    for weighted in (False, True):
        records = random_records(rng, 40, weighted)
        merged = operators.merged(made(operators, records, weighted), np.array([index % 4 for index in range(40)]), 4)
        for summaries in (merged, operators.about(merged, 123.5)):                  # whatever its moments are taken about
            totals = operators.total(summaries)
            for entry in range(4):
                counted = [r for index, r in enumerate(records) if index % 4 == entry and math.isfinite(r[3]) and r[4] is not None]
                assert math.isclose(float(totals[entry]), sum(r[4] * r[3] for r in counted), rel_tol=1e-9, abs_tol=1e-9)
    plain = operators.merged(operators.of_values([1, 2, 3], [1.0, 3.0, 8.0]), np.zeros(3, np.int64), 1)
    assert float(operators.total(plain)[0]) == 12.0
    none = operators.merged(operators.of_values([1, 2], [math.nan, math.inf]), np.zeros(2, np.int64), 1)
    assert math.isnan(float(operators.total(none)[0]))                              # no counted value: no sum


def test_a_weight_of_one_is_no_weight_and_a_missing_weight_is_left_out_and_counted(operators):
    rng = random.Random(13)
    records = random_records(rng, 40, weighted=False)
    columns = list(zip(*records))
    plain = operators.of_values(columns[0], columns[3], attempt=columns[1], position=columns[2])
    ones = operators.of_values(columns[0], columns[3], attempt=columns[1], position=columns[2], weight=np.ones(40))
    for name, _ in PARTS:
        assert np.array_equal(operators.parts(plain)[name], operators.parts(ones)[name], equal_nan=True), name
    # Batches of 4, 4 and 2 recorded by their means: weighted, the mean of the ten samples; unweighted, not.
    batches = [[1.0, 2.0, 3.0, 4.0], [5.0, 6.0, 7.0, 8.0], [9.0, 10.0]]
    means, sizes = [sum(batch) / len(batch) for batch in batches], [len(batch) for batch in batches]
    weighted = operators.merged(operators.of_values([1, 2, 3], means, weight=sizes), np.zeros(3, np.int64), 1)
    unweighted = operators.merged(operators.of_values([1, 2, 3], means), np.zeros(3, np.int64), 1)
    assert float(operators.mean(weighted)[0]) == 5.5 and float(operators.parts(weighted)["weight"][0]) == 10.0
    assert math.isclose(float(operators.mean(unweighted)[0]), (2.5 + 6.5 + 9.5) / 3)
    # A weight that is not a positive finite number is missing: the value is not counted, and it is said.
    for missing in (math.nan, 0.0, -1.0, math.inf):
        lone = read(operators, operators.of_values([1], [2.5], weight=[missing]))[0]
        assert (lone["count"], lone["weight"], lone["missing_weight"], lone["nonfinite"]) == (0, 0.0, 1, 0)
        assert math.isnan(lone["mean"]) and (lone["low"], lone["high"], lone["first_value"], lone["last_value"]) == (2.5,) * 4


def test_one_value_is_every_statistic_of_itself_with_no_spread(operators):
    (one,) = read(operators, operators.of_values([7], [2.25], attempt=[2], position=[5]))
    assert (one["mean"], one["low"], one["high"], one["first_value"], one["last_value"]) == (2.25,) * 5
    assert (one["count"], one["low_iteration"], one["high_iteration"], one["first_attempt"], one["last_position"]) == (1, 7, 7, 2, 5)
    assert math.isnan(one["sample_deviation"])
    (none,) = read(operators, operators.of_values([7], [math.nan]))
    assert (none["count"], none["nonfinite"], none["low"], none["high"], none["low_iteration"]) == (0, 1, math.inf, -math.inf, NO_ITERATION)
    assert math.isnan(none["mean"]) and math.isnan(none["last_value"])


def test_the_values_of_one_tensor_are_ranged_pooled_counted_levelled_and_differenced(operators):
    nan, inf = math.nan, math.inf
    values = np.array([[1.0, 2.0, nan, 4.0], [5.0, 6.0, 7.0, inf], [9.0, nan, 11.0, 12.0]])
    assert operators.finite_range(values) == (1.0, 12.0) and operators.finite_range([nan, inf]) is None
    assert operators.reference_for([nan, 3.5, 1.0]) == 3.5 and operators.reference_for([nan, -inf]) is None
    # Blocks of 2 x 2 (the last row a block of 1 x 2): the mean of each block's finite values.
    pooled = operators.block_means(values, 2)
    assert pooled.shape == (2, 2) and pooled.tolist() == [[3.5, 5.5], [9.0, 11.5]]
    assert math.isnan(operators.block_means(np.array([[nan, nan], [1.0, 3.0]]), 1)[0, 0])
    edges, counts, outside = operators.histogram(values, 3, 0.0, 12.0)
    assert (edges.tolist(), counts.tolist(), outside) == ([0.0, 4.0, 8.0, 12.0], [2, 4, 3], 3)   # 4 and 12 in the upper bins
    edges, counts, outside = operators.histogram([2.0, 2.0, 5.0, nan], 4, 2.0, 2.0)                # one value: one bin about it
    assert (edges.tolist(), counts.tolist(), outside) == ([1.5, 2.5], [2], 2)
    levels = operators.pixel_levels([[0.0, 0.5, 1.0], [2.0, -1.0, nan]], 0.0, 1.0)
    assert str(levels.dtype) == "uint8" and levels.tolist() == [[0, 128, 255], [255, 0, 0]]
    assert operators.pixel_levels([3.0, 3.0], 3.0, 3.0).tolist() == [0, 0]                         # no range to scale by
    apart = operators.difference([[1.0, 2.0], [nan, 4.0]], [[1.0, 0.5], [3.0, inf]])
    assert apart[0].tolist() == [0.0, 1.5] and math.isnan(apart[1][0]) and apart[1][1] == -inf
    assert operators.difference_size(apart) == {"elements": 4, "differing": 1, "nonfinite": 2, "greatest": 1.5, "mean": 0.75}
    assert operators.difference_size([nan]) == {"elements": 1, "differing": 0, "nonfinite": 1, "greatest": 0.0, "mean": 0.0}
    assert operators.distance([[3.0, nan], [0.0, 1.0]], [[0.0, 2.0], [4.0, 1.0]]) == 5.0   # 3 and 4 apart; the NaN left out
    assert operators.distance([1.5], [1.5]) == 0.0 and math.isnan(operators.distance([nan], [1.0]))


def test_distances_are_each_rows_distance(operators):
    nan, inf = math.nan, math.inf
    a = [[[3.0, nan], [0.0, 1.0]], [[1.5, 1.5], [1.5, 1.5]], [[nan, nan], [nan, nan]], [[inf, 2.0], [1.0, 1.0]]]
    b = [[[0.0, 2.0], [4.0, 1.0]], [[1.5, 1.5], [1.5, 1.5]], [[1.0, 1.0], [1.0, 1.0]], [[0.0, 0.0], [1.0, 1.0]]]
    found = operators.distances(a, b)
    one_by_one = [operators.distance(row_a, row_b) for row_a, row_b in zip(a, b)]
    assert found.shape == (4,) and found[:2].tolist() == one_by_one[:2] == [5.0, 0.0]
    assert math.isnan(found[2]) and math.isnan(one_by_one[2])                       # nothing finite in both
    assert found[3] == one_by_one[3] == 2.0                                          # the infinite entry left out
    assert operators.distances(np.empty((0, 3)), np.empty((0, 3))).shape == (0,)


def test_summaries_are_taken_joined_and_given_as_their_parts(operators):
    rng = random.Random(17)
    single = made(operators, random_records(rng, 12, weighted=True), True)
    assert operators.size(single) == 12 and operators.size(operators.joined([])) == 0
    kept = np.arange(12) % 3 == 0
    by_flag, by_index = operators.taken(single, kept), operators.taken(single, np.flatnonzero(kept))
    alike = lambda some, others: len(some) == len(others) and all(same(a, b) for a, b in zip(some, others))  # noqa: E731
    assert alike(read(operators, by_flag), read(operators, by_index))
    assert alike(read(operators, by_flag), [read(operators, single)[i] for i in (0, 3, 6, 9)])
    assert alike(read(operators, operators.joined([by_flag, by_flag])), read(operators, by_flag) * 2)
    parts = operators.parts(single)
    assert list(parts) == [name for name, _ in PARTS] and all(len(column) == 12 for column in parts.values())
    again = operators.of_parts({name: column.tolist() for name, column in parts.items()})   # as stored, or sent
    assert all(np.array_equal(operators.parts(again)[name], parts[name], equal_nan=True) for name in parts)
    operators.check(single)
    with pytest.raises(TypeError, match="summaries"):
        operators.check([1.0, 2.0])                                       # not summaries at all
    with pytest.raises(ValueError, match="missing: weight"):
        operators.of_parts({name: column for name, column in parts.items() if name != "weight"})
    with pytest.raises(ValueError, match="of one length"):
        operators.of_parts({**parts, "count": parts["count"][:3]})


def test_entries_equal_in_every_column_share_a_group_numbered_in_the_columns_order(operators):
    codes, representative = operators.groups_of([np.array(["b", "a", "b", "a"]), np.array([2, 1, 2, 3])], 4)
    assert codes.tolist() == [2, 0, 2, 1] and sorted(representative.tolist()) == [0, 1, 3]
    codes, representative = operators.groups_of([], 3)                   # no column: one group
    assert codes.tolist() == [0, 0, 0] and len(representative) == 1


def test_values_given_as_tensors_are_summarised_as_the_same_values_given_as_arrays(operators):
    rng = random.Random(19)
    records = random_records(rng, 25, weighted=False)
    columns = list(zip(*records))
    from_arrays = operators.of_values(columns[0], columns[3], attempt=columns[1], position=columns[2])
    from_tensors = operators.of_values(torch.tensor(columns[0]), torch.tensor(columns[3], dtype=torch.float32),
                                       attempt=torch.tensor(columns[1]), position=torch.tensor(columns[2]))
    # float32 holds these values (multiples of 1/64) exactly, so nothing but the type differs.
    for name, _ in PARTS:
        assert np.array_equal(operators.parts(from_arrays)[name], operators.parts(from_tensors)[name], equal_nan=True), name
    grid = torch.arange(12, dtype=torch.float32).reshape(3, 4)
    assert operators.block_means(grid, 2).tolist() == operators.block_means(grid.numpy(), 2).tolist()


def test_torch_summaries_are_on_the_device_asked_for_and_a_device_without_64_bits_is_refused():
    on_cpu = summary_operators("torch")
    made = on_cpu.merged(on_cpu.of_values([1, 2], [0.5, 1.5]), np.array([0, 0]), 1)
    assert {part.device.type for part in made.values()} == {"cpu"}
    assert {str(part.dtype) for part in made.values()} == {"torch.int64", "torch.float64"}
    if torch.cuda.is_available():
        on_gpu = summary_operators("torch", device="cuda")
        made = on_gpu.merged(on_gpu.of_values(torch.tensor([1, 2], device="cuda"), torch.tensor([0.5, 1.5], device="cuda")),
                             np.array([0, 0]), 1)
        assert {part.device.type for part in made.values()} == {"cuda"} and float(on_gpu.mean(made)[0]) == 1.0
    with pytest.raises(ValueError, match="64-bit numbers, which the mps device does not have"):
        summary_operators("torch", device="mps")
    with pytest.raises(TypeError, match="summaries are a tensor per part"):
        on_cpu.check(np.zeros(2))


def test_implementations_agree_on_the_same_recorded_values():
    rng = random.Random(23)
    records = sorted(random_records(rng, 200, weighted=True), key=lambda r: (r[0], r[1], r[2]))
    group = np.array([rng.randrange(7) for _ in records])
    said = {}
    for name in SUMMARY_OPERATORS:
        each = summary_operators(name)
        said[name] = read(each, each.merged(made(each, records, True), group, 7))
    first, *others = said.values()
    assert all(len(other) == len(first) and all(same(a, b) for a, b in zip(first, other)) for other in others)
    # A summary one implementation made is another's through its parts: stored, or sent.
    numpy_made, torch_made = summary_operators("numpy"), summary_operators("torch")
    stored = numpy_made.parts(numpy_made.merged(made(numpy_made, records, True), group, 7))
    carried = torch_made.merged(torch_made.of_parts(stored), np.zeros(7, np.int64), 1)
    at_once = numpy_made.merged(made(numpy_made, records, True), np.zeros(len(records), np.int64), 1)
    assert same(read(torch_made, carried)[0], read(numpy_made, at_once)[0])


def test_an_implementation_is_asked_for_by_its_name():
    assert SUMMARY_OPERATORS == ("numpy", "torch") and all(summary_operators(name).name == name for name in SUMMARY_OPERATORS)
    with pytest.raises(ValueError, match="'pandas' is not an implementation of the summary operators; there are: "):
        summary_operators("pandas")


def test_relative_distances_are_each_rows_distance_over_the_size_compared_with(operators):
    nan = math.nan
    a = [[3.0, nan], [1.5, 1.5], [nan, nan], [1.0, 2.0], [4.0, 0.0]]
    b = [[0.0, 4.0], [1.5, 1.5], [1.0, 1.0], [0.0, 0.0], [0.0, 3.0]]
    found = operators.relative_distances(a, b)
    # Row 0: only the first entry is finite in both: 3 apart, size 0 there. Row 4: 5 apart, size 3.
    assert math.isnan(found[0]) and found[1] == 0.0 and math.isnan(found[2]) and math.isnan(found[3])
    assert found[4] == pytest.approx(5.0 / 3.0)
    assert found.tolist()[4] == pytest.approx(operators.distances(a, b)[4] / 3.0)
    assert operators.relative_distances(np.empty((0, 3)), np.empty((0, 3))).shape == (0,)
