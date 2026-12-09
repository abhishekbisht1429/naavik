"""A session's execution graph worked out from its config, nothing built:
the components it would construct, in the order it would run them, with
what only a constructor sets marked unknown rather than guessed."""

from __future__ import annotations

from dataclasses import dataclass

import pytest

from naavik.components import (
    ExecutionGraph,
    IterationHook,
    Resource,
    Step,
    hook,
    reads,
    requires_resource,
    requires_step,
    resource,
    step,
    writes,
)
from naavik.session import TrainingSession, plan_execution_graph
from naavik.session.components import ImportsNotPlanned


@dataclass
class _Keys:
    key: str = "value"


@dataclass
class _Cadence:
    call_every: int = 1


constructed: list[str] = []


@pytest.fixture(autouse=True)
def _components():
    """The components these tests plan with (the registry is reset per test)."""
    constructed.clear()

    @resource("pg_store")
    class _Store(Resource):
        def __init__(self, config=None):
            super().__init__(config)
            constructed.append("pg_store")

        def setup(self, session):
            pass

        def teardown(self, session):
            pass


    @step("pg_produce")
    @requires_resource("pg_store")
    class _Produce(Step):
        """Writes the key its config names."""

        config_schema = _Keys

        def context_writes(self):
            return {self._cfg.key: self._cfg.key}

        def run(self, session):
            return 1


    @step("pg_consume")
    class _Consume(Step):
        """Reads the key its config names."""

        config_schema = _Keys

        def context_reads(self):
            return {"value": self._cfg.key}

        def run(self, session, value):
            pass


    @step("pg_opaque")
    class _Opaque(Step):
        """Its keys come from what its constructor sets."""

        def __init__(self, config=None):
            super().__init__(config)
            self._source = "value"

        def context_reads(self):
            return {"value": self._source}

        def run(self, session, value):
            pass


    @hook("pg_watch")
    @reads("tick")
    class _Watch(IterationHook):
        """Its cadence is set by its constructor, from its config."""

        config_schema = _Cadence

        def __init__(self, config=None):
            super().__init__(config)
            self.call_every = self._cfg.call_every

        def pre_iteration_callback(self, session):
            pass

        def post_iteration_callback(self, session, tick):
            pass


    @hook("pg_tick")
    @writes("tick")
    class _Tick(IterationHook):
        call_every = 3

        def pre_iteration_callback(self, session):
            return 1

        def post_iteration_callback(self, session):
            pass


    @step("pg_broken")
    @requires_step("pg_produce")
    class _Broken(Step):
        def __init__(self, config=None):
            raise AssertionError("planning never runs a constructor")

        def run(self, session):
            pass


def _config(tmp_path, **components):
    return {"session_config": {
        "rng_seed": 1, "sessions_dir": str(tmp_path), "max_iterations": 6, "device": "cpu",
        "components_package": "naavik.components.builtin", "show_execution_graph": False},
        "pg_store": {},     # it has its own constructor, so it needs an entry
        **components}


def _shape(graph):
    """What a run is: the components, the order of the calls, the edges,
    the dataflow."""
    return ([node.name for node in graph.nodes], [(call.node, call.method) for call in graph.steps],
            set(graph.edges), graph.dataflow)


def test_the_planned_graph_is_the_built_one_where_the_config_decides(tmp_path):
    config = _config(tmp_path, **{"pg_consume": {"key": "total"}, "pg_produce": {"key": "total"},
                                  "pg_tick": {}})

    planned = plan_execution_graph(config)
    built = TrainingSession(config).describe_execution_graph()

    assert planned.planned and not built.planned
    assert _shape(planned) == _shape(built)
    assert [(call.node) for call in planned.steps] == ["pg_produce", "pg_consume"]
    assert [(key.name, key.key) for key in planned.node("pg_consume").reads] == [("value", "total")]
    assert planned.node("pg_tick").cadence == 3 and not planned.node("pg_tick").cadence_unknown
    assert planned.max_iterations == 6


def test_planning_runs_no_constructor(tmp_path):
    graph = plan_execution_graph(_config(tmp_path, pg_produce={}, pg_broken={}, pg_consume={}))

    assert constructed == []
    assert {node.name for node in graph.nodes} >= {"pg_store", "pg_produce", "pg_broken"}


