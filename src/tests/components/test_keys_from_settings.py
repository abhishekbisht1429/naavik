"""The context keys a component reads and writes, said by its class from its
settings (`reads(cls, cfg)`, `writes(cls, cfg)`): the same before anything is
built as in a running session, and as far as the settings are known."""

from __future__ import annotations

import warnings
from dataclasses import dataclass, field

import pytest

from naavik.components import (
    IterationHook,
    Resource,
    Step,
    configuration_schema,
    hook,
    reads,
    requires_resource,
    resource,
    step,
    writes,
)
from naavik.session import TrainingSession, check_session_config, plan_execution_graph

ASKED = "ask_at_launch"


@dataclass
class LossConfig:
    out_key: str = "loss"
    weight: float = 1.0
    metrics_key: str | None = None
    parts: dict = field(default_factory=dict)

    def __post_init__(self):
        if self.weight <= 0:
            raise ValueError("weight must be positive")
        self.out_key = self.out_key.strip()


ran: list = []


@pytest.fixture(autouse=True)
def _steps():
    """load -> model_step -> (a loss step) -> use_loss; the registry is reset per test."""
    ran.clear()

    @step("kf_load")
    @writes("batch")
    class Load(Step):
        def run(self, session):
            return 1

    @step("kf_model")
    @reads("batch")
    @writes("prediction")
    class Model(Step):
        def run(self, session, batch):
            return batch + 1

    @step("kf_use")
    @reads("loss")
    class Use(Step):
        def run(self, session, loss):
            ran.append(loss)

    @step("kf_after")
    @reads("used")
    class After(Step):
        def run(self, session, used):
            pass


def _loss(**members):
    """The registered step `kf_loss`: reads `prediction` (declared), and what `members` add or replace."""
    class Loss(Step):
        def run(self, session, prediction):
            return prediction * 10

    cls = type(Step)("Loss", (Loss,), {"__module__": __name__, **members})
    return step("kf_loss")(reads("prediction")(configuration_schema(LossConfig)(cls)))


def _config(tmp_path, loss=None, **components):
    return {"session_config": {"rng_seed": 1, "sessions_dir": str(tmp_path), "max_iterations": 2, "device": "cpu",
                               "components_package": "naavik.components.builtin", "show_execution_graph": False},
            # Written in an order that says nothing of the one they run in.
            "kf_use": {}, "kf_loss": loss or {}, "kf_model": {}, "kf_load": {}, **components}


def _order(graph):
    return [call.node for call in graph.steps]


def _pending(graph):
    return {node.name: node.order_unknown for node in graph.nodes if node.order_unknown}


def _keys(node):
    return [key.key for key in node.reads], [key.key for key in node.writes]


IN_ORDER = ["kf_load", "kf_model", "kf_loss", "kf_use"]


def test_keys_from_settings_order_the_plan_the_session_and_what_it_passes(tmp_path):
    _loss(writes=classmethod(lambda cls, cfg: {"total": cfg.out_key}))
    config = _config(tmp_path, {"out_key": " loss "})       # the schema's own work on it counts

    planned, session = plan_execution_graph(config), TrainingSession(config)
    with session:
        next(session)

    assert _order(planned) == _order(session.describe_execution_graph()) == IN_ORDER
    assert _keys(planned.node("kf_loss")) == (["prediction"], ["loss"])
    assert ran == [20]
    assert check_session_config(config).problems == []


def test_two_instances_each_use_their_own_settings(tmp_path):
    _loss(writes=classmethod(lambda cls, cfg: {"total": cfg.out_key}))
    config = _config(tmp_path, {"out_key": "loss"}, **{"kf_loss#other": {"out_key": "used"}, "kf_after": {}})

    for graph in (plan_execution_graph(config), TrainingSession(config).describe_execution_graph()):
        assert _keys(graph.node("kf_loss"))[1] == ["loss"]
        assert _keys(graph.node("kf_loss#other"))[1] == ["used"]


def test_without_a_schema_the_settings_are_none(tmp_path):
    given = []

    @step("kf_bare")
    class Bare(Step):
        @classmethod
        def reads(cls, cfg):
            given.append(cfg)
            return {"value": "prediction"}

        def run(self, session, value):
            pass

    _loss(writes=classmethod(lambda cls, cfg: {"total": "loss"}))
    graph = plan_execution_graph(_config(tmp_path, kf_bare={}))
    assert set(given) == {None} and _keys(graph.node("kf_bare"))[0] == ["prediction"]


