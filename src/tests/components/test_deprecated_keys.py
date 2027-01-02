"""A key a `config_schema` marks `Deprecated` still works; a config that writes it is told what to do instead."""

import json
import pickle
import warnings
from dataclasses import dataclass, field
from typing import Annotated, Any, NotRequired, TypedDict

import pytest

from naavik.components import (
    Resource,
    component_config_deprecations,
    component_config_problems,
    configuration_schema,
    resource,
)
from naavik.components.builtin.checkpointing import Checkpointer
from naavik.components.builtin.distributed import DDPConfig, DDPResource
from naavik.components.execution_graph import ExecutionGraph
from naavik.components.json_schema import Deprecated, Description, Minimum, json_schema
from naavik.session import TrainingSession, check_session_config, plan_execution_graph
from tests.test_utils import build_session, make_config

OLD = "log_every is deprecated: use call_every"


class _Plain(Resource):
    def setup(self, session):
        pass

    def teardown(self, session):
        pass


class _Section(TypedDict):
    name: str
    every: NotRequired[Annotated[int, Minimum(1), Deprecated("use call_every")]]


@dataclass(frozen=True)
class _Config:
    call_every: int = 10
    log_every: Annotated[int | None, Description("Iterations between lines."), Deprecated("use call_every")] = None
    section: _Section | None = None
    sections: list[_Section] | str = field(default_factory=list)
    by_name: dict[str, _Section] = field(default_factory=dict)
    pair: tuple[int, _Section] | None = None


@configuration_schema(_Config)
class _Recorder(_Plain):
    name = "dk_recorder"


@pytest.fixture
def registered():
    resource("dk_recorder")(_Recorder)


def _told(caught):
    return [str(warning.message) for warning in caught if "is deprecated" in str(warning.message)]


def _told_building(build):
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        built = build()
    return built, _told(caught)


@pytest.mark.parametrize(("config", "told"), [
    (None, ()),
    ({}, ()),
    ({"call_every": 2}, ()),
    ({"log_every": 2}, (OLD,)),
    ({"log_every": None}, (OLD,)),                       # written, whatever it says
    ({"log_every": "ask_at_launch"}, (OLD,)),
    ({"section": None}, ()),
    ({"section": {"name": "a"}}, ()),
    ({"section": {"name": "a", "every": 2}}, ("section.every is deprecated: use call_every",)),
    ({"sections": [{"name": "a"}, {"name": "b", "every": 2}]}, ("sections[1].every is deprecated: use call_every",)),
    ({"sections": "all"}, ()),
    ({"by_name": {"a": {"name": "a", "every": 2}}}, ("by_name.a.every is deprecated: use call_every",)),
    ({"pair": [1, {"name": "a", "every": 2}]}, ("pair[1].every is deprecated: use call_every",)),
    ({"log_every": 2, "section": {"name": "a", "every": 2}}, (OLD, "section.every is deprecated: use call_every")),
])
def test_a_config_is_told_of_each_deprecated_key_it_writes(config, told):
    assert component_config_deprecations(_Recorder, config) == told


@pytest.mark.parametrize("config", [{"log_every": 2, "no_such_key": 1}, {"log_every": 2, "section": 3, "other": 1}])
def test_a_wrong_config_is_told_what_can_be_told_of_it(config):
    assert component_config_problems(_Recorder, config)
    assert component_config_deprecations(_Recorder, config) == (OLD,)


@pytest.mark.parametrize("config", [{"section": {"every": 2}}, {"section": [1]}, ["log_every"]])
def test_what_is_no_value_of_the_key_says_nothing(config):
    assert component_config_deprecations(_Recorder, config) == ()


def test_a_component_without_a_schema_has_no_deprecated_keys():
    assert component_config_deprecations(_Plain, {"log_every": 2}) == ()


def test_a_deprecated_key_is_never_a_problem():
    assert component_config_problems(_Recorder, {"log_every": 2}) == ()


def test_a_component_built_directly_keeps_the_value_and_warns_once():
    with pytest.warns(FutureWarning, match=f"dk_recorder.{OLD}"):
        recorder = _Recorder({"log_every": 2})
    assert recorder.cfg.log_every == 2
    assert _told_building(lambda: _Recorder({"log_every": 2}))[1] == [f"dk_recorder.{OLD}"]
    assert _told_building(lambda: _Recorder({"call_every": 2}))[1] == []


def test_a_constructor_that_passes_its_config_on_warns_once_too():
    class Passes(_Recorder):
        def __init__(self, config):
            super().__init__(config)

    recorder, told = _told_building(lambda: Passes({"log_every": 2}))
    assert recorder.cfg.log_every == 2 and [line for line in told if line.endswith(OLD)] == [f"dk_recorder.{OLD}"]


def test_a_session_building_it_or_resuming_with_it_warns(tmp_path, registered):
    session, told = _told_building(lambda: build_session(tmp_path, {"dk_recorder": {"log_every": 2}}))
    assert told == [f"dk_recorder.{OLD}"]
    state = pickle.loads(pickle.dumps(session.get_state()))
    resumed, told = _told_building(lambda: TrainingSession.from_state(state))
    assert told == [f"dk_recorder.{OLD}"]
    restored = next(item for item in resumed.get_all_resources() if item.name == "dk_recorder")
    assert restored.cfg.log_every == 2


