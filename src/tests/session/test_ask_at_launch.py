"""`ask_at_launch`: a value a session file leaves to whoever launches it. The file as written checks clean, with
a note of what it asks; a session built from it directly is refused, naming the place."""

from __future__ import annotations

import dataclasses
import importlib
import sys
from typing import Annotated, TypedDict

import pytest

from tests.session import check_components
from naavik.components import Resource, component_config_problems
from naavik.components.json_schema import Minimum
from naavik.session import TrainingSession, check_session_config, plan_execution_graph
from naavik.session.ask_at_launch import ASK_AT_LAUNCH, asked_in, place_text

PACKAGE = "tests.session.check_components"


@pytest.fixture(autouse=True)
def components():
    """Registered again for each test (the suite resets registrations)."""
    importlib.reload(sys.modules.get(PACKAGE) or importlib.import_module(PACKAGE))
    check_components.CONSTRUCTED.clear()
    yield
    check_components.CONSTRUCTED.clear()


def config(tmp_path, settings=None, **components):
    data = {"session_config": {"rng_seed": 1, "sessions_dir": str(tmp_path), "max_iterations": 1,
                               "components_package": PACKAGE, "show_execution_graph": False, **(settings or {})}}
    data.update(components)
    return data


def test_every_place_asked_is_found_where_it_is_written():
    session = {"a": {"lr": ASK_AT_LAUNCH, "steps": [1, {"size": ASK_AT_LAUNCH}]}, "b": "ask_at_launch_later", "c": ASK_AT_LAUNCH}
    assert [place_text(at) for at in asked_in(session)] == ["a.lr", "a.steps[1].size", "c"]


def test_a_file_that_asks_a_value_checks_clean_and_says_what_it_asks(tmp_path):
    result = check_session_config(config(tmp_path, needs_counted={}, counted={"size": ASK_AT_LAUNCH}))
    assert result.problems == []
    (note,) = result.notes
    assert "asked at launch" in note and "counted.size" in note
    assert check_components.CONSTRUCTED == []


def test_what_it_does_not_ask_is_checked_as_before(tmp_path):
    asked = config(tmp_path, counted={"size": ASK_AT_LAUNCH}, countd={})
    (problem,) = check_session_config(asked).problems
    assert "'countd'" in problem


def test_a_session_setting_may_be_asked_but_not_where_its_components_come_from(tmp_path):
    result = check_session_config(config(tmp_path, {"rng_seed": ASK_AT_LAUNCH, "max_iterations": ASK_AT_LAUNCH},
                                         counted={"size": 2}))
    assert result.problems == [] and "session_config.rng_seed" in result.notes[0]
    (problem,) = check_session_config(config(tmp_path, {"components_package": ASK_AT_LAUNCH})).problems
    assert "components_package cannot be asked at launch" in problem


def test_a_session_is_not_built_from_a_value_nobody_gave(tmp_path):
    with pytest.raises(ValueError, match=r"counted\.size is asked at launch \(ask_at_launch\).*--override counted\.size=VALUE"):
        TrainingSession(config(tmp_path, needs_counted={}, counted={"size": ASK_AT_LAUNCH}))
    assert check_components.CONSTRUCTED == []
    TrainingSession(config(tmp_path, needs_counted={}, counted={"size": 2}))        # given: built as ever


def canvas_problems(session):
    """What the execution graph planned for the session canvas says is wrong: of the session, and of each component."""
    graph = plan_execution_graph(session, keep_invalid_components=True)
    return [*graph.problems, *(f"{node.name}: {node.config_problem}" for node in graph.nodes if node.config_problem)]


@pytest.mark.parametrize("settings, written", [
    ({}, {"counted": {"size": ASK_AT_LAUNCH}}),
    ({}, {"timer": {"call_every": ASK_AT_LAUNCH}}),
    *(({name: ASK_AT_LAUNCH}, {"counted": {"size": 2}})
      for name in ("rng_seed", "sessions_dir", "device", "max_iterations", "show_execution_graph")),
])
def test_what_a_session_asks_is_no_problem_on_its_canvas_as_in_its_check(tmp_path, settings, written):
    session = config(tmp_path, settings, **written)
    assert check_session_config(session).problems == []
    assert canvas_problems(session) == []
    # Nor for a plan that keeps nothing invalid.
    assert plan_execution_graph(session).node(next(iter(written))) is not None
    assert check_components.CONSTRUCTED == []


