"""Hook tiers: hooks run around the steps tier by tier, the outermost
first, so the checkpointer (the framework's outermost hook) saves only once
every other hook is done with the iteration."""

from __future__ import annotations

import pathlib

import pytest

from naavik.components import HookTier, LifecycleHook, Stateful, hook, wraps
from naavik.components.builtin import Checkpointer
from tests.test_utils import build_session


class Probe(LifecycleHook):
    call_every = 1

    def __init__(self, config):
        self.seen: list[str] = []

    def pre_session(self, session):
        pass

    def post_session(self, session):
        pass

    def pre_iteration_callback(self, session):
        pass

    def post_iteration_callback(self, session):
        pass


def checkpoints(session) -> list[pathlib.Path]:
    return sorted(pathlib.Path(session.session_config.session_dir, "checkpoints").glob("*"))


def test_the_checkpointer_saves_after_every_other_hook_is_done(tmp_path):
    @hook("tier_counter")
    class Counter(Probe, Stateful):
        """Changes its state after the steps; registered after the checkpointer."""

        def __init__(self, config):
            super().__init__(config)
            self.count = 0

        def post_iteration_callback(self, session):
            self.count += 1

        def get_state(self):
            return {"count": self.count}

        def set_state(self, state):
            self.count = state["count"]

    session = build_session(tmp_path, {"tier_counter": {},
                                       "checkpointer": {"checkpoint_every": 1,
                                                        "checkpoint_first": True}})
    with session:
        next(session)
    (saved,) = checkpoints(session)
    restored = Checkpointer.load_checkpoint(saved)
    (counter,) = [h for h in restored.get_all_hooks() if h.name == "tier_counter"]
    assert counter.count == 1                     # the iteration's update is in it


def test_an_outer_tier_is_set_up_first(tmp_path):
    @hook("tier_watcher")
    class Watcher(Probe):
        def pre_session(self, session):
            directory = pathlib.Path(session.session_config.session_dir, "checkpoints")
            self.seen.append(f"checkpoints ready: {directory.is_dir()}")

    session = build_session(tmp_path, {"tier_watcher": {}})
    with session:
        (watcher,) = [h for h in session.get_all_hooks() if h.name == "tier_watcher"]
        assert watcher.seen == ["checkpoints ready: True"]      # the checkpointer's pre_session ran


def test_hooks_of_one_tier_keep_their_order(tmp_path):
    order = []

    def recording(name):
        @hook(name)
        class Recording(Probe):
            def pre_iteration_callback(self, session):
                order.append(("pre", name))

            def post_iteration_callback(self, session):
                order.append(("post", name))

    recording("tier_first")
    recording("tier_second")
    session = build_session(tmp_path, {"tier_first": {}, "tier_second": {}})
    with session:
        next(session)
    assert order == [("pre", "tier_first"), ("pre", "tier_second"),
                     ("post", "tier_second"), ("post", "tier_first")]


def test_the_outermost_tier_is_the_frameworks_own():
    with pytest.raises(ValueError, match="cannot be registered in HookTier.OUTERMOST"):
        @hook("tier_users_outermost", tier=HookTier.OUTERMOST)
        class UsersOutermost(Probe):
            pass


def test_a_tier_must_be_a_hook_tier():
    with pytest.raises(TypeError, match="tier must be a HookTier"):
        hook("tier_wrong", tier="outermost")


def framework_hook(name, **registration):
    """A hook declared as if in the framework: the only way a test reaches
    the checks the outermost tier's own hooks are held to."""
    cls = type(name, (Probe,), {"__module__": "naavik.tests_only"})
    return hook(name, **registration)(cls)


def test_a_class_runs_in_one_tier():
    probe = framework_hook("tier_one_class", tier=HookTier.OUTERMOST)
    with pytest.raises(ValueError, match="already registered in HookTier.OUTERMOST"):
        hook("tier_one_class_again")(probe)


def test_a_hook_cannot_wrap_one_of_an_outer_tier(tmp_path):
    framework_hook("tier_outer", tier=HookTier.OUTERMOST)
    hook("tier_inner")(wraps("tier_outer")(type("Inner", (Probe,), {})))

    with pytest.raises(RuntimeError, match="'tier_outer' is in HookTier.OUTERMOST.*"
                                           "'tier_inner'"):
        build_session(tmp_path, {"tier_inner": {}, "tier_outer": {}})


def test_an_outer_hook_may_wrap_an_inner_one(tmp_path):
    hook("tier_inner")(type("Inner", (Probe,), {}))
    framework_hook("tier_outer", tier=HookTier.OUTERMOST)
    wrapped = wraps("tier_inner")
    hook("tier_wrapping", tier=HookTier.OUTERMOST)(
        wrapped(type("Wrapping", (Probe,), {"__module__": "naavik.tests_only"})))
    build_session(tmp_path, {"tier_inner": {}, "tier_wrapping": {}})
