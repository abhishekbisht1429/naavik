"""A session's execution graph as data: the components in the order they
run, what each needs and passes on, the calls of each phase, and the
bindings -- the same graph the session prints."""

from __future__ import annotations

from naavik.components import (
    ExecutionGraph,
    IterationHook,
    LifecycleHook,
    Resource,
    Step,
    activates,
    describe_execution_graph,
    format_execution_graph,
    hook,
    reads,
    requires_resource,
    resource,
    step,
    wraps,
    writes,
)
from naavik.session import TrainingSession


def _session(tmp_path, **top) -> TrainingSession:
    return TrainingSession({"session_config": {
        "rng_seed": 1, "sessions_dir": str(tmp_path), "max_iterations": 4, "device": "cpu",
        "components_package": "naavik.components.builtin", "show_execution_graph": False}, **top})


def _components():
    @resource("eg_store")
    class Store(Resource):
        def setup(self, session):
            pass

        def teardown(self, session):
            pass

    @resource("eg_cache")
    class Cache(Resource):
        def setup(self, session):
            pass

        def teardown(self, session):
            pass

    @hook("eg_timer")
    class Timer(LifecycleHook):
        call_every = 1

        def pre_session(self, session):
            pass

        def post_session(self, session):
            pass

        def pre_iteration_callback(self, session):
            pass

        def post_iteration_callback(self, session):
            pass

    @hook("eg_watch")
    @wraps("eg_timer")
    @activates("eg_cache")
    @reads("total")
    class Watch(IterationHook):
        call_every = 2

        def pre_iteration_callback(self, session):
            pass

        def post_iteration_callback(self, session, total):
            pass

    @step("eg_produce")
    @requires_resource("eg_store")
    @writes("total")
    class Produce(Step):
        def run(self, session):
            return 1

    @step("eg_consume")
    @reads("loss")
    class Consume(Step):
        def context_reads(self):
            return {"loss": "total"}

        def run(self, session, loss):
            pass

    return Store, Cache, Timer, Watch, Produce, Consume


def _built(tmp_path) -> TrainingSession:
    store, cache, timer, watch, produce, consume = _components()
    session = _session(tmp_path)
    session.register_resource(store())
    session.register_resource(cache())
    session.register_hook(timer())
    session.register_hook(watch())
    session.add_step(consume())
    session.add_step(produce())
    return session


def test_the_graph_lists_the_components_in_the_order_they_run(tmp_path):
    graph = _built(tmp_path).describe_execution_graph()

    assert isinstance(graph, ExecutionGraph)
    assert graph.session_type == "training" and graph.max_iterations == 4 and graph.epochs is None
    assert [node.id for node in graph.nodes if node.category == "step"] == ["Step.eg_produce", "Step.eg_consume"]
    produce = graph.node("eg_produce")
    assert (produce.component, produce.category, produce.cadence) == ("eg_produce", "step", None)
    assert graph.node("eg_watch").cadence == 2 and graph.node("eg_store").cadence is None


def test_each_phase_lists_its_calls_as_a_run_makes_them(tmp_path):
    graph = _built(tmp_path).describe_execution_graph()
    # The session's own defaults (event_emitter, checkpointer, ...) run too.
    calls = lambda phase: [(c.node, c.method) for c in phase if c.node.startswith("eg_")]  # noqa: E731

    assert calls(graph.setup) == [("eg_store", "setup"), ("eg_cache", "setup"), ("eg_timer", "pre_session")]
    assert calls(graph.pre_iteration) == [("eg_watch", "pre_iteration_callback"),
                                          ("eg_timer", "pre_iteration_callback")]
    assert calls(graph.steps) == [("eg_produce", "run"), ("eg_consume", "run")]
    assert calls(graph.post_iteration) == [("eg_timer", "post_iteration_callback"),
                                           ("eg_watch", "post_iteration_callback")]
    assert calls(graph.teardown) == [("eg_timer", "post_session"), ("eg_cache", "teardown"),
                                     ("eg_store", "teardown")]


