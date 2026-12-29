"""An override's path is followed through the session as it is: a key that
is not there yet is added, but a path that runs past a list's end, names a
list item by a word, or goes under a plain value is refused with the
address and what it met -- never a traceback, never a value silently
replaced by a mapping."""

from __future__ import annotations

import copy

import pytest
import yaml

from tests.hpc.batch_repo import MANIFEST, TRAINING_CONFIG, compile_repo, make_repo
from naavik.launcher.errors import PlanError

GROUPS = copy.deepcopy(TRAINING_CONFIG)
GROUPS["sessions"][0]["resources"]["optimizer"]["param_groups"] = [
    {"match": "backbone.*", "kwargs": {"lr": 0.0001}},
]


def compiled(tmp_path, *overrides, vary=()):
    manifest = copy.deepcopy(MANIFEST)
    experiment = manifest["groups"]["probes"]["experiments"][0]
    experiment["overrides"] = list(overrides)
    experiment["matrix"] = list(vary)
    return compile_repo(make_repo(tmp_path, manifest=manifest, config=GROUPS))


def optimizer_of(task):
    return task.config["sessions"][0]["resources"]["optimizer"]


def test_an_override_reaches_into_a_list_item_and_adds_missing_keys(tmp_path):
    plan = compiled(tmp_path,
                    {"component": "optimizer", "path": "param_groups.0.kwargs.lr", "value": 0.01},
                    {"component": "optimizer", "path": "param_groups.0.kwargs.eps", "value": 1e-6},
                    {"component": "optimizer", "path": "lr_scheduler.metric_key", "value": "loss"},
                    ).plan
    optimizer = optimizer_of(plan.tasks[0])
    assert optimizer["param_groups"] == [{"match": "backbone.*", "kwargs": {"lr": 0.01, "eps": 1e-6}}]
    assert optimizer["lr_scheduler"] == {"metric_key": "loss"}


@pytest.mark.parametrize(("path", "message"), [
    ("param_groups.3.kwargs.lr",
     r"optimizer.param_groups is a list of 1 item\(s\); '3' is not one of its positions \(0-0\)"),
    ("param_groups.first.kwargs",
     r"optimizer.param_groups is a list of 1 item\(s\); 'first' is not one of its positions"),
    ("param_groups.1", r"optimizer.param_groups is a list of 1 item\(s\); '1' is not one of its"),
    ("optimizer.name.module",
     r"optimizer.optimizer.name is 'AdamW', not a mapping or a list, so it has no 'module'"),
])
def test_a_path_the_session_cannot_take_is_a_located_problem(tmp_path, path, message):
    with pytest.raises(PlanError, match=rf"recipes\[frozen\].*optimizer: {path}: {message}"):
        compiled(tmp_path, {"component": "optimizer", "path": path, "value": 1})


def test_a_varied_path_is_checked_the_same_way(tmp_path):
    with pytest.raises(PlanError, match=r"'2' is not one of its positions"):
        compiled(tmp_path, vary=[{"component": "optimizer", "path": "param_groups.2.kwargs.lr",
                                  "values": [0.1, 0.2]}])


def test_a_null_setting_takes_a_mapping(tmp_path):
    plan = compiled(tmp_path,
                    {"component": "optimizer", "path": "lr_scheduler", "value": None},
                    {"component": "optimizer", "path": "lr_scheduler.metric_key", "value": "loss"})
    assert optimizer_of(plan.plan.tasks[0])["lr_scheduler"] == {"metric_key": "loss"}


# Picking a list item by its key ---------------------------------------------------------------

TWO_GROUPS = copy.deepcopy(TRAINING_CONFIG)
TWO_GROUPS["sessions"][0]["resources"]["optimizer"]["param_groups"] = [
    {"match": "backbone.*", "kwargs": {"lr": 0.0001}},
    {"match": ["head.*", "*.bias"], "kwargs": {"lr": 0.01}},
]


def compiled_with(tmp_path, config, *overrides, vary=()):
    manifest = copy.deepcopy(MANIFEST)
    experiment = manifest["groups"]["probes"]["experiments"][0]
    experiment["overrides"] = list(overrides)
    experiment["matrix"] = list(vary)
    return compile_repo(make_repo(tmp_path, manifest=manifest, config=config))


@pytest.mark.parametrize("path", [
    "param_groups[match=backbone.*].kwargs.lr",
    ["param_groups", {"match": "backbone.*"}, "kwargs", "lr"],
])
def test_an_item_is_picked_by_its_key_in_either_form(tmp_path, path):
    plan = compiled_with(tmp_path, TWO_GROUPS,
                         {"component": "optimizer", "path": path, "value": 0.5}).plan
    groups = optimizer_of(plan.tasks[0])["param_groups"]
    assert [group["kwargs"]["lr"] for group in groups] == [0.5, 0.01]