@pytest.mark.parametrize("loss", [
    {"weight": ASKED},                  # asked at launch, and not what the keys come from
    {"weight": -1.0},                   # refused by the schema's own check
    {"no_such_setting": 1},             # refused before it
    {"parts": {"scale": ASKED}},        # asked inside a mapping
])
def test_a_setting_that_cannot_be_read_hides_no_key_that_does_not_depend_on_it(tmp_path, loss):
    _loss(writes=classmethod(lambda cls, cfg: {"total": cfg.out_key}))
    graph = plan_execution_graph(_config(tmp_path, loss), keep_invalid_components=True)
    node = graph.node("kf_loss")
    assert _order(graph) == IN_ORDER and _pending(graph) == {}
    assert _keys(node) == (["prediction"], ["loss"]) and node.keys_unknown is None


def test_a_key_asked_at_launch_leaves_its_readers_places_unknown_and_nothing_wrong(tmp_path):
    _loss(writes=classmethod(lambda cls, cfg: {"total": cfg.out_key}))
    config = _config(tmp_path, {"out_key": ASKED})
    graph = plan_execution_graph(config, keep_invalid_components=True)

    node = graph.node("kf_loss")
    assert "out_key" in node.keys_unknown and "asked at launch" in node.keys_unknown and node.keys_at_launch
    assert _keys(node) == (["prediction"], [])          # what it declares it reads still places it
    assert set(_pending(graph)) == {"kf_use"}
    assert "'loss'" in _pending(graph)["kf_use"] and "kf_loss" in _pending(graph)["kf_use"]

    check = check_session_config(config)
    assert check.problems == [] and any("kf_loss" in note and "out_key" in note for note in check.notes)


def test_a_key_that_is_refused_is_said_to_be_missing_or_unreadable(tmp_path):
    _loss(writes=classmethod(lambda cls, cfg: {"total": f"{cfg.parts['name']}"}))
    graph = plan_execution_graph(_config(tmp_path, {"parts": {"name": ASKED}}), keep_invalid_components=True)
    assert "parts.name" in graph.node("kf_loss").keys_unknown

    @dataclass
    class Required:
        key: str

    @step("kf_required")
    @configuration_schema(Required)
    class NeedsKey(Step):
        @classmethod
        def reads(cls, cfg):
            return {"value": cfg.key}

        def run(self, session, value):
            pass

    graph = plan_execution_graph(_config(tmp_path, kf_required={}), keep_invalid_components=True)
    node = graph.node("kf_required")
    assert "key, which is missing" in node.keys_unknown and not node.keys_at_launch and node.config_problem
    assert _pending(graph)["kf_required"] == node.keys_unknown


def test_what_runs_after_a_step_whose_place_is_unknown_is_unknown_too(tmp_path):
    _loss(writes=classmethod(lambda cls, cfg: {"total": cfg.out_key}))

    @step("kf_use_more")
    @reads("loss")
    @writes("used")
    class More(Step):
        def run(self, session, loss):
            return 1

    graph = plan_execution_graph(_config(tmp_path, {"out_key": ASKED}, kf_use_more={}, kf_after={}),
                                 keep_invalid_components=True)
    pending = _pending(graph)
    assert set(pending) == {"kf_use", "kf_use_more", "kf_after"}
    assert "runs after kf_use_more" in pending["kf_after"]


def test_a_prerequisites_settings_can_decide_a_key(tmp_path):
    @dataclass
    class Names:
        key: str = "prediction"

    @resource("kf_names")
    @configuration_schema(Names)
    class NamesResource(Resource):
        def setup(self, session):
            pass

        def teardown(self, session):
            pass

    @step("kf_named")
    @requires_resource("kf_names")
    class Named(Step):
        @classmethod
        def reads(cls, cfg, dependency_cfgs):
            return {"value": dependency_cfgs["kf_names"].key}

        def run(self, session, value):
            pass

    _loss(writes=classmethod(lambda cls, cfg: {"total": "loss"}))
    config = _config(tmp_path, kf_names={"key": "loss"}, kf_named={})
    for graph in (plan_execution_graph(config), TrainingSession(config).describe_execution_graph()):
        assert _keys(graph.node("kf_named"))[0] == ["loss"]
    asked = plan_execution_graph(_config(tmp_path, kf_names={"key": ASKED}, kf_named={}), keep_invalid_components=True)
    assert asked.node("kf_named").keys_at_launch and "key" in asked.node("kf_named").keys_unknown


