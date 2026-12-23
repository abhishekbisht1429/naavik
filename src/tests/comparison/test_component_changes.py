"""A component some experiments have and others lack is one difference, however many settings it has; one that
took another's place, where a binding says so, is one too (`naavik.comparison.config`, `overview`)."""

from __future__ import annotations

import copy

from naavik.comparison import config_comparison
from naavik.comparison.effective import EffectiveConfig
from naavik.comparison.overview import SETTING, configuration_graph
from tests.hpc.batch_repo import TRAINING_CONFIG

OTHER = {"depth": 12, "width": 768, "heads": 12, "dropout": 0.1, "patch": 16}


def experiment(name: str, change=None) -> EffectiveConfig:
    """An experiment running the test session, `change`d."""
    session = copy.deepcopy(TRAINING_CONFIG["sessions"][0])
    if change is not None:
        change(session)
    return EffectiveConfig(experiment=f"experiment:L/{name}", launch="L", name=name, session=session)


def added(session):
    session["other_model"] = dict(OTHER)


def replaced(session):
    session.pop("fine_tuned_model")
    session["other_model"] = dict(OTHER)


def bound(to: str):
    def change(session):
        session["role_bindings"] = {"model": to}
        if to == "other_model":
            replaced(session)
    return change


def addresses(graph, indices):
    return [graph.facts[index].address for index in indices]


def test_a_component_one_experiment_has_is_one_fact_and_its_settings_come_with_it():
    found = config_comparison([experiment("a/base/000"), experiment("a/more/000", added)], defaults=None)

    assert [fact.address for fact in found.varying] == ["the other_model entry"]
    (entry,) = found.varying
    assert [(value.value, value.present) for value in entry.values] == [(None, False), ("other_model", True)]
    assert {fact.address for fact in found.within} == {f"other_model: {name}" for name in OTHER}
    assert all(fact.component != "other_model" for fact in found.shared)
    depth = next(fact for fact in found.within if fact.path == ("depth",))
    assert not found.counted(depth, 0) and found.counted(depth, 1) and not found.differ(depth, 0, 1)
    assert found.differ(entry, 0, 1)


def test_a_setting_that_differs_among_those_that_have_the_component_is_its_own_fact():
    def deeper(session):
        session["other_model"] = {**OTHER, "depth": 24}

    found = config_comparison([experiment("a/base/000"), experiment("a/more/000", added),
                               experiment("a/deep/000", deeper)], defaults=None)

    assert [fact.address for fact in found.varying] == ["the other_model entry", "other_model: depth"]
    depth = found.varying[1]
    assert not found.differ(depth, 0, 1) and found.differ(depth, 1, 2)


def test_a_component_added_is_one_step_however_many_settings_it_has():
    graph = configuration_graph([experiment("a/base/000"), experiment("a/more/000", added)], defaults=None)

    (link,) = graph.links
    assert (link.steps, link.kind) == (1, SETTING) and addresses(graph, link.settings) == ["the other_model entry"]
    assert sorted(node.level for node in graph.nodes) == [1, 2]
    assert {fact.address for fact in graph.within} == {f"other_model: {name}" for name in OTHER}
    assert all(fact.component != "other_model" for fact in graph.shared)


def test_a_component_that_took_anothers_place_is_one_step_where_a_binding_says_so():
    graph = configuration_graph([experiment("a/base/000", bound("fine_tuned_model")),
                                 experiment("a/swap/000", bound("other_model"))], defaults=None)

    (link,) = graph.links
    assert (link.steps, link.kind) == (1, SETTING) and addresses(graph, link.settings) == ["role_bindings.model"]
    (binding,) = [graph.facts[index] for index in link.settings]
    assert sorted(value.value for value in binding.values) == ["fine_tuned_model", "other_model"]


def test_two_components_exchanged_with_no_binding_are_two_steps():
    graph = configuration_graph([experiment("a/base/000"), experiment("a/swap/000", replaced)], defaults=None)

    (link,) = graph.links
    assert link.steps == 2
    assert sorted(addresses(graph, link.settings)) == ["the fine_tuned_model entry", "the other_model entry"]


def test_a_setting_of_a_component_all_have_still_counts_beside_one_added():
    def added_and_frozen(session):
        added(session)
        session["fine_tuned_model"] = {"frozen": ["module.*"]}

    graph = configuration_graph([experiment("a/base/000"), experiment("a/more/000", added),
                                 experiment("a/both/000", added_and_frozen)], defaults=None)

    base, more, both = (graph.node_of(f"experiment:L/a/{name}/000") for name in ("base", "more", "both"))
    steps = {frozenset((link.a, link.b)): link.steps for link in graph.links}
    assert steps[frozenset((base, more))] == 1 and steps[frozenset((more, both))] == 1
    assert frozenset((base, both)) not in steps          # two steps apart: not among those either differs from least


def test_the_compare_command_says_what_comes_with_a_component_once(tmp_path, capsys, monkeypatch):
    from naavik.cli import main as naavik
    from naavik.launcher.services.receipt import default_receipts_dir
    from tests.comparison.launches import launched, recipe

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    launch = launched(tmp_path, recipe("with", vary=[], overrides=[]),
                      recipe("without", vary=[], overrides=[{"component": "fine_tuned_model", "remove": True}]),
                      receipts=default_receipts_dir())
    capsys.readouterr()

    assert naavik(["compare", f"launch:{launch.launch}"]) == 0

    differ, comes_with = capsys.readouterr().out.split("Comes with a component not in every one (1):")
    assert "the fine_tuned_model entry" in differ and "fine_tuned_model: frozen" not in differ
    assert comes_with.count("fine_tuned_model: frozen = []") == 1
