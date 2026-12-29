"""A component whose constructor takes no `config`: naavik parses its
configuration into `self._cfg` before the constructor runs."""

import copy
import dataclasses
import pickle
import warnings
from dataclasses import dataclass

import pytest
import torch
from torch import nn

from naavik.components import (
    ExtendableComponent,
    ModuleResource,
    Resource,
    component_config_problems,
    configuration_schema,
    requires_resource,
    resource,
)
from naavik.components.builtin.checkpointing import Checkpointer
from naavik.components.builtin.distributed import DDPResource
from naavik.components.builtin.transformer.components import ConvPatchEmbedding
from naavik.session import TrainingSession
from tests.test_utils import build_session


@dataclass(frozen=True)
class _Sizes:
    width: int
    heads: int = 2


class _Plain(Resource):
    def setup(self, session):
        pass

    def teardown(self, session):
        pass


@configuration_schema(_Sizes)
class _Encoder(ModuleResource):
    def __init__(self):
        self.width_seen_first = self._cfg.width        # before super().__init__()
        super().__init__()
        self.net = nn.Linear(self._cfg.width, self._cfg.heads)


def _registered():
    @resource("given_encoder")
    class Encoder(_Encoder):
        pass

    @requires_resource("given_encoder")
    @resource("given_head")
    @configuration_schema(_Sizes)
    class Head(ModuleResource):
        def __init__(self):
            super().__init__()
            self.net = nn.Linear(self.get_dependency("given_encoder").net.out_features, self._cfg.width)

    return Encoder, Head


def _component(session, name):
    return next(component for component in session.get_all_resources() if component.name == name)


def test_the_constructor_reads_its_parsed_configuration():
    encoder = _Encoder({"width": 4})
    assert encoder._cfg == _Sizes(4) and encoder.width_seen_first == 4
    assert encoder.net.in_features == 4
    assert encoder.config == {"width": 4}              # as it was given
    assert _Encoder(config={"width": 4})._cfg == _Sizes(4)


@pytest.mark.parametrize("config, problem", [({"wdth": 4}, "unknown keys"), ({}, "missing required keys")])
def test_a_wrong_configuration_is_refused_before_the_constructor_runs(config, problem):
    ran = []

    @configuration_schema(_Sizes)
    class Recorded(_Plain):
        def __init__(self):
            ran.append(True)
            super().__init__()

    with pytest.raises(ValueError, match=problem):
        Recorded(config)
    assert not ran
    with pytest.raises(TypeError, match="config must be a mapping; got None"):
        Recorded(None)


def test_a_session_builds_it_and_restores_it(tmp_path):
    _registered()
    session = build_session(tmp_path, {"given_encoder": {"width": 4}, "given_head": {"width": 6}})
    head = _component(session, "given_head")
    assert (head.net.in_features, head.net.out_features) == (2, 6)

    restored = TrainingSession.from_state(pickle.loads(pickle.dumps(session.get_state())))
    for name in ("given_encoder", "given_head"):
        before, after = _component(session, name), _component(restored, name)
        assert after._cfg == before._cfg and after.config == before.config
        torch.testing.assert_close(after.net.weight, before.net.weight)


@pytest.mark.parametrize("copied", [copy.deepcopy, lambda component: pickle.loads(pickle.dumps(component))])
def test_it_is_pickled_and_copied(copied):
    encoder = _Encoder({"width": 4})
    again = copied(encoder)
    assert again._cfg == _Sizes(4) and again.config == {"width": 4}
    torch.testing.assert_close(again.net.weight, encoder.net.weight)


def test_a_component_without_settings_needs_no_schema(tmp_path):
    @resource("given_nothing")
    class Nothing(_Plain):
        def __init__(self):
            super().__init__()
            self.built = True

    @requires_resource("given_nothing")
    @resource("given_nothing_user")
    class User(_Plain):
        pass

    assert _component(build_session(tmp_path, {"given_nothing": {}}), "given_nothing").built
    # Needed by another component, it needs no entry of its own.
    assert _component(build_session(tmp_path, {"given_nothing_user": {}}), "given_nothing").built

    # What nothing would read is refused, also where a session is only checked.
    with pytest.raises(TypeError, match=r"Nothing takes no configuration.*@configuration_schema"):
        Nothing({"width": 4})
    [problem] = component_config_problems(Nothing, {"width": 4})
    assert "Nothing takes no configuration" in problem
    assert component_config_problems(Nothing, {}) == ()


def test_options_by_keyword_go_to_the_constructor():
    @configuration_schema(_Sizes)
    class WithRank(_Plain):
        def __init__(self, *, rank=0):
            super().__init__()
            self.rank = rank

    component = WithRank({"width": 4}, rank=3)
    assert component._cfg == _Sizes(4) and component.rank == 3


def test_constructors_that_took_a_config_still_do():
    @configuration_schema(_Sizes)
    class OtherName(_Plain):
        def __init__(self, settings):
            super().__init__(settings)

    @configuration_schema(_Sizes)
    class Parent(ModuleResource):
        def __init__(self, config=None):
            super().__init__(config)

    class Fixed(Parent):
        def __init__(self):
            super().__init__({"width": 8})

    class PassedOn(Parent):
        def __init__(self):
            super().__init__()

    assert OtherName({"width": 4})._cfg == _Sizes(4)
    assert Fixed()._cfg == _Sizes(8)                   # it was given none, and has its own
    assert PassedOn({"width": 4})._cfg == _Sizes(4)    # its parent takes one, and need not be given it


