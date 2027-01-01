"""Which component a session adds by itself for one that needs it: only one
with nothing left to decide, about it or about anything it needs in turn."""

from __future__ import annotations

import pytest
import torch

from naavik.components import ModuleResource, Resource, requires_resource, resource
from naavik.components.builtin import Checkpointer
from naavik.session import TrainingSession, check_session_config, plan_execution_graph
from tests.test_utils import has_resource_named, make_config, resource_named


class Plain(Resource):
    def setup(self, session):
        pass

    def teardown(self, session):
        pass


@pytest.fixture(autouse=True)
def parts():
    """`abi_trainer` needs the model `abi_net`; `abi_tool` needs `abi_helper`,
    which needs `abi_leaf` (nothing to decide in either); `abi_assembled`
    needs two parts no component fills; `abi_assembly_user` needs that."""
    @resource("abi_net")
    class Net(ModuleResource):
        def __init__(self):
            super().__init__()
            self.weight = torch.nn.Parameter(torch.randn(4))

    @requires_resource("abi_net")
    @resource("abi_trainer")
    class Trainer(Plain):
        pass

    @requires_resource("abi_trainer")
    @resource("abi_trainer_user")
    class TrainerUser(Plain):
        pass

    @requires_resource("abi_backbone")
    @resource("abi_role_user")
    class RoleUser(Plain):
        pass

    @resource("abi_leaf")
    class Leaf(Plain):
        pass

    @requires_resource("abi_leaf")
    @resource("abi_helper")
    class Helper(Plain):
        pass

    @requires_resource("abi_helper")
    @resource("abi_tool")
    class Tool(Plain):
        pass

    @requires_resource("abi_first_part", local=True, description="a part to choose")
    @requires_resource("abi_second_part", local=True, description="a part to choose")
    @resource("abi_assembled")
    class Assembled(Plain):
        pass

    @requires_resource("abi_assembled")
    @resource("abi_assembly_user")
    class AssemblyUser(Plain):
        pass


def config(tmp_path, **entries):
    made = make_config(tmp_path)
    made["session_config"]["show_execution_graph"] = False
    return {**made, **entries}


def weights(session, name="abi_net"):
    return resource_named(session, name).weight.detach()


def pretrained(tmp_path):
    session = TrainingSession(config(tmp_path / "source", abi_net={}))
    return Checkpointer.save_checkpoint(session, tmp_path / "pretrained"), session


def test_what_has_nothing_to_decide_is_added_with_all_it_needs(tmp_path):
    session = TrainingSession(config(tmp_path, abi_tool={}))
    assert has_resource_named(session, "abi_helper") and has_resource_named(session, "abi_leaf")


def test_a_model_is_not_added_by_itself(tmp_path):
    with pytest.raises(RuntimeError) as refused:
        TrainingSession(config(tmp_path, abi_trainer={}))
    message = str(refused.value)
    assert message.startswith("Component 'abi_net' is needed by 'abi_trainer' but has no entry in this session.")
    assert "new, untrained weights" in message
    assert "Add a top-level component mapping for 'abi_net'." in message
    assert "abi_trainer: {dependency_bindings: {abi_net: <component>}}" in message
    assert any("new, untrained weights" in problem for problem in
               check_session_config(config(tmp_path, abi_trainer={})).problems)


@pytest.mark.parametrize("consumer, asked, chosen", [
    ("abi_trainer", "abi_net", {"abi_net": {}, "abi_trainer": {}}),
    ("abi_trainer", "abi_net", {"abi_trainer": {"dependency_bindings": {"abi_net": "abi_net"}}}),
    ("abi_role_user", "abi_backbone", {"abi_role_user": {}, "role_bindings": {"abi_backbone": "abi_net"}}),
], ids=["an entry", "its consumer's binding", "the session's binding"])
def test_a_model_the_session_names_is_its_choice(tmp_path, consumer, asked, chosen):
    session = TrainingSession(config(tmp_path, **chosen))
    assert resource_named(session, consumer).get_dependency(asked) is resource_named(session, "abi_net")


