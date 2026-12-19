"""Restoring a checkpoint written before a component declared a
prerequisite: the prerequisite is built fresh when that is exactly what the
checkpoint would have held, and refused otherwise."""

from __future__ import annotations

import pytest

from naavik.components import Hook, Resource, Stateful, hook, requires_resource, resource
from naavik.components.builtin import CheckpointSaved, Checkpointer
from naavik.session import TrainingSession
from tests.test_utils import build_session


class Plain(Resource):
    def setup(self, session):
        pass

    def teardown(self, session):
        pass


def declare(*, leaf_needs_config=False, leaf_holds_state=False):
    """`mr_consumer` requires `mr_middle`, which requires `mr_leaf`."""
    if leaf_needs_config:
        @resource("mr_leaf")
        class Leaf(Plain):
            def __init__(self, config):
                self.size = config["size"]
    elif leaf_holds_state:
        @resource("mr_leaf")
        class Leaf(Plain, Stateful):
            def get_state(self):
                return {}

            def set_state(self, state):
                pass
    else:
        @resource("mr_leaf")
        class Leaf(Plain):
            pass

    @requires_resource("mr_leaf")
    @resource("mr_middle")
    class Middle(Plain):
        pass

    @requires_resource("mr_middle")
    @hook("mr_consumer")
    class Consumer(Hook):
        def __init__(self, config):
            pass


def written_before_the_requirements(tmp_path, **leaf) -> dict:
    """A checkpoint's state as it was before `mr_consumer` required
    anything: neither prerequisite is in it."""
    config = {"mr_consumer": {}}
    if leaf.get("leaf_needs_config"):
        config["mr_leaf"] = {"size": 3}
    state = build_session(tmp_path, config).get_state()
    for name in ("mr_middle", "mr_leaf"):
        state["components_state"].pop(name)
    return state


def component(session, name):
    (found,) = [c for c in [*session.get_all_hooks(), *session.get_all_resources()]
                if c.name == name]
    return found


def test_a_requirement_that_needs_no_config_and_holds_no_state_is_built_fresh(tmp_path):
    declare()
    restored = TrainingSession.from_state(written_before_the_requirements(tmp_path))

    middle = component(restored, "mr_consumer").get_dependency("mr_middle")
    assert middle is component(restored, "mr_middle")
    assert middle.get_dependency("mr_leaf") is component(restored, "mr_leaf")   # its own, too


def test_a_requirement_that_needs_config_is_still_refused(tmp_path):
    declare(leaf_needs_config=True)
    state = written_before_the_requirements(tmp_path, leaf_needs_config=True)
    with pytest.raises(ValueError, match=r"'mr_middle' requires 'mr_leaf'.*cannot be built "
                                         r"fresh: Component 'mr_leaf' has no entry in this session"):
        TrainingSession.from_state(state)


def test_a_requirement_that_holds_state_is_still_refused(tmp_path):
    declare(leaf_holds_state=True)
    state = written_before_the_requirements(tmp_path)
    with pytest.raises(ValueError, match="cannot be built fresh: it holds state"):
        TrainingSession.from_state(state)


# The checkpointer --------------------------------------------------------------------------


def saved_events(session) -> list:
    found, cursor = [], None
    while True:
        result = session.events.read(cursor)
        found.extend(result.events)
        cursor = result.cursor
        if not result.events:
            return [e for e in found if e.type == "checkpoint.saved"]


def test_each_checkpoint_is_recorded_in_the_sessions_events(tmp_path):
    session = build_session(tmp_path, {"checkpointer": {"checkpoint_every": 1,
                                                        "checkpoint_first": True}})
    with session:
        next(session)
        next(session)

    recorded = [CheckpointSaved(**e.data) for e in saved_events(session)]
    assert [saved.iteration for saved in recorded] == [1, 2]
    restored = Checkpointer.load_checkpoint(recorded[-1].path)
    assert restored.iteration == 2


def test_a_checkpoint_from_before_the_event_emitter_resumes_and_records(tmp_path):
    session = build_session(tmp_path, {"checkpointer": {"checkpoint_every": 1,
                                                        "checkpoint_first": True}})
    state = session.get_state()
    state["components_state"].pop("event_emitter")        # as written before it existed
    restored = TrainingSession.from_state(state)
    with restored:
        next(restored)
    assert [e.data["iteration"] for e in saved_events(restored)] == [1]