def test_a_configuration_given_twice_is_refused():
    @configuration_schema(_Sizes)
    class Twice(_Plain):
        def __init__(self):
            super().__init__({"width": 8})

    with pytest.raises(TypeError, match=r"call super\(\).__init__\(\) without one"):
        Twice({"width": 4})


@pytest.mark.parametrize("base", [_Plain, ModuleResource])
def test_replacing_the_parsed_configuration_is_refused(base):
    @configuration_schema(_Sizes)
    class Replaces(base):
        def __init__(self):
            super().__init__()
            self._cfg = "mine"

    with pytest.raises(TypeError, match="Replaces has a configuration schema.*another name"):
        Replaces({"width": 4})


@pytest.mark.parametrize("base", [_Plain, ModuleResource])
def test_a_constructor_that_takes_the_config_is_warned_when_it_replaces_it(base):
    @configuration_schema(_Sizes)
    class Adjusts(base):
        def __init__(self, config=None):
            super().__init__(config)
            self._cfg = dataclasses.replace(self._cfg, heads=8)

    with pytest.warns(FutureWarning, match="Adjusts has a configuration schema"):
        assert Adjusts({"width": 4})._cfg == _Sizes(4, heads=8)


def test_without_a_schema_the_name_is_the_components_own():
    class Own(_Plain):
        def __init__(self, config=None):
            super().__init__(config)
            self._cfg = config

    @configuration_schema(_Sizes)
    class Parent(_Plain):
        pass

    class TurnedOff(Parent):
        config_schema = None

        def __init__(self, config=None):
            super().__init__(config)
            self._cfg = config

    with warnings.catch_warnings():
        warnings.simplefilter("error")
        assert Own({"any": 1})._cfg == {"any": 1}
        assert TurnedOff({"any": 1})._cfg == {"any": 1}


def test_an_extension_parses_the_new_configuration(tmp_path):
    @resource("given_extendable")
    @configuration_schema(_Sizes)
    class Extendable(_Plain, ExtendableComponent):
        def __init__(self):
            super().__init__()

        def apply_extension_config(self, config, changed_paths):
            self._parse_config_schema(config)

    session = build_session(tmp_path, {"given_extendable": {"width": 4}})
    components = session._components
    assert components.config_for_extension("given_extendable") == {"width": 4}
    components.apply_extension_config("given_extendable", {"width": 5}, frozenset({("width",)}))
    assert _component(session, "given_extendable")._cfg == _Sizes(5)
    assert components.config_for_extension("given_extendable") == {"width": 5}


class _PassesOn(_Encoder):
    def __init__(self, config=None):
        super().__init__(config)


def test_a_subclass_that_takes_the_config_passes_it_to_a_parent_that_takes_none():
    class ByKeyword(_Encoder):
        def __init__(self, config):
            super().__init__(config=dict(config, heads=3))

    encoder = _PassesOn({"width": 4})
    assert encoder._cfg == _Sizes(4) and encoder.net.in_features == 4 and encoder.config == {"width": 4}
    assert ByKeyword({"width": 4})._cfg == _Sizes(4, heads=3)
    again = pickle.loads(pickle.dumps(encoder))
    torch.testing.assert_close(again.net.weight, encoder.net.weight)


def test_a_projects_subclass_of_a_built_in_keeps_its_constructor(tmp_path):
    @resource("given_old_style_patches")
    class Patches(ConvPatchEmbedding):
        def __init__(self, config=None):
            super().__init__(config)
            self.scale = nn.Parameter(torch.ones(1))

    config = {"in_channels": 3, "patch_size": 4, "embed_dim": 8}
    session = build_session(tmp_path, {"given_old_style_patches": config})
    patches = _component(session, "given_old_style_patches")
    assert patches.projection.out_channels == 8 and patches.config == config

    restored = _component(
        TrainingSession.from_state(pickle.loads(pickle.dumps(session.get_state()))), "given_old_style_patches")
    torch.testing.assert_close(restored.projection.weight, patches.projection.weight)

    class Saves(Checkpointer):
        def __init__(self, config):
            super().__init__(config)
            self.saved = 0

    saves = Saves({"checkpoint_every": 3})
    assert saves.call_every == 3 and saves.get_state() == {"config": {"checkpoint_every": 3}}


def test_ddp_is_built_by_hand_as_before():
    class Ranked(DDPResource):
        def __init__(self, config, rank=0, local_rank=None):
            super().__init__(config, rank, local_rank)

    config = {"world_size": 4}
    for ddp in (DDPResource(config, 2, 1), DDPResource(config, rank=2, local_rank=1), Ranked(config, 2, 1)):
        assert (ddp.world_size, ddp.rank, ddp.local_rank, ddp.config) == (4, 2, 1, config)
    assert DDPResource(config).rank == -1
    with pytest.raises(TypeError, match="too many arguments"):
        DDPResource(config, 2, 1, 0)