def test_checking_a_session_notes_it_and_warns_of_nothing(tmp_path, registered):
    config = {**make_config(tmp_path), "dk_recorder#mine": {"log_every": 2}}
    check, told = _told_building(lambda: check_session_config(config))
    assert check.ok and f"dk_recorder#mine.{OLD}" in check.notes and told == []
    clean = check_session_config({**config, "dk_recorder#mine": {"call_every": 2}})
    assert clean.ok and not any("is deprecated" in note for note in clean.notes)


@pytest.mark.parametrize("keep_invalid_components", [False, True])
def test_a_planned_graph_says_it_of_the_component(tmp_path, registered, keep_invalid_components):
    config = {**make_config(tmp_path), "dk_recorder": {"log_every": 2}}
    graph, told = _told_building(
        lambda: plan_execution_graph(config, keep_invalid_components=keep_invalid_components))
    assert graph.node("dk_recorder").config_deprecations == (OLD,) and told == []
    assert graph.node("dk_recorder").config_problem is None
    assert all(node.config_deprecations == () for node in graph.nodes if node.name != "dk_recorder")
    assert ExecutionGraph.from_json(json.loads(json.dumps(graph.as_json()))) == graph


def test_an_imported_component_is_told_of_as_its_checkpoint_recorded_it(tmp_path, registered):
    section = {"name": "a", "every": 2}
    source = build_session(tmp_path / "source", {"dk_recorder": {"log_every": 2, "section": section}})
    checkpoint = Checkpointer.save_checkpoint(source, tmp_path / "checkpoint")
    config = {**make_config(tmp_path), "import_components": {"dk_recorder": {"checkpoint": str(checkpoint)}}}
    told = (OLD, "section.every is deprecated: use call_every")

    graph = plan_execution_graph(config, keep_invalid_components=True, import_root=tmp_path)
    imported = graph.node("dk_recorder#imported")
    assert imported.imported_config == {"log_every": 2, "section": section}
    assert imported.config_deprecations == told
    check = check_session_config(config, import_root=tmp_path)
    assert check.ok
    assert [note for note in check.notes if "is deprecated" in note] == [f"dk_recorder#imported.{one}" for one in told]


def test_the_exported_schema_marks_the_key():
    exported = json_schema(_Config)["properties"]
    assert exported["log_every"]["deprecated"] is True
    assert exported["log_every"]["x-naavik-deprecation"] == "use call_every"
    assert exported["log_every"]["description"] == "Iterations between lines."
    assert "deprecated" not in exported["call_every"]


@pytest.mark.parametrize("text", ["", "  ", None, 3])
def test_a_marker_says_what_to_do_instead(text):
    with pytest.raises(TypeError, match="what to do instead"):
        Deprecated(text)


class _RequiredInside(TypedDict):
    every: Annotated[int, Deprecated("use call_every")]


@pytest.mark.parametrize(("annotation", "default", "said"), [
    (Annotated[int, Deprecated("x")], None, "old is marked Deprecated, and every config must give it"),
    (_RequiredInside | None, {"default": None}, "old.every is marked Deprecated, and every config must give it"),
    (Annotated[int, Deprecated("x")] | None, {"default": None}, "old has Deprecated on a part of its value"),
    (list[Annotated[int, Deprecated("x")]], {"default_factory": list}, "old has Deprecated on a part of its value"),
    (dict[str, Annotated[Any, Deprecated("x")]], {"default_factory": dict}, "old has Deprecated on a part of its value"),
])
def test_a_marker_that_could_not_do_its_work_is_refused(annotation, default, said):
    given = {"__annotations__": {"old": annotation}}
    if default is not None:
        given["old"] = field(**default)
    schema = dataclass(type("Given", (), given))

    with pytest.raises(TypeError, match=said):
        @configuration_schema(schema)
        class Refused(_Plain):
            pass


class _Unresolved(TypedDict, total=False):
    every: "Annotated[_NoSuchName, Deprecated('use call_every')]"       # noqa: F821


def test_a_mapping_whose_annotations_do_not_resolve_is_left_alone():
    @configuration_schema(dataclass(type("Given", (), {
        "__annotations__": {"section": _Unresolved | None, "old": Annotated[int, Deprecated("use new")]},
        "section": None, "old": 1})))
    class Lenient(_Plain):
        pass

    assert component_config_deprecations(Lenient, {"section": {"every": 2}, "old": 2}) == (
        "old is deprecated: use new",)


def test_ddps_parallel_components_is_marked():
    marked = json_schema(DDPConfig)["properties"]["parallel_components"]
    assert marked["deprecated"] is True and "rank_zero_components" in marked["x-naavik-deprecation"]
    _, told = _told_building(lambda: DDPResource({"world_size": 1, "parallel_components": ["model"]}))
    assert len(told) == 1 and "rank_zero_components" in told[0]
