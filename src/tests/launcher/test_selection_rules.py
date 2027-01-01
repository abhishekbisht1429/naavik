"""A chosen subset of a recipe's `vary` combinations (`selection_rules`):
which run and how they are numbered, every rule that is refused, and the
rules kept when the mission file is saved and read again."""

from __future__ import annotations

import hashlib

import pytest
import yaml

from naavik import comparison
from naavik.comparison.plans import plans_compared
from naavik.config_files import read_yaml
from naavik.launcher.actions.missions import save_mission_file
from naavik.launcher.compile.compiler import recipe_sessions
from naavik.launcher.compile.render import plan_files
from naavik.launcher.config.schema import parse_mission_file
from naavik.launcher.errors import PlanError, ProblemKind
from tests.comparison.launches import launched
from tests.comparison.launches import session as comparison_session
from tests.hpc.batch_repo import TRAINING_CONFIG
from tests.launcher.test_config_files_axis import FILES, compile_mission, mission

LR, SEED = "optimizer:optimizer.kwargs.lr", "session_config.rng_seed"
RATES, SEEDS = [0.0001, 0.001, 0.01], [1, 2, 3]
VARY = [{"component": "optimizer", "path": "optimizer.kwargs.lr", "values": RATES},
        {"path": SEED, "values": SEEDS}]


def one_file(rules=None, vary=VARY, **recipe) -> dict:
    """A mission of one recipe (`heads` of the job `arch`) over one session file."""
    made = mission(vary=vary, **recipe)
    (held,) = made["jobs"]["arch"]["recipes"]
    if "config_files" not in recipe:
        del held["config_files"]
    if rules is not None:
        held["selection_rules"] = rules
    return made


def ran(tasks) -> list[tuple]:
    """Each experiment's learning rate and seed, as its config has them."""
    sessions = [task.config["sessions"][0] for task in tasks]
    return [(each["resources"]["optimizer"]["optimizer"]["kwargs"]["lr"], each["session_config"]["rng_seed"])
            for each in sessions]


@pytest.mark.parametrize("rules, runs", [
    (None, [(lr, seed) for lr in RATES for seed in SEEDS]),
    # What matches at least one of the rules to select.
    ({"select_only_with": [{LR: 0.001}, {SEED: 2}]},
     [(0.0001, 2), (0.001, 1), (0.001, 2), (0.001, 3), (0.01, 2)]),
    # A rule of two settings matches the combinations that have both.
    ({"select_only_with": [{LR: 0.01, SEED: 3}, {SEED: 1, LR: 0.0001}]}, [(0.0001, 1), (0.01, 3)]),
    # All but what matches any of the rules to skip.
    ({"skip_combinations_with": [{LR: 0.01}, {LR: 0.0001, SEED: 2}]},
     [(0.0001, 1), (0.0001, 3), (0.001, 1), (0.001, 2), (0.001, 3)]),
    # Both: selected first, then skipped.
    ({"select_only_with": [{LR: 0.001}, {SEED: 2}], "skip_combinations_with": [{LR: 0.01, SEED: 2}]},
     [(0.0001, 2), (0.001, 1), (0.001, 2), (0.001, 3)]),
])
def test_the_rules_select_the_combinations_that_run_numbered_with_no_gaps(tmp_path, rules, runs):
    tasks = compile_mission(tmp_path, one_file(rules)).plan.tasks

    assert ran(tasks) == runs
    assert [task.name for task in tasks] == [f"arch/heads/{number:03d}" for number in range(len(runs))]
    assert [task.array_index for task in tasks] == list(range(len(runs)))
    assert [tuple(entry["value"] for entry in task.variant) for task in tasks] == runs


def test_the_same_combinations_run_of_every_session_file(tmp_path):
    tasks = compile_mission(tmp_path, one_file({"select_only_with": [{LR: 0.001, SEED: 1}, {LR: 0.01, SEED: 2}]},
                                               config_files=FILES)).plan.tasks

    assert ran(tasks) == [(0.001, 1), (0.01, 2)] * 2
    assert [task.config_file for task in tasks] == [FILES[0]] * 2 + [FILES[1]] * 2
    assert [task.name for task in tasks] == [f"arch/heads/{number:03d}" for number in range(4)]


def test_the_same_combinations_run_of_every_checkpoint(tmp_path):
    from tests.launcher.test_from_mission import compile_with
    from tests.launcher.test_from_mission import mission as analysis

    made = analysis(vary=[{"component": "test_set", "path": "batch_size", "values": [32, 64, 128]}],
                    selection_rules={"skip_combinations_with": [{"test_set:batch_size": 64}]})
    made["jobs"]["eval"]["recipes"][0]["from_mission"]["experiments"] = ["short/*"]
    tasks = compile_with(tmp_path, made).plan.tasks

    assert [(task.source["experiment"], task.config["sessions"][0]["test_set"]["batch_size"]) for task in tasks] == [
        ("short/base/000", 32), ("short/base/000", 128), ("short/base/001", 32), ("short/base/001", 128)]