# -- what the check finds before anything is built ----------------------------------------


def _metric_schedule(tmp_path, key):
    return _config(tmp_path, ddp={"world_size": 1}, forward_context={}, backward={}, optimizer_step={}, optimizer={
        "optimizer": {"name": "SGD", "kwargs": {"lr": 0.1}},
        "lr_scheduler": {"stages": [{"name": "ReduceLROnPlateau", "kwargs": {}}], "metric_key": key}})


def test_a_schedules_metric_that_nothing_writes_is_found_by_the_check(tmp_path):
    _loss(writes=classmethod(lambda cls, cfg: {"total": "loss"}))

    @resource("model")
    class Model(Resource):
        def setup(self, session):
            pass

        def teardown(self, session):
            pass

    found = check_session_config(_metric_schedule(tmp_path, "prediction"))
    assert found.problems == []
    (problem,) = check_session_config(_metric_schedule(tmp_path, "nobody_writes_it")).problems
    assert "optimizer_step reads" in problem and "'nobody_writes_it'" in problem


def test_the_check_finds_every_key_problem_building_would_refuse(tmp_path):
    _loss(writes=classmethod(lambda cls, cfg: {"total": cfg.out_key}))
    config = _config(tmp_path, {"out_key": "los"})
    with pytest.raises(RuntimeError, match="'loss', which no step or hook writes"):
        TrainingSession(config)
    (problem,) = check_session_config(config).problems
    assert "'loss', which no step or hook writes" in problem

    twice = check_session_config(_config(tmp_path, {"out_key": "prediction"})).problems
    assert any("written by both" in problem for problem in twice)

    @step("kf_alone")
    class Alone(Step):
        def run(self, session):
            pass

    (alone,) = check_session_config(_config(tmp_path, {}, kf_alone={})).problems
    assert "no place in the iteration" in alone and "kf_alone" in alone


# -- saying it twice, or not so that it counts --------------------------------------------


def test_a_class_declaring_and_defining_the_same_side_is_refused():
    with pytest.raises(TypeError, match=r"both @writes and writes\(cls, cfg\)"):
        @writes("loss")
        class Both(Step):
            @classmethod
            def writes(cls, cfg):
                return {"loss": "loss"}

            def run(self, session):
                return 1


@pytest.mark.parametrize("member", [["prediction"], lambda self: None, classmethod(lambda cls: None),
                                    staticmethod(lambda cfg: None), classmethod(lambda cls, path: None)])
def test_an_attribute_of_that_name_that_is_not_the_method_is_ignored_with_a_warning(tmp_path, member):
    with pytest.warns(FutureWarning, match=r"Loss\.reads does not say what the component reads"):
        cls = type(Step)("Loss", (Step,), {"reads": member, "run": lambda self, session, prediction: 1})
    step("kf_loss")(writes("loss")(reads("prediction")(cls)))
    assert _order(plan_execution_graph(_config(tmp_path))) == IN_ORDER


def test_a_resource_may_call_anything_reads():
    with warnings.catch_warnings():
        warnings.simplefilter("error")

        class Counter(Resource):
            reads = 0

            def setup(self, session):
                pass

            def teardown(self, session):
                pass


# -- the earlier form, context_reads(self) and context_writes(self) ----------------------


def _former(tmp_path, **members):
    _loss(**members)
    return _config(tmp_path)


def test_the_earlier_form_still_works_with_a_warning_when_built(tmp_path):
    config = _former(tmp_path, context_writes=lambda self: {"total": self.cfg.out_key})
    with pytest.warns(FutureWarning, match=r"Loss\.context_writes\(\) is deprecated: define writes\(cls, cfg\)"):
        session = TrainingSession(config)
    with session:
        next(session)
    assert ran == [20] and _order(session.describe_execution_graph()) == IN_ORDER

    graph = plan_execution_graph(config)
    assert _order(graph) == IN_ORDER
    (said,) = graph.node("kf_loss").code_deprecations
    assert "context_writes() is deprecated" in said
    assert any(said == note for note in check_session_config(config).notes)
    assert graph.node("kf_model").code_deprecations == ()


