"""What a launch keeps in its receipt to tell later what ran: where each value
comes from, each session file as written, and what its code filled in. Read
from the receipt, it needs neither the repository nor the code as they were."""

from __future__ import annotations

import importlib
import json
import shutil

import pytest

from naavik import comparison
from naavik.comparison.structure import configuration_graph
from naavik.launcher.evaluate import evaluate
from naavik.launcher.services.origins import EXPERIMENT_ORIGINS, recorded_origins
from naavik.launcher.services.receipt import EXPERIMENT_DEFAULTS, recorded_defaults
from tests.comparison.launches import launched, recipe, session
from tests.data import data_components

LR = {"component": "optimizer", "path": "optimizer.kwargs.lr"}


def experiments(launch) -> list[str]:
    receipt = json.loads((launch.receipts / f"{launch.launch}.json").read_text())
    return [launch.experiment(name) for name in receipt["experiment_sessions"]["changes"]]


def without(launch, key, tmp_path):
    """The launch's receipt without what it keeps under `key`, in receipts of its own: as one made before receipts kept it."""
    older = tmp_path / f"older-{key}"
    older.mkdir()
    receipt = json.loads((launch.receipts / f"{launch.launch}.json").read_text())
    assert key in receipt
    (older / f"{launch.launch}.json").write_text(json.dumps({name: value for name, value in receipt.items() if name != key}))
    return older


def test_a_launch_keeps_where_each_value_comes_from_as_asking_later_finds_it(tmp_path):
    launch = launched(tmp_path, recipe(), recipe("plain", overrides=[], vary=[{**LR, "values": [0.01]}]), keeps=True)
    names = experiments(launch)

    kept = comparison.effective_configs(names, receipts_dir=launch.receipts)
    asked = comparison.effective_configs(names, receipts_dir=without(launch, EXPERIMENT_ORIGINS, tmp_path))

    assert len(kept) == 5 and all(config.as_written is not None for config in kept)
    assert all(config.as_written is None for config in asked)
    for one, other in zip(kept, asked):
        assert (one.session, one.session_file, one.problems) == (other.session, other.session_file, ())
        assert dict(one.origins) == dict(other.origins) and one.origins
    lr = kept[0].origin_of(("resources", "optimizer", "optimizer", "kwargs", "lr"))
    assert (lr.kind, lr.file) == (comparison.VARY, "batch.yaml")
    written, read = comparison.written_session_files(kept), comparison.written_session_files(asked)
    assert [(file.experiment, file.session, dict(file.origins)) for file in written] \
        == [(file.experiment, file.session, dict(file.origins)) for file in read]


def test_what_a_launch_keeps_is_read_without_its_repository(tmp_path):
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]), keeps=True)
    names = experiments(launch)
    older = without(launch, EXPERIMENT_ORIGINS, tmp_path)
    shutil.rmtree(launch.root)

    kept = comparison.effective_configs(names, receipts_dir=launch.receipts)
    graph = configuration_graph(kept, defaults=None)

    assert all(config.origins and not config.problems for config in kept)
    assert [start.session_file for start in graph.starts] == ["configs/train.yaml"]
    assert sorted(node.level for node in graph.nodes) == [1, 2]
    # One made before receipts kept it needs the repository as it was.
    asked = comparison.effective_configs(names, receipts_dir=older)
    assert all(not config.origins and config.problems for config in asked)


def test_defaults_are_those_the_launch_kept_whatever_the_code_is_now(tmp_path):
    kept_defaults = {"session_config": {"show_execution_graph": True, "made_up_then": 3},
                     "components": {"optimizer": {"clip": 1.0}, "fine_tuned_model": {"frozen": ["all"], "depth": 4}}}
    launch = launched(tmp_path, keeps=True, defaults=kept_defaults)
    names = experiments(launch)

    found = comparison.config_comparison(comparison.effective_configs(names, receipts_dir=launch.receipts))

    facts = {fact.address: fact for fact in found.facts}
    assert found.defaults_filled and found.problems == ()
    assert [(value.value, value.default) for value in facts["optimizer: clip"].values] == [(1.0, True)] * 4
    assert facts["optimizer: clip"].values[0].origin.kind == comparison.DEFAULT
    assert [(value.value, value.default) for value in facts["fine_tuned_model: depth"].values] == [(4, True)] * 4
    # What the session says is what ran, not the default.
    assert [(value.value, value.default) for value in facts["fine_tuned_model: frozen"].values] == [(["module.*"], False)] * 4
    assert facts["session_config.made_up_then"].values[0].value == 3
    # One that kept none: its code is asked as it is now (here it cannot be imported, and that is said).
    asked = comparison.config_comparison(comparison.effective_configs(
        names, receipts_dir=without(launch, EXPERIMENT_DEFAULTS, tmp_path)))
    assert not asked.defaults_filled and any("catalog cannot be read" in problem for problem in asked.problems)
    assert "optimizer: clip" not in {fact.address for fact in asked.facts}