def test_what_is_checked_before_a_launch_is_what_runs():
    (group,) = parse_mission_file(one_file({"skip_combinations_with": [{SEED: 2}, {LR: 0.01}]}), "m.yaml").groups
    (recipe,) = group.experiments

    checked = recipe_sessions(TRAINING_CONFIG["sessions"][0], recipe.overrides, recipe.matrix, recipe.selection_rules)

    assert [(each["resources"]["optimizer"]["optimizer"]["kwargs"]["lr"], each["session_config"]["rng_seed"])
            for each in checked] == [(0.0001, 1), (0.0001, 3), (0.001, 1), (0.001, 3)]


def test_values_match_by_their_type_and_a_setting_is_written_as_an_override_writes_it(tmp_path):
    vary = [{"component": "fine_tuned_model", "path": ["head", "a.b"], "values": [1, 1.0, True, "1", None, [1], [1.0]]}]

    def kept(value):
        rules = {"select_only_with": [{"fine_tuned_model:head[a.b]": value}]}
        (group,) = parse_mission_file(one_file(rules, vary), "m.yaml").groups
        (recipe,) = group.experiments
        return [repr(each["fine_tuned_model"]["head"]["a.b"]) for each in recipe_sessions(
            TRAINING_CONFIG["sessions"][0], (), recipe.matrix, recipe.selection_rules)]

    for value in vary[0]["values"]:
        assert kept(value) == [repr(value)]


SKIP, ONLY = "skip_combinations_with", "select_only_with"


@pytest.mark.parametrize("rules, at, message", [
    ({SKIP: [{"optimizer:optimizer.kwargs.beta": 1}]}, (SKIP, 0),
     f"optimizer:optimizer.kwargs.beta is not a setting this recipe varies (it varies: {LR}, {SEED})"),
    # The same path of no component is another setting.
    ({SKIP: [{"optimizer.kwargs.lr": 0.01}]}, (SKIP, 0), "optimizer.kwargs.lr is not a setting this recipe varies"),
    ({ONLY: [{LR: 0.01}, {LR: 0.02}]}, (ONLY, 1), f"{LR} is never 0.02 (vary has: 0.0001, 0.001, 0.01)"),
    ({SKIP: [{SEED: 1.0}]}, (SKIP, 0), f"{SEED} is never 1.0 (vary has: 1, 2, 3)"),
    ({SKIP: [{SEED: True}]}, (SKIP, 0), f"{SEED} is never true (vary has: 1, 2, 3)"),
    ({SKIP: [{SEED: [1, 2]}]}, (SKIP, 0), "a rule takes one value per setting: write a rule for each value"),
    ({SKIP: [{SEED: 1, f" {SEED}": 1}]}, (SKIP, 0), "is named twice"),
    ({SKIP: [{3: 1}]}, (SKIP, 0), "3 is not a setting; write component:path or path"),
    ({SKIP: [{}]}, (SKIP, 0), "must name at least one setting and its value"),
    ({SKIP: [LR]}, (SKIP, 0), "must name at least one setting and its value"),
    ({SKIP: []}, (SKIP,), "must be a non-empty list of rules"),
    ({ONLY: None}, (ONLY,), "must be a non-empty list of rules"),
    ({}, (), "must be a mapping with select_only_with, skip_combinations_with or both"),
    ([{SEED: 1}], (), "must be a mapping with select_only_with, skip_combinations_with or both"),
    ({"skip": [{SEED: 1}]}, ("skip",), "unknown field (allowed: select_only_with, skip_combinations_with)"),
    ({ONLY: [{SEED: 1}], SKIP: [{LR: 0.01}, {SEED: 2}]}, (SKIP, 1),
     "drops nothing: select_only_with keeps no combination it matches"),
    ({SKIP: [{SEED: 1}, {SEED: 2}, {SEED: 3}]}, (), "leaves no combination to run"),
])
def test_a_rule_that_cannot_mean_what_it_says_is_refused_by_name(rules, at, message):
    with pytest.raises(PlanError) as refused:
        parse_mission_file(one_file(rules), "m.yaml")

    (problem,) = refused.value.located
    assert message in problem.message
    assert problem.message.startswith("m.yaml.jobs.arch.recipes[0].selection_rules")
    assert problem.location.as_json()["path"] == ["jobs", "arch", "recipes", 0, "selection_rules", *at]
    assert problem.kind in (ProblemKind.INVALID_VALUE, ProblemKind.UNKNOWN_KEY)