def test_keys_a_constructor_sets_are_unknown_and_no_problem(tmp_path):
    graph = plan_execution_graph(_config(tmp_path, pg_produce={}, pg_opaque={}))

    opaque = graph.node("pg_opaque")
    assert opaque.keys_unknown is not None and "_source" in opaque.keys_unknown
    assert opaque.reads == () and opaque.writes == ()
    assert graph.node("pg_produce").keys_unknown is None
    assert "keys: set when it is built" in graph.text()


def test_a_read_no_known_component_writes_is_no_problem_while_some_keys_are_unknown(tmp_path):
    graph = plan_execution_graph(_config(tmp_path, pg_consume={"key": "elsewhere"}, pg_opaque={}))

    assert [item.key for item in graph.dataflow if item.writer is None] == ["elsewhere"]
    assert not [edge for edge in graph.edges if edge.kind == "reads"]


def test_a_read_nothing_writes_is_refused_when_every_key_is_known(tmp_path):
    with pytest.raises(RuntimeError, match="no step or hook writes"):
        plan_execution_graph(_config(tmp_path, pg_consume={"key": "elsewhere"}))


def test_a_cadence_a_constructor_sets_is_unknown_and_not_checked(tmp_path):
    # pg_tick writes every 3 iterations; built, a reader every 4 is refused.
    config = _config(tmp_path, pg_watch={"call_every": 4}, pg_tick={})
    with pytest.raises(RuntimeError, match="multiple of 3"):
        TrainingSession(config)

    graph = plan_execution_graph(config)

    watch = graph.node("pg_watch")
    assert watch.cadence is None and watch.cadence_unknown
    assert [(item.key, item.writer, item.readers) for item in graph.dataflow] == [
        ("tick", "Hook.pg_tick", ("Hook.pg_watch",))]
    assert "Hook.pg_watch.pre_iteration_callback() [cadence: set when it is built]" in graph.text()


def test_a_run_length_in_epochs_leaves_the_iterations_to_the_built_session(tmp_path):
    config = _config(tmp_path, pg_produce={})
    del config["session_config"]["max_iterations"]
    config["session_config"]["epochs"] = 2

    graph = plan_execution_graph(config)

    assert graph.max_iterations is None and graph.epochs == 2
    assert "Max iterations: set when the session is built (from 2 epochs)" in graph.text()


def test_what_planning_cannot_do_is_raised(tmp_path):
    with pytest.raises(ValueError, match="session_config"):
        plan_execution_graph({"model": {}})
    with pytest.raises(ImportsNotPlanned):
        plan_execution_graph(_config(tmp_path, import_components={"model": {"checkpoint": "x.pt"}}))
    with pytest.raises(ValueError, match="no_such_field"):
        plan_execution_graph(_config(tmp_path, pg_produce={"no_such_field": 1}))


def test_a_component_whose_values_are_refused_is_still_placed_when_asked_with_its_problem(tmp_path):
    config = _config(tmp_path, pg_produce={"no_such_field": 1}, pg_consume={})
    graph = plan_execution_graph(config, keep_invalid_components=True)
    valid = plan_execution_graph(_config(tmp_path, pg_produce={}, pg_consume={}))
    # The same components, each where it goes (what its refused values would
    # decide -- the keys it writes -- is unknown, so may order it otherwise).
    assert sorted(node.name for node in graph.nodes) == sorted(node.name for node in valid.nodes)
    assert {call.node for call in graph.steps} == {call.node for call in valid.steps}
    produce = graph.node("pg_produce")
    assert "no_such_field" in produce.config_problem and produce.keys_unknown and produce.writes == ()
    assert graph.node("pg_consume").config_problem is None
    assert constructed == []
    # Only a component's own values are kept: anything else is still refused.
    with pytest.raises(ImportsNotPlanned):
        plan_execution_graph(_config(tmp_path, import_components={"model": {"checkpoint": "x.pt"}}),
                             keep_invalid_components=True)


def test_a_step_whose_dependencies_are_not_configured_is_still_placed_when_asked(tmp_path):
    config = _config(tmp_path, load_batch={})
    with pytest.raises(RuntimeError, match="data_manager"):
        plan_execution_graph(config)
    graph = plan_execution_graph(config, keep_invalid_components=True)
    assert [call.node for call in graph.steps] == ["load_batch"]
    # What it needs and the session would not add (it needs a config) is no node: an unfilled
    # dependency of load_batch, saying what its config must give.
    assert "data_manager" not in {node.name for node in graph.nodes}
    load_batch = graph.node("load_batch")
    assert any("'data_manager'" in why and "'batch_size'" in why for why in load_batch.unfilled)
    assert load_batch.config_problem is None and load_batch.unplaced is None


