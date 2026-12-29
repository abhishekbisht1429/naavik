"""The deprecated ways to declare a component's configuration still work, and
building the component says what replaces them."""

import pickle
import warnings
from dataclasses import dataclass

import pytest

from naavik.components import (
    ModuleResource,
    Resource,
    component_config_problems,
    configuration_schema,
    resource,
)
from naavik.components.builtin.transformer.components import ConvPatchEmbedding
from naavik.session import TrainingSession
from tests.test_utils import build_session

BODY = "sets config_schema in its body.*@configuration_schema\\(_Sizes\\)"
CONSTRUCTOR = "constructor takes its configuration.*self\\.cfg"


@dataclass(frozen=True)
class _Sizes:
    width: int = 1


class _Plain(Resource):
    def setup(self, session):
        pass

    def teardown(self, session):
        pass


def _built(session, name):
    return next(component for component in session.get_all_resources() if component.name == name)


def _messages(caught):
    return [str(warning.message) for warning in caught if "is deprecated" in str(warning.message)]


def test_a_schema_in_the_class_body_warns_when_it_is_built(tmp_path):
    with warnings.catch_warnings():
        warnings.simplefilter("error")                 # declaring it does not

        @resource("body_declared")
        class Body(_Plain):
            config_schema = _Sizes

    with pytest.warns(FutureWarning, match=f"Body {BODY}") as caught:
        session = build_session(tmp_path, {"body_declared": {"width": 4}})
    assert len(_messages(caught)) == 1
    assert _built(session, "body_declared").cfg == _Sizes(4)

    with pytest.warns(FutureWarning, match=BODY):
        TrainingSession.from_state(pickle.loads(pickle.dumps(session.get_state())))


def test_a_constructor_given_the_config_warns(tmp_path):
    @resource("takes_config")
    class Takes(_Plain):
        def __init__(self, config=None):
            super().__init__(config)
            self.width = config["width"]

    with pytest.warns(FutureWarning, match=rf"Takes's {CONSTRUCTOR}") as caught:
        session = build_session(tmp_path, {"takes_config": {"width": 4}})
    [message] = _messages(caught)
    assert "@configuration_schema(MyConfig)" in message          # it has no schema to read it from
    assert _built(session, "takes_config").width == 4


def test_the_class_to_change_is_named_once(tmp_path):
    class Parent(_Plain):
        config_schema = _Sizes

        def __init__(self, config=None):
            super().__init__(config)

    @resource("inherits_both")
    class Child(Parent):
        pass

    with pytest.warns(FutureWarning) as caught:
        build_session(tmp_path, {"inherits_both": {}})
    schema, constructor = _messages(caught)
    assert "Parent sets config_schema" in schema and "Parent's constructor" in constructor
    assert "MyConfig" not in constructor


def test_the_current_way_does_not_warn(tmp_path):
    @resource("declared_above")
    @configuration_schema(_Sizes)
    class Above(_Plain):
        def __init__(self):
            super().__init__()

    @resource("declared_without_constructor")
    @configuration_schema(_Sizes)
    class WithoutConstructor(_Plain):
        pass

    with warnings.catch_warnings():
        warnings.simplefilter("error")
        build_session(tmp_path, {"declared_above": {}, "declared_without_constructor": {"width": 2}})


def test_arguments_given_by_hand_are_not_a_config(tmp_path):
    @resource("built_by_hand")
    class ByHand(_Plain):
        def __init__(self, label):
            super().__init__()
            self.label = label

    session = build_session(tmp_path, {})
    session.register_resource(ByHand("a"))
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        restored = TrainingSession.from_state(session.get_state())
    assert not _messages(caught)
    assert _built(restored, "built_by_hand").label == "a"


# -- self._cfg, the earlier name of self.cfg ---------------------------------------


def test_the_earlier_name_is_read_with_a_warning(tmp_path):
    @resource("reads_former_name")
    @configuration_schema(_Sizes)
    class Reads(_Plain):
        def __init__(self):
            super().__init__()
            self.width = self._cfg.width

    with pytest.warns(FutureWarning, match=r"self\._cfg is deprecated: Reads's settings are self\.cfg"):
        session = build_session(tmp_path, {"reads_former_name": {"width": 4}})
    assert _built(session, "reads_former_name").width == 4


def test_a_subclass_of_a_built_in_reading_the_earlier_name():
    class Patches(ConvPatchEmbedding):
        def width(self):
            return self._cfg.embed_dim

    patches = Patches({"in_channels": 3, "patch_size": 4, "embed_dim": 8})
    with pytest.warns(FutureWarning, match="self.cfg"):
        assert patches.width() == 8


@pytest.mark.parametrize("base", [_Plain, ModuleResource])
def test_a_constructor_that_takes_the_config_keeps_its_own_cfg(base):
    @configuration_schema(_Sizes)
    class Keeps(base):
        def __init__(self, config=None):
            super().__init__(config)
            self.cfg = config

    with pytest.warns(FutureWarning, match=r"naavik sets self\.cfg.*another name"):
        component = Keeps({"width": 4})
    assert component.cfg == {"width": 4}
    with pytest.warns(FutureWarning):
        assert component._cfg == _Sizes(4)


def test_adjusted_settings_are_every_readers():
    @configuration_schema(_Sizes)
    class Adjusts(_Plain):
        def __init__(self, config=None):
            super().__init__(config)
            self.cfg = _Sizes(9)

    with pytest.warns(FutureWarning):
        component = Adjusts({"width": 4})
        assert component.cfg == component._cfg == _Sizes(9)


def test_a_cfg_that_would_hide_a_built_ins_settings_is_refused():
    config = {"in_channels": 3, "patch_size": 4, "embed_dim": 8}

    class Assigns(ConvPatchEmbedding):
        def __init__(self, config=None):
            super().__init__(config)
            self.cfg = config

    class Defines(ConvPatchEmbedding):
        def cfg(self):
            return "mine"

    with pytest.raises(TypeError, match="its parent ConvPatchEmbedding reads its settings there"):
        Assigns(config)
    with pytest.raises(TypeError, match="Defines defines its own cfg.*ConvPatchEmbedding"):
        Defines(config)
    [problem] = component_config_problems(Defines, config)
    assert "defines its own cfg" in problem


def test_a_components_own_cfg_method_stays():
    @configuration_schema(_Sizes)
    class Own(_Plain):
        def cfg(self):
            return "mine"

    component = Own({"width": 4})
    assert component.cfg() == "mine"
    with pytest.warns(FutureWarning):
        assert component._cfg == _Sizes(4)


def test_an_annotation_leaves_the_settings_in_place():
    @configuration_schema(_Sizes)
    class Annotated(_Plain):
        cfg: _Sizes                                    # what an editor completes from

    assert Annotated({"width": 4}).cfg == _Sizes(4)
