"""What experiments' runs recorded beside their configs (`comparison.records`, `/comparisons/records`)."""

import pytest

pytest.importorskip("fastapi")

from naavik.comparison.records import CODE, COST, COUNT, ENVIRONMENT, HOURS, experiment_records  # noqa: E402
from tests.hpc.test_end_to_end import environment  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)
from tests.launcher.test_mission_runs import mission, registry  # noqa: F401,E402 (fixtures)


def experiments_of_mission(receipt):
    return [f"experiment:{receipt['batch_id']}/cpu/seeds/00{at}" for at in range(2)]


def test_each_experiments_records_say_its_code_environment_and_cost(mission):  # noqa: F811
    _, receipt = mission
    asked = experiments_of_mission(receipt)

    found = experiment_records(asked)

    assert found.experiments == tuple(asked) and found.attempts == (1, 1) and not found.not_here
    facts = {(fact.group, fact.name): fact for fact in found.facts}
    assert facts[(CODE, "commit")].values == (receipt["sha"],) * 2 and not facts[(CODE, "commit")].differs
    assert all(isinstance(value, str) and value for value in facts[(ENVIRONMENT, "python")].values)
    assert facts[(COST, "runs")].values == (1, 1)
    assert all(value is not None and value >= 0 for value in facts[(COST, "hours")].values)
    assert facts[(COST, "ended")].values == ("ok",) * 2
    # What adds up over experiments says what it counts; the rest is said, not added.
    assert (facts[(COST, "runs")].unit, facts[(COST, "hours")].unit, facts[(COST, "ended")].unit) == (COUNT, HOURS, None)
    assert facts[(CODE, "commit")].unit is None
    # The groups come in the order they are told: the code first, the cost last.
    groups = list(dict.fromkeys(fact.group for fact in found.facts))
    assert groups[0] == CODE and groups[-1] == COST


def test_an_experiment_with_no_record_says_nothing_and_a_launch_without_a_receipt_is_said(mission):  # noqa: F811
    _, receipt = mission
    none = f"experiment:{receipt['batch_id']}/cpu/seeds/007"
    away = "experiment:sweep-20261129T090000Z-0123456789ab/cpu/seeds/000"

    found = experiment_records([experiments_of_mission(receipt)[0], none, away])

    assert found.attempts == (1, 0, 0)
    assert all(fact.values[1] is None and fact.values[2] is None for fact in found.facts)
    assert any("sweep-20261129T090000Z-0123456789ab" in problem for problem in found.problems)


def test_the_bridge_gives_the_records_of_what_targets_name(mission, api):  # noqa: F811
    _, receipt = mission

    answered = api.get("/api/v1/comparisons/records", params={"target": [f"launch:{receipt['batch_id']}"]})

    assert answered.status_code == 200, answered.text
    found = answered.json()
    assert found["experiments"] == experiments_of_mission(receipt) and found["attempts"] == [1, 1]
    assert {fact["group"] for fact in found["facts"]} >= {"code", "environment", "cost"}
    commit = next(fact for fact in found["facts"] if (fact["group"], fact["name"]) == ("code", "commit"))
    assert commit["values"] == [receipt["sha"]] * 2 and commit["differs"] is False