def test_a_recipe_that_varies_nothing_takes_no_rule():
    with pytest.raises(PlanError, match=r"is not a setting this recipe varies \(it varies none\)"):
        parse_mission_file(one_file({SKIP: [{SEED: 1}]}, vary=[]), "m.yaml")
    made = one_file()
    made["jobs"]["arch"]["recipes"][0]["selection_rules"] = None
    with pytest.raises(PlanError, match="selection_rules must be a mapping"):
        parse_mission_file(made, "m.yaml")


def test_a_vary_row_that_cannot_be_read_is_what_is_said(tmp_path):
    vary = [VARY[0], {"path": SEED, "values": []}]
    with pytest.raises(PlanError) as refused:
        parse_mission_file(one_file({SKIP: [{SEED: 1}]}, vary), "m.yaml")
    (problem,) = refused.value.problems
    assert problem.endswith("vary[1].values must be a non-empty list")


def test_the_rules_are_saved_and_read_again_as_written(tmp_path):
    rules = {ONLY: [{LR: 0.001}, {SEED: 2}], SKIP: [{LR: 0.001, SEED: 3}]}
    made = one_file(rules)

    first = save_mission_file(tmp_path, "m.yaml", made, expected_sha256=None)
    saved = read_yaml((tmp_path / "m.yaml").read_bytes())

    assert saved == made
    assert parse_mission_file(saved, "m.yaml").groups == parse_mission_file(made, "m.yaml").groups
    del made["jobs"]["arch"]["recipes"][0]["selection_rules"][SKIP]
    save_mission_file(tmp_path, "m.yaml", made, expected_sha256=first)
    assert read_yaml((tmp_path / "m.yaml").read_bytes()) == made
    compiled = compile_mission(tmp_path, one_file(rules))
    kept = yaml.safe_load(plan_files(compiled.plan, compiled.manifest.raw)["mission.yaml"])
    assert kept["jobs"]["arch"]["recipes"][0]["selection_rules"] == rules


DECAY = "optimizer:optimizer.kwargs.weight_decay"


@pytest.mark.parametrize("values, rule", [
    ([1, 2], 2),            # unchanged: the file's 1.0 and 2.0 stay, and the new rule says 2.0
    ([1, 2, 3], 1),         # written anew, as the browser has them: so is the rule that was there
])
def test_a_mission_a_browser_edited_keeps_each_rules_number_as_its_row_has_it(tmp_path, values, rule):
    # A browser has one kind of number: it reads 1.0 and gives back 1.
    file = tmp_path / "m.yaml"
    written = one_file({SKIP: [{DECAY: 1.0}]},
                       [{"component": "optimizer", "path": "optimizer.kwargs.weight_decay", "values": [1.0, 2.0]}])
    file.write_text("# the sweep\n" + yaml.safe_dump(written, sort_keys=False))
    edited = one_file({SKIP: [{DECAY: rule}]},
                      [{"component": "optimizer", "path": "optimizer.kwargs.weight_decay", "values": values}])

    save_mission_file(tmp_path, "m.yaml", edited,
                      expected_sha256=hashlib.sha256(file.read_bytes()).hexdigest())

    saved = read_yaml(file.read_bytes())
    parse_mission_file(saved, "m.yaml")         # not refused: the rule's value is one of its row's
    assert saved == edited and file.read_text().startswith("# the sweep\n")


def test_an_experiments_session_file_is_told_of_a_launch_whose_receipt_does_not_say_it(tmp_path):
    made = launched(tmp_path, {"name": "frozen", "config_files": ["configs/train.yaml", "configs/small.yaml"],
                               "vary": [{"path": SEED, "values": [1, 2, 3]}],
                               "selection_rules": {SKIP: [{SEED: 2}]}},
                    files={"configs/small.yaml": yaml.safe_dump(comparison_session(max_iterations=5))})

    configs = comparison.effective_configs([made.experiment(f"probes/frozen/{n:03d}") for n in range(4)],
                                           receipts_dir=made.receipts)

    assert [config.session_file for config in configs] == ["configs/train.yaml"] * 2 + ["configs/small.yaml"] * 2
    assert [config.session["session_config"]["max_iterations"] for config in configs] == [10, 10, 5, 5]


def test_two_mission_files_compared_say_which_rules_differ():
    def plan(rules) -> dict:
        return {"jobs": {"probes": {"recipes": [{"name": "lr", "vary": VARY, "selection_rules": rules}]}}}

    found = plans_compared([plan({ONLY: [{SEED: 1}], SKIP: [{LR: 0.01, SEED: 1}]}), plan({ONLY: [{SEED: 1}]})])

    at = ("jobs", "probes", "recipes", "lr", "selection_rules")
    lines = {line.path: line for line in found.lines if line.path[:5] == at}
    assert set(lines) == {(*at, ONLY), (*at, SKIP)}
    assert not lines[*at, ONLY].differs and lines[*at, SKIP].differs
    assert lines[*at, SKIP].values[0] == [{LR: 0.01, SEED: 1}]