def test_a_receipt_keeps_defaults_for_every_experiment_or_none(tmp_path):
    from naavik.launcher.services.receipt import experiment_defaults
    from tests.hpc.batch_repo import compile_repo, make_repo

    plan = compile_repo(make_repo(tmp_path)).plan
    one = {"session_config": {"a": 1}, "components": {"optimizer": {"clip": 1.0}}}
    other = {"session_config": {"a": 1}, "components": {"optimizer": {"clip": 2.0}}}
    every = {task.name: (other if index == 1 else one) for index, task in enumerate(plan.tasks)}

    assert recorded_defaults({EXPERIMENT_DEFAULTS: experiment_defaults(plan, every)}) == every
    assert experiment_defaults(plan, {plan.tasks[0].name: one}) is None
    assert recorded_defaults({}) is None and recorded_defaults({EXPERIMENT_DEFAULTS: {"base": 3}}) is None
    assert recorded_origins({}) is None and recorded_origins({EXPERIMENT_ORIGINS: {"origins": {}}}) is None


def test_the_code_check_says_what_the_code_fills_in(tmp_path):
    from naavik.components.catalog import component_entry
    from naavik.components.naming import INSTANCE_SEPARATOR
    from naavik.session.config import describe_session_config

    importlib.reload(data_components)       # registered again for each test (the suite resets registrations)
    config = {"sessions": [{"session_config": {
        "rng_seed": 1, "sessions_dir": str(tmp_path), "max_iterations": 1,
        "components_package": "tests.data.data_components", "show_execution_graph": False},
        "fake_data": {"root": "/d/x"}, f"fake_data{INSTANCE_SEPARATOR}again": {"root": "/d/y"}}]}

    found = evaluate([{"name": "g/e/000", "config": config},
                      {"name": "g/e/001", "config": {"sessions": [{**config["sessions"][0], "fake_data": {"colour": 1}}]}}])

    assert found["tasks"]["g/e/000"]["problems"] == []
    (said,) = found["tasks"]["g/e/000"]["defaults"]
    # By implementation, once however many of its instances the session has; those the framework adds are there too.
    assert "fake_data" in said["components"] and not any(INSTANCE_SEPARATOR in name for name in said["components"])
    assert said["components"]["fake_data"]["version"] == "1"
    assert all(defaults == comparison.schema_defaults(component_entry(name).config_schema)
               for name, defaults in said["components"].items())
    assert said["session_config"]["show_execution_graph"] == describe_session_config().optional["show_execution_graph"]
    assert json.loads(json.dumps(said)) == said
    # A session with problems says none: nothing was planned.
    assert found["tasks"]["g/e/001"]["problems"] and found["tasks"]["g/e/001"]["defaults"] == [None]


def test_the_code_checks_defaults_reach_the_receipt_through_its_facts(tmp_path):
    from naavik.launcher.compile.compiler import CodeFacts
    from naavik.launcher.services.receipt import what_ran
    from tests.hpc.batch_repo import compile_repo, make_repo

    root = make_repo(tmp_path)
    plan = compile_repo(root).plan
    said = {"session_config": {}, "components": {"optimizer": {"clip": 1.0}}}
    facts = CodeFacts(defaults={task.name: said for task in plan.tasks})

    kept = what_ran(plan, compile_repo(root).manifest, lambda path: None, mission="batch.yaml", defaults=facts.defaults)

    assert recorded_defaults(kept) == facts.defaults
    # A session file that cannot be read then: no origins are kept; they are worked out when asked.
    assert EXPERIMENT_ORIGINS not in kept