def test_a_key_with_a_list_value_is_picked_in_the_list_form(tmp_path):
    path = ["param_groups", {"match": ["head.*", "*.bias"]}, "kwargs", "weight_decay"]
    plan = compiled_with(tmp_path, TWO_GROUPS, {"component": "optimizer", "path": path, "value": 0.0}).plan
    assert optimizer_of(plan.tasks[0])["param_groups"][1]["kwargs"] == {"lr": 0.01, "weight_decay": 0.0}


def test_a_picked_item_is_found_wherever_the_base_moves_it(tmp_path):
    reordered = copy.deepcopy(TWO_GROUPS)
    groups = reordered["sessions"][0]["resources"]["optimizer"]["param_groups"]
    groups.reverse()
    plan = compiled_with(tmp_path, reordered, {"component": "optimizer",
                                               "path": "param_groups[match=backbone.*].kwargs.lr",
                                               "value": 0.5}).plan
    moved = optimizer_of(plan.tasks[0])["param_groups"]
    assert moved[1] == {"match": "backbone.*", "kwargs": {"lr": 0.5}}


def test_a_varied_item_records_its_key_in_the_variant(tmp_path):
    plan = compiled_with(tmp_path, TWO_GROUPS, vary=[{
        "component": "optimizer", "path": "param_groups[match=backbone.*].kwargs.lr",
        "values": [0.1, 0.2]}]).plan
    assert [optimizer_of(task)["param_groups"][0]["kwargs"]["lr"] for task in plan.tasks] == [0.1, 0.2]
    assert plan.tasks[0].variant[0]["address"] == {
        "component": "optimizer", "path": ["param_groups", {"match": "backbone.*"}, "kwargs", "lr"]}


@pytest.mark.parametrize(("config", "path", "message"), [
    (TWO_GROUPS, "param_groups[match=decoder.*].kwargs.lr",
     r"optimizer.param_groups has no item with match = 'decoder.\*'; a selector picks exactly one"),
    (TWO_GROUPS, "optimizer[name=AdamW].kwargs",
     r"optimizer.optimizer is a mapping, not a list, so it has no item \[name=AdamW\]"),
])
def test_a_selector_that_picks_no_item_is_a_located_problem(tmp_path, config, path, message):
    with pytest.raises(PlanError, match=rf"recipes\[frozen\]: optimizer: .*{message}"):
        compiled_with(tmp_path, config, {"component": "optimizer", "path": path, "value": 1})


def test_a_selector_that_picks_several_items_is_refused(tmp_path):
    twice = copy.deepcopy(TWO_GROUPS)
    twice["sessions"][0]["resources"]["optimizer"]["param_groups"][1]["match"] = "backbone.*"
    with pytest.raises(PlanError, match=r"has 2 items \(positions \[0, 1\]\) with match = 'backbone.\*'"):
        compiled_with(tmp_path, twice, {"component": "optimizer",
                                        "path": "param_groups[match=backbone.*].kwargs.lr", "value": 1})


@pytest.mark.parametrize(("path", "message"), [
    ("[match=a].lr", r"a '\[' must follow a key"),
    ("param_groups[match].lr", r"an item is picked as \[key=value\]"),
    ("param_groups[match=a", r"has a '\[' with no '\]'"),
    ("param_groups[match=a]lr", r"a '\]' is followed by '.' or '\['"),
    (["param_groups", {"match": "a", "name": "b"}], "picked by one key and its value"),
    (["param_groups", {"match": {"a": 1}}], "picked by a plain value or a list of them"),
    ([{"match": "a"}, "lr"], "cannot start with an item of a list"),
])
def test_a_malformed_selector_is_refused_with_the_forms(tmp_path, path, message):
    with pytest.raises(PlanError, match=rf"{message}.*; a path is a dotted string"):
        compiled_with(tmp_path, TWO_GROUPS, {"component": "optimizer", "path": path, "value": 1})


def test_a_selector_last_replaces_the_whole_item(tmp_path):
    new_group = {"match": "backbone.*", "kwargs": {"lr": 0.5, "eps": 1e-8}}
    plan = compiled_with(tmp_path, TWO_GROUPS, {"component": "optimizer",
                                                "path": "param_groups[match=backbone.*]",
                                                "value": new_group}).plan
    assert optimizer_of(plan.tasks[0])["param_groups"][0] == new_group


@pytest.mark.parametrize(("path", "message"), [
    ("param_groups[match=a][name=b]", r"a '\[' must follow a key"),
    (["param_groups", {"": "a"}], "an item's key must be a non-empty string"),
])
def test_more_malformed_selectors(tmp_path, path, message):
    with pytest.raises(PlanError, match=message):
        compiled_with(tmp_path, TWO_GROUPS, {"component": "optimizer", "path": path, "value": 1})


# The address functions themselves --------------------------------------------------------------

from naavik.launcher.config.address import (  # noqa: E402
    Address,
    ItemSelector,
    is_missing,
    parse_address,
    read,
    write,
)