def test_a_dependency_that_needs_a_config_is_an_unfilled_pin_of_each_consumer(tmp_path):
    @dataclass
    class _Sized:
        size: int

    @resource("pg_needs_config")
    class _NeedsConfig(Resource):
        config_schema = _Sized

        def __init__(self, config):
            super().__init__(config)

        def setup(self, session):
            pass

        def teardown(self, session):
            pass

    @step("pg_first_user")
    @requires_resource("pg_needs_config")
    class _First(Step):
        def run(self, session):
            pass

    @step("pg_second_user")
    @requires_resource("pg_needs_config")
    class _Second(Step):
        def run(self, session):
            pass

    config = _config(tmp_path, pg_first_user={}, pg_second_user={})
    with pytest.raises(RuntimeError, match="'pg_needs_config' is needed by 'pg_first_user'"):
        plan_execution_graph(config)
    graph = plan_execution_graph(config, keep_invalid_components=True)
    assert "pg_needs_config" not in {node.name for node in graph.nodes}
    for user in ("pg_first_user", "pg_second_user"):
        (why,) = graph.node(user).unfilled
        assert why.startswith(f"Component 'pg_needs_config' is needed by '{user}' but has no entry in this session.")
        assert "its config requires 'size'" in why


def test_a_step_nothing_orders_runs_first_when_asked_saying_so(tmp_path):
    # pg_opaque's keys are only known once built, so nothing orders pg_consume.
    config = _config(tmp_path, pg_produce={"no_such_field": 1}, pg_consume={})
    graph = plan_execution_graph(config, keep_invalid_components=True)
    unplaced = {node.name: node.unplaced for node in graph.nodes if node.unplaced}
    assert set(unplaced) <= {"pg_consume"}


def _builtin(tmp_path, **components):
    return {"session_config": {"rng_seed": 0, "sessions_dir": str(tmp_path), "max_iterations": 2, "device": "cpu",
                               "components_package": "naavik.components.builtin"}, **components}


@pytest.mark.parametrize("config, where", [
    # A binding to nothing registered: left out, on its consumer.
    ({"load_batch": {"dependency_bindings": {"data_manager": "nope"}}}, "load_batch"),
    # A session-wide one, a name nothing is registered under: the session's.
    ({"role_bindings": {"dataset": "nope"}, "load_batch": {}}, None),
    ({"lod_batch": {}, "load_batch": {}}, None),
])
def test_what_can_still_be_fixed_is_planned_anyway_when_asked_saying_where(tmp_path, config, where):
    graph = plan_execution_graph(_builtin(tmp_path, **config), keep_invalid_components=True)
    assert [call.node for call in graph.steps] == ["load_batch"]
    if where is None:
        assert len(graph.problems) == 1
    else:
        assert any("nope" in why for why in graph.node(where).unfilled) and graph.problems == ()


def test_a_session_config_that_does_not_read_is_the_sessions_problem_when_asked(tmp_path):
    config = _builtin(tmp_path, load_batch={})
    del config["session_config"]["max_iterations"]
    with pytest.raises(ValueError, match="max_iterations"):
        plan_execution_graph(config)
    graph = plan_execution_graph(config, keep_invalid_components=True)
    assert [call.node for call in graph.steps] == ["load_batch"]
    assert len(graph.problems) == 1 and graph.problems[0].startswith("session_config: ")


def test_what_can_never_be_right_is_still_refused_when_asked(tmp_path):
    # A hook bound to a resource's role: no config makes that right.
    with pytest.raises(ValueError, match="declared as Resource"):
        plan_execution_graph(_builtin(tmp_path, role_bindings={"dataset": "checkpointer"}, load_batch={}),
                             keep_invalid_components=True)


def test_a_default_instance_the_session_does_not_write_says_what_values_it_gets(tmp_path):
    graph = plan_execution_graph(_builtin(tmp_path, checkpointer={"checkpoint_every": 5}))
    defaults = {node.name: node.default_config for node in graph.nodes if node.default_config is not None}
    # Written, its own values are the session's; not written, its defaults are what it gets.
    assert defaults == {"data_recorder": {"scalars": {"call_every": 10}}}
    assert ExecutionGraph.from_json(graph.as_json()).node("data_recorder").default_config == {"scalars": {"call_every": 10}}