def test_what_each_component_needs_and_passes_on_is_resolved_to_instances(tmp_path):
    graph = _built(tmp_path).describe_execution_graph()

    produce, consume, watch = graph.node("eg_produce"), graph.node("eg_consume"), graph.node("eg_watch")
    assert [(d.category, d.target) for d in produce.requires] == [("resource", "eg_store")]
    assert [(key.name, key.key, key.label) for key in produce.writes] == [("total", "total", "total")]
    assert [(key.name, key.key, key.label) for key in consume.reads] == [("loss", "total", "total (as loss)")]
    assert watch.wraps == ("eg_timer",) and watch.activates == ("Resource.eg_cache",)
    assert {(e.source, e.kind, e.target, e.asked) for e in graph.edges if e.source.startswith("eg_")} == {
        ("eg_produce", "requires", "eg_store", "eg_store"),
        ("eg_consume", "reads", "eg_produce", "total"),
        ("eg_watch", "reads", "eg_produce", "total"),
        ("eg_watch", "wraps", "eg_timer", "eg_timer"),
        ("eg_watch", "companion", "eg_cache", "eg_cache"),
    }
    (total,) = graph.dataflow
    assert (total.key, total.writer, total.readers) == ("total", "Step.eg_produce", ("Hook.eg_watch", "Step.eg_consume"))


def test_the_bindings_are_listed_with_the_consumers_a_session_wide_one_reaches(tmp_path):
    @resource("eg_pool")
    class Pool(Resource):
        def setup(self, session):
            pass

        def teardown(self, session):
            pass

    @step("eg_user")
    @requires_resource("eg_pool")
    class User(Step):
        def run(self, session):
            pass

    session = _session(tmp_path, role_bindings={"eg_shared": "eg_pool"}, **{
        "eg_pool#a": {}, "eg_pool#b": {}, "eg_user": {"dependency_bindings": {"eg_pool": "eg_pool#b"}}})

    graph = session.describe_execution_graph()

    assert [(b.role, b.target, b.local_to) for b in graph.role_bindings] == [("eg_shared", "eg_pool", ())]
    assert [(b.consumer, b.role, b.target) for b in graph.consumer_bindings] == [("eg_user", "eg_pool", "eg_pool#b")]
    assert [(d.category, d.target) for d in graph.node("eg_user").requires] == [("resource", "eg_pool#b")]
    assert graph.node("eg_pool#a").component == "eg_pool"


def test_the_text_is_the_graph_as_a_session_prints_it(tmp_path):
    session = _built(tmp_path)
    graph = session.describe_execution_graph()

    assert session.execution_graph() == graph.text()
    assert format_execution_graph(
        resources=session.get_all_resources(), hooks=session.get_all_hooks(), steps=session.get_all_steps(),
        max_iterations=4) == describe_execution_graph(
        resources=session.get_all_resources(), hooks=session.get_all_hooks(), steps=session.get_all_steps(),
        max_iterations=4).text()
    assert "  total: Step.eg_produce -> Hook.eg_watch, Step.eg_consume" in graph.text()
    assert "Step.eg_consume.run() [reads: total (as loss)]" in graph.text()


def test_each_hook_says_its_tier_built_or_planned_and_the_outermost_are_called_first(tmp_path):
    from naavik.session import plan_execution_graph

    graph = _built(tmp_path).describe_execution_graph()
    planned = plan_execution_graph({"session_config": {
        "rng_seed": 1, "sessions_dir": str(tmp_path), "max_iterations": 4, "device": "cpu",
        "components_package": "naavik.components.builtin"}})

    for described in (graph, planned, ExecutionGraph.from_json(graph.as_json())):
        assert described.node("checkpointer").tier == "outermost"
        assert all(node.tier is None for node in described.nodes if node.category != "hook")
        tiers = [described.node(call.node).tier for call in described.pre_iteration]
        assert tiers == sorted(tiers, key=["outermost", "default"].index), tiers
    assert graph.node("eg_watch").tier == "default" and graph.node("eg_timer").tier == "default"