SESSION = {
    "session_config": {"rng_seed": 0},
    "optimizer": {"param_groups": [{"match": "a", "kwargs": {"lr": 1}}, None], "steps": []},
    "plain": 3,
    "dotted": {"a.b": {"c": 1}},
}


def address(path, component="optimizer"):
    raw = {"path": path} if component is None else {"component": component, "path": path}
    parsed, problems = parse_address(raw, "here")
    assert not problems, problems
    return parsed


@pytest.mark.parametrize(("path", "expected"), [
    ("param_groups[match=a].kwargs.lr", 1),
    ("param_groups.0.match", "a"),
    ("param_groups.5", None),
    ("param_groups[match=z]", None),
    ("param_groups.x", None),
    ("steps.0", None),
    ("param_groups.0.kwargs.lr.deeper", None),
])
def test_read_follows_the_path_or_says_it_is_missing(path, expected):
    value = read(SESSION, address(path))
    assert (None if is_missing(value) else value) == expected


def test_read_of_a_component_without_keys_is_missing():
    assert is_missing(read(SESSION, address("x", component="plain")))


def test_write_fills_a_null_item_and_leaves_the_session_alone():
    updated = write(SESSION, address("param_groups.1.match"), "b")
    assert updated["optimizer"]["param_groups"][1] == {"match": "b"}
    assert SESSION["optimizer"]["param_groups"][1] is None


def test_write_names_what_it_cannot_take():
    with pytest.raises(ValueError, match=r"optimizer.steps is an empty list; it has no '0'"):
        write(SESSION, address("steps.0.name"), 1)
    with pytest.raises(ValueError, match=r"session_config.rng_seed is 0, not a mapping"):
        write(SESSION, address("session_config.rng_seed.x", component=None), 1)
    # (a parsed path never starts with a selector; an address built in code can)
    with pytest.raises(ValueError, match=r"the session is a mapping, not a list"):
        write(SESSION, Address(None, (ItemSelector("k", "v"),)), 1)


def test_a_key_with_a_dot_is_named_in_brackets():
    target = address(["dotted", "a.b", "c", "d"], component=None)
    assert target.describe() == "dotted[a.b].c.d"
    with pytest.raises(ValueError, match=r"dotted\[a.b\].c is 1, not a mapping"):
        write(SESSION, target, 2)


# Removing with an override ---------------------------------------------------------------------


def test_an_override_removes_a_key_an_item_or_a_whole_component(tmp_path):
    plan = compiled_with(tmp_path, TWO_GROUPS,
                         {"component": "optimizer", "path": "param_groups[match=backbone.*]",
                          "remove": True},
                         {"path": "session_config.rng_seed", "remove": True},
                         {"component": "flowers102", "remove": True}).plan
    session = plan.tasks[0].config["sessions"][0]
    assert [group["match"] for group in session["resources"]["optimizer"]["param_groups"]] == [
        ["head.*", "*.bias"]]
    assert "rng_seed" not in session["session_config"] and "flowers102" not in session


@pytest.mark.parametrize(("entry", "message"), [
    ({"path": "session_config.not_there", "remove": True}, "has no 'not_there' to remove"),
    ({"path": "session_config.rng_seed", "remove": False}, r"remove must be true"),
    ({"path": "session_config.rng_seed", "remove": True, "value": 1}, "give value or remove: true, not both"),
    ({"remove": True}, "remove needs a path, or a component"),
    ({"component": "not_listed", "remove": True}, "is not listed"),
])
def test_a_removal_that_cannot_apply_is_refused(tmp_path, entry, message):
    with pytest.raises(PlanError, match=message):
        compiled_with(tmp_path, TWO_GROUPS, entry)


def test_vary_cannot_remove(tmp_path):
    with pytest.raises(PlanError, match=r"unknown field\(s\) remove"):
        compiled_with(tmp_path, TWO_GROUPS, vary=[{"path": "session_config.rng_seed", "remove": True,
                                                   "values": [1, 2]}])



def test_a_recipe_value_is_read_as_a_session_file_reads_it(tmp_path):
    manifest = copy.deepcopy(MANIFEST)
    experiment = manifest["groups"]["probes"]["experiments"][0]
    experiment["matrix"] = []
    experiment["overrides"] = [
        {"component": "optimizer", "path": "optimizer.kwargs.lr", "value": "LR"},
        {"path": "session_config.note", "value": "NOTE"},
    ]
    # As a person writes it: `3e-4` unquoted is a number, quoted a string.
    text = yaml.safe_dump(manifest).replace("value: LR", "value: 3e-4").replace("value: NOTE", "value: '3e-4'")
    root = make_repo(tmp_path, config=TWO_GROUPS, extra_files={"batch.yaml": text})
    session = compile_repo(root).plan.tasks[0].config["sessions"][0]
    assert session["resources"]["optimizer"]["optimizer"]["kwargs"]["lr"] == pytest.approx(3e-4)
    assert session["session_config"]["note"] == "3e-4"