def test_an_imported_model_left_unconnected_is_never_replaced_by_a_new_one(tmp_path):
    checkpoint, source = pretrained(tmp_path)
    imports = {"from": {"checkpoint": str(checkpoint), "component_names": ["abi_net"]}}
    with pytest.raises(RuntimeError, match=r"\['abi_net#imported'\] fill a dependency only when named"):
        TrainingSession(config(tmp_path, import_components=imports, abi_trainer={}))

    session = TrainingSession(config(tmp_path, import_components=imports,
                                     abi_trainer={"dependency_bindings": {"abi_net": "abi_net#imported"}}))
    assert not has_resource_named(session, "abi_net")
    given = resource_named(session, "abi_trainer").get_dependency("abi_net")
    assert torch.equal(given.weight, weights(source))


@pytest.mark.parametrize("at_launch", [False, True])
def test_the_canvas_names_the_import_that_could_fill_it(tmp_path, at_launch):
    checkpoint = "ask_at_launch" if at_launch else str(pretrained(tmp_path)[0])
    graph = plan_execution_graph(config(
        tmp_path, abi_trainer={},
        import_components={"from": {"checkpoint": checkpoint, "component_names": ["abi_net"]}},
    ), keep_invalid_components=True, import_root=tmp_path)
    assert "abi_net" not in {node.name for node in graph.nodes}
    [why] = graph.node("abi_trainer").unfilled
    assert "'abi_net#imported'" in why


def test_one_with_parts_to_choose_is_not_added_and_the_parts_are_named_once(tmp_path):
    asked = config(tmp_path, abi_assembly_user={})
    with pytest.raises(RuntimeError, match="'abi_assembled' is needed by 'abi_assembly_user' .*not added by itself: "
                                           "nothing fills what it needs: 'abi_first_part', 'abi_second_part'"):
        TrainingSession(asked)

    graph = plan_execution_graph(asked, keep_invalid_components=True)
    assert "abi_assembled" not in {node.name for node in graph.nodes}      # not drawn, each part an error of its own
    assert len(graph.node("abi_assembly_user").unfilled) == 1


def test_one_whose_own_need_is_to_be_decided_is_not_added_either(tmp_path):
    with pytest.raises(RuntimeError, match="'abi_trainer' is needed by 'abi_trainer_user' .*'abi_net' is not added by "
                                           "itself either: it is a model"):
        TrainingSession(config(tmp_path, abi_trainer_user={}))
    graph = plan_execution_graph(config(tmp_path, abi_trainer_user={}), keep_invalid_components=True)
    assert {"abi_trainer", "abi_net"}.isdisjoint(node.name for node in graph.nodes)

    # Once that is decided, it is added as before.
    session = TrainingSession(config(tmp_path, abi_trainer_user={}, abi_net={}))
    assert has_resource_named(session, "abi_trainer")


def test_one_waiting_for_what_a_launch_imports_is_still_drawn(tmp_path):
    graph = plan_execution_graph(config(
        tmp_path, abi_trainer_user={}, role_bindings={"abi_net": "abi_net#imported"},
        import_components={"from": {"checkpoint": "ask_at_launch", "component_names": ["abi_net"]}},
    ), keep_invalid_components=True, import_root=tmp_path)
    assert graph.node("abi_trainer_user").unfilled == ()
    assert [item.target for item in graph.node("abi_trainer").awaited] == ["abi_net#imported"]


def test_a_run_whose_model_was_added_by_itself_still_resumes(tmp_path):
    # As an earlier version saved it: the model among the components, with no entry of its own in the config.
    session = TrainingSession(config(tmp_path, abi_trainer={}, abi_net={}))
    state = session.get_state()
    for part in state.values():
        if isinstance(part, dict) and "session_config" in part:
            del part["abi_net"]
    restored = TrainingSession.from_state(state)
    assert torch.equal(weights(restored), weights(session))
    assert resource_named(restored, "abi_trainer").get_dependency("abi_net") is resource_named(restored, "abi_net")


def test_a_component_activated_by_name_is_a_choice_what_it_needs_is_not(tmp_path):
    session = TrainingSession(config(tmp_path))
    with pytest.raises(RuntimeError, match="'abi_net' is needed by 'abi_trainer'"):
        session.activate_component("abi_trainer")
    session.activate_component("abi_net")
    session.activate_component("abi_trainer")
    assert has_resource_named(session, "abi_trainer")
