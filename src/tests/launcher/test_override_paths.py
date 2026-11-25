"""An override's path is followed through the session as it is: a key that
is not there yet is added, but a path that runs past a list's end, names a
list item by a word, or goes under a plain value is refused with the
address and what it met -- never a traceback, never a value silently
replaced by a mapping."""

from __future__ import annotations

import copy

import pytest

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

