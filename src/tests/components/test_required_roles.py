"""`role=True`: a dependency whose name is a declared role's, not a component's."""

from __future__ import annotations

import warnings

import pytest

from tests.test_utils import make_config, resource_named
from naavik.components import Hook, Resource, dependency_declaration, requires_resource, resource, role, role_registry
from naavik.components.catalog import component_entry
from naavik.session import TrainingSession
from naavik.session.check import plan_execution_graph


class _Plain(Resource):
    def setup(self, session):
        pass

    def teardown(self, session):
        pass


class RrTokenizer(_Plain):
    """Fills the role `rr_tokenizer`."""


def _asking(name, class_name="RrAsker", **said):
    return requires_resource(name, **said)(type(class_name, (_Plain,), {}))


def _register(asker):
    role("rr_tokenizer", Resource, description="turns text into tokens")
    resource("rr_words", overwrite=True)(RrTokenizer)
    resource("rr_asker", overwrite=True)(asker)
    return asker


def _config(tmp_path, **entries):
    config = make_config(tmp_path)
    config["session_config"]["show_execution_graph"] = False
    return {**config, "rr_asker": {}, "rr_words": {}, **entries}


def _checked(config):
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        session = TrainingSession(config)
        session.check_role_bindings()
        session.check_role_bindings()
    return session, [str(item.message) for item in caught if "role=True" in str(item.message)]


def test_a_declared_role_is_filled_by_what_the_session_binds(tmp_path):
    _register(_asking("rr_tokenizer", role=True))

    session, warned = _checked(_config(tmp_path, role_bindings={"rr_tokenizer": "rr_words"}))

    assert isinstance(resource_named(session, "rr_asker").get_dependency("rr_tokenizer"), RrTokenizer)
    assert warned == []


@pytest.mark.parametrize("asker, said", [
    (dict(name="rr_tokeniser", role=True), "Did you mean 'rr_tokenizer'?"),
    (dict(name="head", role=True), "deprecated"),
    (dict(name="rr_hook_role", role=True), "is declared as a Hook role"),
    (dict(name="rr_analysis_role", role=True), "declared only for session type(s) 'analysis'"),
])
def test_a_role_not_declared_for_the_session_is_refused_even_when_bound(tmp_path, asker, said):
    role("rr_hook_role", Hook)
    role("rr_analysis_role", Resource, session_type="analysis")
    _register(_asking(asker.pop("name"), **asker))

    with pytest.raises(RuntimeError) as refused:
        TrainingSession(_config(tmp_path))

    assert "RrAsker requires Resource" in str(refused.value) and said in str(refused.value)


def test_an_undeclared_role_is_its_components_problem_in_the_planned_graph(tmp_path):
    _register(_asking("rr_tokeniser", role=True))

    graph = plan_execution_graph(_config(tmp_path), keep_invalid_components=True)

    nodes = {node.name: node for node in graph.nodes}
    assert ["no role of that name is declared" in why for why in nodes["rr_asker"].unfilled] == [True]
    assert "rr_words" in nodes and nodes["rr_words"].unfilled == ()


def test_a_component_nothing_uses_does_not_stop_a_session(tmp_path):
    _register(_asking("rr_tokenizer", role=True))
    resource("rr_unused", overwrite=True)(_asking("rr_nowhere", "RrUnused", role=True))

    _checked(_config(tmp_path, role_bindings={"rr_tokenizer": "rr_words"}))


def test_a_declared_role_required_without_saying_so_works_and_is_told_once(tmp_path):
    _register(_asking("rr_tokenizer"))

    session, warned = _checked(_config(tmp_path, role_bindings={"rr_tokenizer": "rr_words"}))

    assert isinstance(resource_named(session, "rr_asker").get_dependency("rr_tokenizer"), RrTokenizer)
    assert len(warned) == 1 and "RrAsker: 'rr_tokenizer'" in warned[0]


def test_a_subclass_keeps_the_role_and_a_local_dependency_is_none():
    asker = _asking("rr_tokenizer", role=True)

    assert dependency_declaration(type("RrChild", (asker,), {}), "rr_tokenizer").role
    assert not dependency_declaration(_asking("rr_other"), "rr_other").role
    with pytest.raises(ValueError, match="cannot be both"):
        requires_resource("rr_tokenizer", role=True, local=True)
    with pytest.raises(TypeError, match="role=..."):
        requires_resource("rr_tokenizer", role="yes")


def test_declaring_the_same_role_again_changes_nothing():
    first = role("rr_twice", Resource, session_type="analysis")
    role("rr_twice", Resource, description="what it is", session_type="analysis")
    again = role("rr_twice", Resource, description="said later", session_type="analysis")

    assert first.category is again.category
    assert role_registry("analysis")["rr_twice"].description == "what it is"
    with pytest.raises(ValueError, match="already declared"):
        role("rr_twice", Hook, session_type="analysis")


def test_a_components_name_is_still_rebound_by_the_session(tmp_path):
    role("rr_tokenizer", Resource)
    resource("rr_component", overwrite=True)(type("RrComponent", (_Plain,), {}))
    resource("rr_words", overwrite=True)(RrTokenizer)
    resource("rr_asker", overwrite=True)(_asking("rr_component"))

    session, warned = _checked(_config(tmp_path, role_bindings={"rr_component": "rr_words"}))

    assert isinstance(resource_named(session, "rr_asker").get_dependency("rr_component"), RrTokenizer)
    assert warned == []


@pytest.mark.parametrize("session_type", ["training", "analysis"])
def test_the_catalog_tells_roles_from_components(session_type):
    asked = {item.name: item.role for item in component_entry("data_manager", session_type).dependencies}
    drawn = {item.name: item.role for item in component_entry("model_diagram", session_type).dependencies}

    assert asked["dataset"] and drawn["model"]
    assert not asked.get("ddp", False)
