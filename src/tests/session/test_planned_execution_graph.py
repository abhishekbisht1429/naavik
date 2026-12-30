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
    singleton,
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


def _step(name, read=(), written=(), **attributes):
    """A registered step reading and writing those keys."""
    def run(self, session, **values):
        return 1

    cls = type(f"_{name}", (Step,), {"run": run, **attributes})
    for keys, declare in ((read, reads), (written, writes)):
        if keys:
            cls = declare(*keys)(cls)
    return step(name)(cls)


def _refused(tmp_path, **components):
    """The graph planned to be fixed of a session building refuses, and what refuses it on each component."""
    config = _config(tmp_path, **components)
    with pytest.raises((RuntimeError, TypeError, ValueError)):
        plan_execution_graph(config)
    graph = plan_execution_graph(config, keep_invalid_components=True)
    assert ExecutionGraph.from_json(graph.as_json()) == graph and graph.text()
    return graph, {node.name: node.refused for node in graph.nodes if node.refused}


def test_a_key_two_steps_write_is_said_on_both_and_its_reader_is_drawn_after_both(tmp_path):
    _step("tw_load", written=("image", "mask"))
    _step("tw_union", read=("image",), written=("mask",))
    _step("tw_loss", read=("mask",))
    graph, refused = _refused(tmp_path, tw_loss={}, tw_load={}, tw_union={})
    assert set(refused) == {"tw_load", "tw_union"}
    assert all("'mask' is written by both" in why for found in refused.values() for why in found)
    assert [call.node for call in graph.steps] == ["tw_load", "tw_union", "tw_loss"]
    assert {edge.target for edge in graph.edges if edge.source == "tw_loss" and edge.asked == "mask"} == {"tw_load", "tw_union"}


def test_two_writers_of_a_key_one_of_them_after_its_reader_are_no_cycle_too(tmp_path):
    _step("tr_load", written=("mask",))
    _step("tr_grow", read=("mask",), written=("grown",))
    _step("tr_fix", read=("grown",), written=("mask",))
    graph, refused = _refused(tmp_path, tr_load={}, tr_grow={}, tr_fix={})
    assert set(refused) == {"tr_load", "tr_fix"} and not any("Cyclic" in why for found in refused.values() for why in found)
    assert [call.node for call in graph.steps] == ["tr_load", "tr_grow", "tr_fix"]


def test_a_cycle_is_said_on_each_step_in_it_only(tmp_path):
    _step("cy_a", read=("b",), written=("a",))
    _step("cy_b", read=("a",), written=("b",))
    _step("cy_after", read=("a",))
    graph, refused = _refused(tmp_path, cy_a={}, cy_b={}, cy_after={})
    assert set(refused) == {"cy_a", "cy_b"} and all("Cyclic dependency" in found[0] for found in refused.values())
    assert {call.node for call in graph.steps} == {"cy_a", "cy_b", "cy_after"}


def test_what_one_component_is_refused_for_is_said_on_it(tmp_path):
    _step("on_source", written=("image",))
    _step("on_place", read=("image",), written=("other",), call_every=2)
    _step("on_slow", read=("tick",))
    graph, refused = _refused(tmp_path, on_source={}, on_place={}, on_slow={}, pg_tick={})
    assert set(refused) == {"on_place", "on_slow"}
    assert "call_every=2" in refused["on_place"][0] and "only every 3 iterations" in refused["on_slow"][0]


def test_a_dependency_several_instances_could_fill_is_left_out_saying_so(tmp_path):
    config = _config(tmp_path, **{"pg_store#a": {}, "pg_store#b": {}, "pg_produce": {}})
    del config["pg_store"]      # an instance of the name asked is the one meant
    with pytest.raises(RuntimeError, match="2 active components implement"):
        plan_execution_graph(config)
    graph = plan_execution_graph(config, keep_invalid_components=True)
    (why,) = graph.node("pg_produce").unfilled
    assert "2 active components implement" in why
    assert {"pg_store#a", "pg_store#b"} <= {node.name for node in graph.nodes}


def test_a_component_allowed_once_held_twice_is_said_on_each(tmp_path):
    @singleton
    @resource("on_only")
    class _Only(Resource):
        def setup(self, session):
            pass

        def teardown(self, session):
            pass

    _, refused = _refused(tmp_path, **{"on_only#a": {}, "on_only#b": {}})
    assert set(refused) == {"on_only#a", "on_only#b"}


@pytest.mark.parametrize("broken, why", [
    ({"pg_consume": 3}, "'pg_consume' is not a mapping"),
    ({"pg_consume": {"dependency_bindings": "pg_store"}}, "must be a mapping of role names"),
    ({"role_bindings": "pg_store"}, "'role_bindings' must be a mapping"),
    ({"role_bindings": {"pg_produce": "pg_store"}}, "changes the component category"),
    ({"hooks": {"pg_consume": {}}}, "is listed under 'hooks'"),
])
def test_an_entry_that_does_not_read_leaves_the_rest_planned(tmp_path, broken, why):
    config = _config(tmp_path, pg_produce={}, **broken)
    with pytest.raises((TypeError, ValueError)):
        plan_execution_graph(config)
    graph = plan_execution_graph(config, keep_invalid_components=True)
    assert "pg_produce" in {node.name for node in graph.nodes}
    assert any(why in problem for problem in graph.problems)
