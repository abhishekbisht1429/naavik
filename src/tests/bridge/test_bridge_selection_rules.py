"""A chosen subset of what a recipe varies, from the bridge: each
combination with the rules that decide it, how many experiments a mission
file's recipes make, and a session launched by itself with rules."""

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_analysis_of_a_session_file import (  # noqa: F401,E402 (fixture)
    RUN, analysis_of, experiments_of, trained)
from tests.bridge.test_bridge_launch import BASE, bridge  # noqa: F401,E402 (fixture)
from tests.bridge.test_bridge_launch_check import SETTINGS, api, asked, repository  # noqa: F401,E402 (fixture)
from tests.bridge.test_bridge_mission_files import SWEEP, sweep  # noqa: E402
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)

SEED, STEPS = "session_config.rng_seed", "session_config.max_iterations"
VARY = [{"path": SEED, "values": [1, 2, 3]}, {"path": STEPS, "values": [10, 20]}]
ONLY, SKIP = "select_only_with", "skip_combinations_with"


def combinations(api, rules=None, vary=VARY) -> dict:
    answer = api.post("/api/v1/vary-combinations", json={"vary": vary, "selection_rules": rules})
    assert answer.status_code == 200, answer.text
    return answer.json()


def test_each_combination_says_whether_it_runs_and_by_which_rules(api, repository):
    found = combinations(api, {ONLY: [{SEED: 1}, {STEPS: 20}], SKIP: [{SEED: 3}]})

    assert found["settings"] == [SEED, STEPS] and (found["total"], found["running"]) == (6, 3)
    assert found["problems"] == []
    assert [(each["values"], each["runs"], [(rule["list"], rule["index"]) for rule in each["rules"]])
            for each in found["combinations"]] == [
        ([1, 10], True, [(ONLY, 0)]), ([1, 20], True, [(ONLY, 0), (ONLY, 1)]),
        ([2, 10], False, []), ([2, 20], True, [(ONLY, 1)]),
        ([3, 10], False, [(SKIP, 0)]), ([3, 20], False, [(ONLY, 1), (SKIP, 0)])]
    every = combinations(api)
    assert (every["total"], every["running"], every["problems"]) == (6, 6, [])


def test_rules_that_do_not_fit_are_said_at_the_rule_and_the_combinations_still_listed(api, repository):
    found = combinations(api, {SKIP: [{SEED: 1}, {SEED: 9}]})
    (problem,) = found["problems"]
    assert problem["location"]["path"] == ["selection_rules", SKIP, 1] and "is never 9" in problem["message"]
    assert (found["total"], found["running"], len(found["combinations"])) == (6, 4, 6)
    # None chosen yet: each is there to choose, and a launch of it would be refused.
    none = combinations(api, {ONLY: []})
    assert none["running"] == 0 and len(none["combinations"]) == 6 and none["problems"]
    # A row with no setting picked yet is left out.
    assert combinations(api, vary=[*VARY, {"path": "", "values": []}])["settings"] == [SEED, STEPS]


def test_a_sweep_too_large_to_list_is_counted_whole(api, repository):
    vary = [{"path": f"session_config.at_{number}", "values": list(range(100))} for number in range(4)]
    found = combinations(api, {SKIP: [{"session_config.at_0": 7}]}, vary)
    assert (found["total"], found["running"]) == (100 ** 4, 99 * 100 ** 3)
    assert len(found["combinations"]) == 1000


def test_a_mission_file_says_how_many_experiments_each_recipe_makes(bridge):
    api, _ = bridge
    mission = sweep()
    (recipe,) = mission["jobs"]["run"]["recipes"]
    recipe.update(vary=VARY, overrides=[], selection_rules={SKIP: [{SEED: 2, STEPS: 10}]})
    mission["jobs"]["run"]["recipes"] += [
        {"name": "as-is"}, {**recipe, "name": "files", "config_files": [BASE, "configs/other.yaml"]},
        {"name": "analysis", "vary": VARY[:1], "from_mission": {"id": "sweep-20261118T090000Z-9e04101571a2"}}]
    assert api.post("/api/v1/mission-files", json={"path": SWEEP, "mission": mission}).status_code == 201

    made = api.get(f"/api/v1/mission-files/{SWEEP}").json()["recipe_experiments"]

    assert [(each["combinations"], each["combinations_run"], each["experiments"]) for each in made["run"]] == [
        (6, 5, 5), (1, 1, 1), (6, 5, 10), (3, 3, None)]
    assert api.get(f"/api/v1/mission-files/{BASE}").json()["recipe_experiments"] == {
        "run": [{"combinations": 1, "combinations_run": 1, "experiments": 1}]}


def test_a_draft_previews_the_experiments_its_rules_select_and_a_wrong_rule_is_located(bridge):
    api, _ = bridge
    mission = sweep()
    (recipe,) = mission["jobs"]["run"]["recipes"]
    recipe.update(vary=VARY, overrides=[], selection_rules={ONLY: [{SEED: 2}]})
    draft = {"path": SWEEP, "mission": mission, "host": "cluster"}
    shown = api.post("/api/v1/mission-files/preview", json=draft).json()
    assert [[entry["value"] for entry in each["variant"]] for each in shown["experiments"]] == [[2, 10], [2, 20]]

    recipe["selection_rules"] = {ONLY: [{SEED: 2}, {SEED: 4}]}
    refused = api.post("/api/v1/mission-files/preview", json=draft).json()
    (problem,) = [problem for problem in refused["problems"] if problem["kind"] == "invalid_value"]
    assert refused["experiments"] == []
    assert problem["location"]["path"] == ["jobs", "run", "recipes", 0, "selection_rules", ONLY, 1]


def test_an_analysis_runs_the_selected_combinations_of_each_checkpoint(trained):
    api, _, mission = trained
    request = {**analysis_of(api, mission, picks={RUN: [4, 8]}), "vary": [{"path": SEED, "values": [1, 2, 3]}],
               "selection_rules": {SKIP: [{SEED: 2}]}}
    checked = api.post("/api/v1/configs/check", json=request).json()
    assert checked["problems"] == [] and len(experiments_of(checked)) == 4, checked
    wrong = api.post("/api/v1/configs/check", json={**request, "selection_rules": {SKIP: [{SEED: 7}]}}).json()
    assert wrong["would_do"] == [] and "is never 7" in wrong["problems"][0]["message"]
    refused = api.post("/api/v1/configs/check", json={"mission_file": "missions/eval.yaml",
                                                      "selection_rules": {SKIP: [{SEED: 2}]}})
    assert refused.status_code == 422


def test_the_check_before_a_launch_leaves_out_what_the_rules_skip(api, repository):
    (repository / "session.yaml").write_text(SETTINGS)        # one process, on cuda
    devices = {"vary": [{"path": "session_config.device", "values": ["cpu", "cuda"]}]}
    every = asked(api, gpus=0, **devices).json()
    assert every["gpus_needed"] == 1 and "device is 'cuda'" in every["problems"][0]

    selected = asked(api, gpus=0, **devices, selection_rules={SKIP: [{"session_config.device": "cuda"}]}).json()

    assert (selected["gpus_needed"], selected["problems"]) == (0, [])