def test_what_only_the_constructor_sets_is_said_with_where_and_what_to_do_and_hides_no_declared_read(tmp_path):
    def init(self):
        Step.__init__(self)
        self.total = "loss"

    config = _former(tmp_path, __init__=init, context_writes=lambda self: {"total": self.total})
    graph = plan_execution_graph(config)
    node = graph.node("kf_loss")
    for said in ("context_writes()", "test_keys_from_settings.py", "self.total", "writes(cls, cfg)", "@writes"):
        assert said in node.keys_unknown
    assert not node.keys_at_launch
    assert _keys(node) == (["prediction"], []) and set(_pending(graph)) == {"kf_use"}
    assert graph.from_json(graph.as_json()) == graph
    # Built, it is there; the check says it could not be told, and refuses nothing for it.
    check = check_session_config(config)
    assert check.problems == [] and any("self.total" in note for note in check.notes)
    with pytest.warns(FutureWarning):
        assert _order(TrainingSession(config).describe_execution_graph()) == IN_ORDER


def test_a_declaration_the_earlier_form_hides_is_said(tmp_path):
    cls = _loss(context_writes=lambda self: {"total": "loss"})
    writes("nothing")(cls)
    said = plan_execution_graph(_config(tmp_path)).node("kf_loss").code_deprecations
    assert any("@writes on Loss has no effect" in one for one in said)


def test_asking_a_component_by_the_earlier_name_still_answers_with_a_warning(tmp_path):
    _loss(writes=classmethod(lambda cls, cfg: {"total": cfg.out_key}))
    session = TrainingSession(_config(tmp_path))
    loss = next(item for item in session.get_all_steps() if item.name == "kf_loss")
    with pytest.warns(FutureWarning, match=r"context_writes\(\) is deprecated"):
        assert loss.context_writes() == {"total": "loss"}
    with pytest.warns(FutureWarning):
        assert loss.context_reads() == {"prediction": "prediction"}


def test_an_earlier_override_may_still_add_to_its_parents_keys(tmp_path):
    def context_reads(self):
        return {**super(type(self), self).context_reads(), "batch": "batch"}

    parent = _loss(writes=classmethod(lambda cls, cfg: {"total": "loss"}))
    child = type(Step)("Child", (parent,), {"context_reads": context_reads,
                                           "run": lambda self, session, prediction, batch: prediction})
    step("kf_child")(child)
    config = _config(tmp_path, kf_child={})
    del config["kf_loss"]
    with pytest.warns(FutureWarning):
        graph = plan_execution_graph(config)
    assert _keys(graph.node("kf_child")) == (["prediction", "batch"], ["loss"])


def test_a_class_with_both_forms_uses_the_current_one_and_is_not_deprecated(tmp_path):
    _loss(context_writes=lambda self: {"total": "wrong"}, writes=classmethod(lambda cls, cfg: {"total": "loss"}))
    graph = plan_execution_graph(_config(tmp_path))
    assert _order(graph) == IN_ORDER and graph.node("kf_loss").code_deprecations == ()


def test_a_hooks_keys_come_from_its_settings_too(tmp_path):
    @dataclass
    class Watched:
        key: str = "loss"

    @hook("kf_watch")
    @configuration_schema(Watched)
    class Watch(IterationHook):
        call_every = 1

        @classmethod
        def reads(cls, cfg):
            return {"value": cfg.key}

        def pre_iteration_callback(self, session):
            pass

        def post_iteration_callback(self, session, value):
            ran.append(("watched", value))

    _loss(writes=classmethod(lambda cls, cfg: {"total": "loss"}))
    with TrainingSession(_config(tmp_path, kf_watch={"key": "prediction"})) as session:
        next(session)
    assert ran == [20, ("watched", 2)]


@pytest.mark.parametrize("loss", [{}, {"weight": ASKED}])
def test_a_class_with_methods_missing_is_placed_and_refused_saying_which(tmp_path, loss):
    step("kf_loss")(reads("prediction")(writes("loss")(configuration_schema(LossConfig)(type(Step)("Unfinished", (Step,), {})))))
    config = _config(tmp_path, loss)
    graph = plan_execution_graph(config, keep_invalid_components=True)
    assert _order(graph) == IN_ORDER
    (problem,) = check_session_config(config).problems
    assert problem == graph.node("kf_loss").config_problem
    assert "Unfinished does not define run()" in problem
    with pytest.raises(TypeError):
        plan_execution_graph(config)