def test_what_is_wrong_beside_a_value_asked_is_said_by_the_check_and_the_canvas_alike(tmp_path):
    mistyped = config(tmp_path, counted={"size": ASK_AT_LAUNCH, "sise": 1})
    wrong = config(tmp_path, timer={"call_every": ASK_AT_LAUNCH, "warmup_iterations": "many"})
    package = config(tmp_path, {"components_package": ASK_AT_LAUNCH})
    for session, said in ((mistyped, "unknown keys ['sise']"), (wrong, "warmup_iterations")):
        (problem,) = check_session_config(session).problems
        assert said in problem and ASK_AT_LAUNCH not in problem
        assert canvas_problems(session) == [problem]
    assert any("components_package cannot be asked at launch" in problem for problem in canvas_problems(package))


def test_a_run_length_asked_is_not_known_yet_on_the_planned_graph(tmp_path):
    graph = plan_execution_graph(config(tmp_path, {"max_iterations": ASK_AT_LAUNCH}, counted={}))
    assert graph.max_iterations is None and graph.epochs is None


def test_a_component_that_asks_is_planned_where_it_goes(tmp_path):
    def planned(size):
        graph = plan_execution_graph(config(tmp_path, needs_counted={}, counted={"size": size}), keep_invalid_components=True)
        return [node.name for node in graph.nodes], [(edge.source, edge.target) for edge in graph.edges]

    assert planned(ASK_AT_LAUNCH) == planned(2)


# Asked inside a mapping or a list ----------------------------------------------------------------

def test_a_place_is_written_as_an_override_names_it():
    from naavik.config_files.address import parse_address

    session = {"model": {"layers": {"block.0": ASK_AT_LAUNCH, 3: ASK_AT_LAUNCH}, "betas": [0.9, ASK_AT_LAUNCH]},
               "hooks": {"checkpointer": {"checkpoint_every": ASK_AT_LAUNCH}}}
    written = [place_text(at) for at in asked_in(session)]
    assert written == ["model.layers[block.0]", "model.layers[3]", "model.betas[1]", "checkpointer:checkpoint_every"]
    assert all(parse_address({"path": place.partition(":")[2] or place}, "place")[1] == [] for place in written)


class Group(TypedDict):
    lr: float
    decay: float


@dataclasses.dataclass
class Settings:
    group: Group
    sizes: list[Annotated[int, Minimum(1)]] = dataclasses.field(default_factory=list)
    rates: dict[str, float] = dataclasses.field(default_factory=dict)


@pytest.fixture
def nested():
    """A component of the framework's own kind (a wrong type is refused) whose settings nest."""
    class Nested(Resource):
        config_schema = Settings

        def __init__(self, config):
            pass

        def setup(self, session):
            pass

        def teardown(self, session):
            pass

    Nested.__module__ = "naavik.nested"
    return Nested


@pytest.mark.parametrize("written", [
    {"group": {"lr": ASK_AT_LAUNCH, "decay": 0.1}},
    {"group": ASK_AT_LAUNCH},
    {"group": {"lr": 1.0, "decay": 0.1}, "sizes": [1, ASK_AT_LAUNCH], "rates": {"a": ASK_AT_LAUNCH}},
])
def test_a_value_asked_inside_a_setting_is_no_problem(nested, written):
    assert component_config_problems(nested, written) == ()


@pytest.mark.parametrize("written, said", [
    ({"group": {"lr": ASK_AT_LAUNCH, "decay": "no"}}, "group.decay must be a number; got 'no'"),
    ({"group": {"lr": ASK_AT_LAUNCH, "decya": 0.1}}, "group has unknown keys ['decya']"),
    ({"group": {"lr": ASK_AT_LAUNCH}}, "group is missing the keys ['decay']"),
    ({"group": ASK_AT_LAUNCH, "sizes": [ASK_AT_LAUNCH, 0]}, "sizes[1] must be at least 1"),
    ({"group": ASK_AT_LAUNCH, "rates": {"a": ASK_AT_LAUNCH, "b": "fast"}}, "rates.b must be a number"),
])
def test_what_is_wrong_beside_a_value_asked_inside_a_setting_is_said_before_the_launch(nested, written, said):
    (problem,) = component_config_problems(nested, written)
    assert said in problem
