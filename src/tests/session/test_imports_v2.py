"""`import_components` keyed by the source's instance names.

Each key names an instance of the source run. What the import brings in is
renamed with its `instance_name`, or with the reserved `imported` when it has
none -- and an instance so named fills a dependency only when something
names it. The deprecated labelled form is covered by
`test_imports_legacy.py`.
"""

from __future__ import annotations

import warnings

import pytest
import torch
from torch import nn

from tests.test_utils import (
    has_resource_named,
    make_config,
    resource_named,
)
from naavik.components import (
    ComponentDependencyError,
    ModuleResource,
    Resource,
    requires_resource,
    resource,
)
from naavik.components.builtin import Checkpointer
from naavik.engine import load_session_for_worker
from naavik.session import TrainingSession


# -- components ------------------------------------------------------------------


class Block(ModuleResource):
    def __init__(self, config=None):
        super().__init__(config)
        self.linear = nn.Linear(4, 5)

    def forward(self, x):
        return self.linear(x)


@requires_resource("block")
class Composite(ModuleResource):
    def __init__(self, config=None):
        super().__init__(config)
        self.block = self.get_dependency("block")
        self.scale = nn.Parameter(torch.ones(5))

    def forward(self, x):
        return self.block(x) * self.scale


@requires_resource("net")
class Consumer(ModuleResource):
    def __init__(self, config=None):
        super().__init__(config)
        self.net = self.get_dependency("net")

    def forward(self, x):
        return self.net(x)


class Plain(Resource):
    """Built without configuration when nothing else fills its name."""

    def setup(self, session):
        pass

    def teardown(self, session):
        pass


@requires_resource("block")
class PlainComposite(ModuleResource):
    def __init__(self, config=None):
        super().__init__(config)
        self.block = self.get_dependency("block")


@requires_resource("kimp_plain")
class PlainUser(Resource):
    def __init__(self, config=None):
        self.plain = self.get_dependency("kimp_plain")

    def setup(self, session):
        pass

    def teardown(self, session):
        pass


@requires_resource("kimp_block")
class BlockUser(ModuleResource):
    """Asks for `kimp_block` by its implementation name."""

    def __init__(self, config=None):
        super().__init__(config)
        self.block = self.get_dependency("kimp_block")


@pytest.fixture(autouse=True)
def _components():
    resource("kimp_block")(Block)
    resource("kimp_composite")(Composite)
    resource("kimp_consumer")(Consumer)
    resource("kimp_block_user")(BlockUser)
    resource("kimp_plain")(Plain)
    resource("kimp_plain_composite")(PlainComposite)
    resource("kimp_plain_user")(PlainUser)


# -- helpers -----------------------------------------------------------------------


def source_run(tmp_path, bindings, name="source", **components):
    """Write a run wired as `bindings` says; return its path and session."""
    config = make_config(tmp_path / name, seed=7)
    config["session_config"]["show_execution_graph"] = False
    config["role_bindings"] = bindings
    config.update(components)
    session = TrainingSession(config)
    return Checkpointer.save_checkpoint(session, tmp_path / f"{name}-ckpt"), session


def composite_run(tmp_path, name="source", block="kimp_block"):
    return source_run(
        tmp_path, {"model": "kimp_composite", "block": block}, name,
        kimp_composite={}, **{block: {}},
    )


def importing_config(tmp_path, imports, bindings=None, **components):
    config = make_config(tmp_path / "run", seed=11)
    config["session_config"]["show_execution_graph"] = False
    config["import_components"] = imports
    config["role_bindings"] = bindings or {}
    config.update(components)
    return config


def importing(tmp_path, imports, bindings=None, **components):
    with warnings.catch_warnings():
        # A keyed import never warns; a stray warning fails the test.
        warnings.simplefilter("error", DeprecationWarning)
        return TrainingSession(
            importing_config(tmp_path, imports, bindings, **components)
        )


NOT_NAMED = "Component 'kimp_block' (is needed by '[^']+' but )?has no entry in this session"
"""What a dependency on `kimp_block` gets when only `kimp_block#imported`
exists: it is not handed over, so a new `kimp_block` is needed."""


def composite_import(path, **options):
    return {"kimp_composite": {"checkpoint": str(path), **options}}


def assert_same_weights(module, reference):
    expected = {k: v.detach() for k, v in reference.state_dict().items()}
    actual = {k: v.detach() for k, v in module.state_dict().items()}
    assert actual.keys() == expected.keys()
    for name, value in actual.items():
        torch.testing.assert_close(value, expected[name])


# -- names ------------------------------------------------------------------------


def test_an_import_without_instance_name_is_suffixed_imported(tmp_path):
    path, source = composite_run(tmp_path)

    session = importing(
        tmp_path, composite_import(path), {"model": "kimp_composite#imported"},
    )

    composite = resource_named(session, "kimp_composite#imported")
    assert composite.block is resource_named(session, "kimp_block#imported")
    assert_same_weights(composite, resource_named(source, "kimp_composite"))
    assert not has_resource_named(session, "kimp_composite")


def test_a_key_may_name_a_suffixed_instance(tmp_path):
    path, source = composite_run(tmp_path, block="kimp_block#x")

    session = importing(
        tmp_path, {"kimp_block#x": {"checkpoint": str(path)}},
        {"model": "kimp_block#imported_x"},
    )

    # The source's own suffix is kept after the import's.
    assert_same_weights(
        resource_named(session, "kimp_block#imported_x"),
        resource_named(source, "kimp_block#x"),
    )
    assert not has_resource_named(session, "kimp_composite#imported")


def test_instance_name_renames_every_imported_instance(tmp_path):
    path, source = composite_run(tmp_path, block="kimp_block#x")

    session = importing(
        tmp_path, composite_import(path, instance_name="pre"),
        {"model": "kimp_composite#pre"},
    )

    composite = resource_named(session, "kimp_composite#pre")
    assert composite.block is resource_named(session, "kimp_block#pre_x")
    assert_same_weights(composite, resource_named(source, "kimp_composite"))
    assert not has_resource_named(session, "kimp_composite#imported")


def test_one_source_name_imports_from_several_checkpoints_as_a_list(tmp_path):
    first, first_source = composite_run(tmp_path, "first")
    second, second_source = composite_run(tmp_path, "second")

    session = importing(tmp_path, {"kimp_composite": [
        {"checkpoint": str(first), "instance_name": "teacher"},
        {"checkpoint": str(second), "instance_name": "student"},
    ]}, {"model": "kimp_composite#student"})

    teacher = resource_named(session, "kimp_composite#teacher")
    student = resource_named(session, "kimp_composite#student")
    assert teacher.block is resource_named(session, "kimp_block#teacher")
    assert student.block is resource_named(session, "kimp_block#student")
    assert_same_weights(teacher, resource_named(first_source, "kimp_composite"))
    assert_same_weights(student, resource_named(second_source, "kimp_composite"))

    saved = Checkpointer.save_checkpoint(session, tmp_path / "saved")
    components = Checkpointer.read_manifest(saved)["components"]
    assert components["kimp_block#teacher"]["imported_by"] == "import_components.kimp_composite[0]"
    assert components["kimp_block#student"]["imported_by"] == "import_components.kimp_composite[1]"


def test_a_list_held_by_omegaconf_is_read_as_a_list(tmp_path):
    from omegaconf import OmegaConf

    first, _ = composite_run(tmp_path, "first")
    imports = OmegaConf.create({"kimp_composite": [
        {"checkpoint": str(first), "instance_name": "teacher"},
    ]})

    session = importing(tmp_path, imports, {"model": "kimp_composite#teacher"})

    assert has_resource_named(session, "kimp_block#teacher")


def test_list_entries_without_instance_name_clash(tmp_path):
    first, _ = composite_run(tmp_path, "first")
    second, _ = composite_run(tmp_path, "second")

    with pytest.raises(ValueError, match=r"import_components.kimp_composite\[1\] imports 'kimp_(block|composite)#imported', but import_components.kimp_composite\[0\] imports one too. Give the import an `instance_name:`"):
        importing(tmp_path, {"kimp_composite": [
            {"checkpoint": str(first)}, {"checkpoint": str(second)},
        ]})


def test_an_import_and_a_configured_instance_of_one_component_coexist(tmp_path):
    path, _ = composite_run(tmp_path)

    session = importing(
        tmp_path, composite_import(path), {"model": "kimp_composite#imported"},
        kimp_block={},
    )

    assert resource_named(session, "kimp_composite#imported").block is (
        resource_named(session, "kimp_block#imported")
    )
    assert resource_named(session, "kimp_block") is not (
        resource_named(session, "kimp_block#imported")
    )


def test_a_clash_with_a_configured_instance_is_refused(tmp_path):
    path, _ = composite_run(tmp_path)

    with pytest.raises(ValueError, match="imports 'kimp_block#pre', but this session configures one"):
        importing(
            tmp_path, composite_import(path, instance_name="pre"),
            **{"kimp_block#pre": {}},
        )


# -- reaching the imported instances -------------------------------------------------


def test_an_unnamed_import_never_fills_a_dependency_by_itself(tmp_path):
    path, _ = composite_run(tmp_path)

    # `kimp_block#imported` is the only `kimp_block`, but nothing named it.
    with pytest.raises(RuntimeError, match=NOT_NAMED):
        importing(
            tmp_path, composite_import(path), {"model": "kimp_block_user"},
            kimp_block_user={},
        )


def test_an_unnamed_import_is_not_taken_instead_of_building_one(tmp_path):
    path, _ = source_run(
        tmp_path, {"model": "kimp_plain_composite", "block": "kimp_plain"},
        kimp_plain_composite={}, kimp_plain={},
    )

    session = importing(
        tmp_path, {"kimp_plain_composite": {"checkpoint": str(path)}},
        {"model": "kimp_plain_composite#imported"}, kimp_plain_user={},
    )

    # A new `kimp_plain` was built for the user; the import kept its own.
    assert resource_named(session, "kimp_plain_user").plain is (
        resource_named(session, "kimp_plain")
    )
    assert resource_named(session, "kimp_plain_composite#imported").block is (
        resource_named(session, "kimp_plain#imported")
    )


def test_a_renamed_instance_fills_a_dependency_as_the_sole_instance(tmp_path):
    path, _ = composite_run(tmp_path)

    session = importing(
        tmp_path, composite_import(path, instance_name="pre"),
        {"model": "kimp_block_user"}, kimp_block_user={},
    )

    assert resource_named(session, "kimp_block_user").block is (
        resource_named(session, "kimp_block#pre")
    )


def test_role_bindings_reach_an_imported_instance(tmp_path):
    path, _ = composite_run(tmp_path)

    session = importing(
        tmp_path, composite_import(path),
        {"model": "kimp_consumer", "net": "kimp_composite#imported"},
        kimp_consumer={},
    )

    assert resource_named(session, "kimp_consumer").net is (
        resource_named(session, "kimp_composite#imported")
    )
    assert session.resolve_component_name("net") == "kimp_composite#imported"


def test_a_consumers_own_binding_reaches_an_imported_instance(tmp_path):
    path, _ = composite_run(tmp_path)

    session = importing(
        tmp_path, composite_import(path), {"model": "kimp_block_user"},
        kimp_block_user={"dependency_bindings": {"kimp_block": "kimp_block#imported"}},
    )

    assert resource_named(session, "kimp_block_user").block is (
        resource_named(session, "kimp_block#imported")
    )


def test_two_imported_instances_are_ambiguous_without_a_binding(tmp_path):
    first, _ = composite_run(tmp_path, "first")
    second, _ = composite_run(tmp_path, "second")

    with pytest.raises(ComponentDependencyError, match=r"kimp_block#a.*kimp_block#b"):
        importing(
            tmp_path,
            {"kimp_composite": [
                {"checkpoint": str(first), "instance_name": "a"},
                {"checkpoint": str(second), "instance_name": "b"},
            ]},
            {"model": "kimp_block_user"}, kimp_block_user={},
        )


def test_module_part_takes_its_source_from_an_import(tmp_path):
    path, source = composite_run(tmp_path)

    session = importing(
        tmp_path, composite_import(path),
        {
            "model": "kimp_consumer", "net": "module_part",
            "source": "kimp_composite#imported",
        },
        kimp_consumer={}, module_part={"submodule": "block"},
    )

    part = resource_named(session, "module_part")
    assert part.module is resource_named(session, "kimp_block#imported")
    x = torch.ones(2, 4)
    torch.testing.assert_close(
        resource_named(session, "kimp_consumer")(x),
        resource_named(source, "kimp_block")(x),
    )


# -- overwritten_dependencies ------------------------------------------------------


def test_overwritten_dependencies_can_name_an_earlier_imports_instance(tmp_path):
    first, _ = composite_run(tmp_path, "first")
    second, _ = composite_run(tmp_path, "second")

    session = importing(tmp_path, {"kimp_composite": [
        {"checkpoint": str(first)},
        {"checkpoint": str(second), "instance_name": "b",
         "overwritten_dependencies": {"block": "kimp_block#imported"}},
    ]}, {"model": "kimp_composite#b"})

    assert resource_named(session, "kimp_composite#b").block is (
        resource_named(session, "kimp_block#imported")
    )
    assert not has_resource_named(session, "kimp_block#b")


def test_overwritten_dependencies_do_not_take_an_unnamed_import_by_itself(tmp_path):
    first, _ = composite_run(tmp_path, "first")
    second, _ = composite_run(tmp_path, "second")

    with pytest.raises(RuntimeError, match=NOT_NAMED):
        importing(tmp_path, {"kimp_composite": [
            {"checkpoint": str(first)},
            {"checkpoint": str(second), "instance_name": "b",
             "overwritten_dependencies": {"block": "kimp_block"}},
        ]})


def test_overwritten_dependencies_take_an_earlier_import_as_the_sole_instance(tmp_path):
    first, _ = composite_run(tmp_path, "first")
    second, _ = composite_run(tmp_path, "second")

    session = importing(tmp_path, {"kimp_composite": [
        {"checkpoint": str(first), "instance_name": "a"},
        {"checkpoint": str(second), "instance_name": "b",
         "overwritten_dependencies": {"block": "kimp_block"}},
    ]}, {"model": "kimp_composite#b"})

    assert resource_named(session, "kimp_composite#b").block is (
        resource_named(session, "kimp_block#a")
    )


def test_overwritten_dependencies_on_a_later_import_say_to_reorder(tmp_path):
    first, _ = composite_run(tmp_path, "first")
    second, _ = composite_run(tmp_path, "second")

    with pytest.raises(ComponentDependencyError, match=r"import_components.kimp_composite\[0\].*needs 'kimp_block#b', which import_components.kimp_composite\[1\] imports.*List import_components.kimp_composite\[1\] before"):
        importing(tmp_path, {"kimp_composite": [
            {"checkpoint": str(first), "instance_name": "a",
             "overwritten_dependencies": {"block": "kimp_block#b"}},
            {"checkpoint": str(second), "instance_name": "b"},
        ]})


# -- the reserved suffix -----------------------------------------------------------


@pytest.mark.parametrize("name", ["kimp_block#imported", "kimp_block#imported_a"])
def test_a_configured_name_may_not_use_the_import_suffix(tmp_path, name):
    with pytest.raises(ValueError, match=f"Configured component '{name}' uses the instance suffix 'imported', which is reserved"):
        importing(tmp_path, {}, **{name: {}})


def test_a_component_activated_by_hand_may_not_use_the_import_suffix(tmp_path):
    session = importing(tmp_path, {})

    with pytest.raises(ValueError, match="Activated component 'kimp_block#imported' uses the instance suffix 'imported'"):
        session.activate_component("kimp_block#imported", {})
    assert not has_resource_named(session, "kimp_block#imported")


def test_a_component_registered_by_hand_may_not_use_the_import_suffix(tmp_path):
    session = importing(tmp_path, {})
    block = Block()
    block.name = "kimp_block#imported"

    with pytest.raises(ValueError, match="Registered component 'kimp_block#imported' uses the instance suffix 'imported'"):
        session.register_resource(block)


def test_names_restored_from_a_checkpoint_may_use_the_import_suffix(tmp_path):
    path, source = composite_run(tmp_path)
    session = importing(tmp_path, composite_import(path), {"model": "kimp_composite#imported"})
    saved = Checkpointer.save_checkpoint(session, tmp_path / "saved")

    resumed = Checkpointer.load_checkpoint(saved)

    assert_same_weights(
        resource_named(resumed, "kimp_composite#imported"),
        resource_named(source, "kimp_composite"),
    )


def test_a_default_component_may_not_use_the_import_suffix(tmp_path):
    with pytest.raises(ValueError, match="Default component 'data_recorder#imported' uses the instance suffix 'imported'"):
        importing(tmp_path, {}, {"data_recorder": "data_recorder#imported"})


def test_a_skipped_unnamed_import_is_named_in_the_error(tmp_path):
    path, _ = composite_run(tmp_path)

    with pytest.raises(RuntimeError, match=r"\['kimp_block#imported'\] fill a dependency only when named: bind one to use it"):
        importing(
            tmp_path, composite_import(path), {"model": "kimp_block_user"},
            kimp_block_user={},
        )


# -- after the session is built ------------------------------------------------------


def test_registering_by_hand_does_not_rewire_an_imported_component(tmp_path):
    path, _ = composite_run(tmp_path)
    session = importing(
        tmp_path, composite_import(path, instance_name="pre"),
        {"model": "kimp_composite#pre", "block": "kimp_block"},
    )
    block = Block()
    block.name = "kimp_block"

    session.register_resource(block)

    composite = resource_named(session, "kimp_composite#pre")
    assert composite.get_dependency("block") is resource_named(session, "kimp_block#pre")
    saved = Checkpointer.save_checkpoint(session, tmp_path / "saved")
    recorded = Checkpointer.read_manifest(saved)["components"]["kimp_composite#pre"]
    assert recorded["dependencies"] == {"block": "kimp_block#pre"}


def test_a_resumed_renamed_import_is_an_ordinary_instance(tmp_path):
    path, _ = composite_run(tmp_path)
    session = importing(
        tmp_path, composite_import(path, instance_name="pre"),
        {"model": "kimp_composite#pre"},
    )
    resumed = Checkpointer.load_checkpoint(
        Checkpointer.save_checkpoint(session, tmp_path / "saved"),
    )

    resumed.activate_component("kimp_block_user", {})

    assert resource_named(resumed, "kimp_block_user").block is (
        resource_named(resumed, "kimp_block#pre")
    )


def test_a_rank_worker_resolves_a_sole_renamed_import_as_the_parent_did(tmp_path):
    path, _ = composite_run(tmp_path)
    config = importing_config(
        tmp_path, composite_import(path, instance_name="pre"),
        {"model": "kimp_block_user"}, kimp_block_user={},
    )
    config["ddp"] = {
        "world_size": 2, "backend": "gloo", "master_addr": "127.0.0.1",
        "master_port": "12399",
    }
    parent = TrainingSession(config)

    rank_one = load_session_for_worker(parent.get_state(), rank=1)

    assert resource_named(rank_one, "kimp_block_user").block is (
        resource_named(rank_one, "kimp_block#pre")
    )


def test_a_resumed_session_resolves_imports_as_before(tmp_path):
    path, _ = composite_run(tmp_path)
    session = importing(tmp_path, composite_import(path), {"model": "kimp_composite#imported"})
    saved = Checkpointer.save_checkpoint(session, tmp_path / "saved")

    components = Checkpointer.read_manifest(saved)["components"]
    assert components["kimp_block#imported"]["imported_by"] == "import_components.kimp_composite"
    assert components["kimp_block#imported"]["imported_into_namespace"] is True
    assert "imported_into_namespace" not in components["data_recorder"]

    resumed = Checkpointer.load_checkpoint(saved)
    # Still not handed over by itself...
    with pytest.raises(RuntimeError, match=NOT_NAMED):
        resumed.activate_component("kimp_block_user", {})
    assert not has_resource_named(resumed, "kimp_block_user")


def test_a_component_activated_later_reaches_a_renamed_import(tmp_path):
    path, _ = composite_run(tmp_path)
    session = importing(
        tmp_path, composite_import(path, instance_name="pre"),
        {"model": "kimp_composite#pre"},
    )

    session.activate_component("kimp_block_user", {})

    assert resource_named(session, "kimp_block_user").block is (
        resource_named(session, "kimp_block#pre")
    )


def test_a_rank_worker_resolves_imports_as_the_parent_did(tmp_path):
    path, _ = composite_run(tmp_path)
    config = importing_config(
        tmp_path, composite_import(path),
        {"model": "kimp_consumer", "net": "kimp_composite#imported"},
        kimp_consumer={},
    )
    config["ddp"] = {
        "world_size": 2, "backend": "gloo", "master_addr": "127.0.0.1",
        "master_port": "12399",
    }
    parent = TrainingSession(config)

    rank_one = load_session_for_worker(parent.get_state(), rank=1)

    assert resource_named(rank_one, "kimp_consumer").net is (
        resource_named(rank_one, "kimp_composite#imported")
    )
    assert has_resource_named(rank_one, "kimp_block#imported")


def test_rank_zero_components_may_name_an_import_by_a_binding(tmp_path):
    path, _ = source_run(
        tmp_path, {"model": "kimp_plain_composite", "block": "kimp_plain"},
        kimp_plain_composite={}, kimp_plain={},
    )
    config = importing_config(
        tmp_path, {"kimp_plain": {"checkpoint": str(path)}},
        {"model": "kimp_block", "tok": "kimp_plain#imported"}, kimp_block={},
    )
    config["ddp"] = {
        "world_size": 2, "backend": "gloo", "master_addr": "127.0.0.1",
        "master_port": "12399", "rank_zero_components": ["tok"],
    }

    rank_one = load_session_for_worker(TrainingSession(config).get_state(), rank=1)

    assert not has_resource_named(rank_one, "kimp_plain#imported")
    assert has_resource_named(rank_one, "kimp_block")


def test_the_execution_graph_lists_what_was_imported(tmp_path):
    path, _ = composite_run(tmp_path)
    session = importing(tmp_path, composite_import(path), {"model": "kimp_composite#imported"})

    graph = session.execution_graph()

    assert "IMPORTED" in graph
    assert "kimp_block#imported <- import_components.kimp_composite" in graph
    assert "kimp_composite#imported <- import_components.kimp_composite" in graph


def test_a_keyed_and_a_labelled_import_keep_their_own_rules(tmp_path):
    first, _ = composite_run(tmp_path, "first")
    second, _ = composite_run(tmp_path, "second")
    config = importing_config(tmp_path, {
        "old": {"checkpoint": str(first), "resource": "kimp_block", "suffix": "old"},
        "kimp_composite": {
            "checkpoint": str(second),
            "overwritten_dependencies": {"block": "kimp_block#old"},
        },
    }, {"model": "kimp_composite#imported"})
    with pytest.warns(DeprecationWarning):
        session = TrainingSession(config)
    assert resource_named(session, "kimp_composite#imported").block is (
        resource_named(session, "kimp_block#old")
    )

    # The labelled import's instance is the sole `kimp_block`, and is still
    # reached only by a binding.
    with pytest.raises(ComponentDependencyError, match="would be given 'kimp_block#old'.*no binding names it"):
        session.activate_component("kimp_block_user", {})


# -- the deprecated labelled form -------------------------------------------------


def test_a_labelled_import_of_a_keyed_import_is_held_apart(tmp_path):
    path, _ = composite_run(tmp_path)
    session = importing(tmp_path, composite_import(path), {"model": "kimp_composite#imported"})
    saved = Checkpointer.save_checkpoint(session, tmp_path / "saved")

    # The source's record says its instances were keyed; the labelled import
    # that brings them here decides for this session.
    config = importing_config(tmp_path / "again", {"old": {
        "checkpoint": str(saved), "resource": "model", "suffix": "s",
    }})
    with pytest.warns(DeprecationWarning):
        again = TrainingSession(config)
    assert has_resource_named(again, "kimp_block#s_imported")
    with pytest.raises(ComponentDependencyError, match="would be given 'kimp_block#s_imported'.*no binding names it"):
        again.activate_component("kimp_block_user", {})


def test_a_labelled_entry_warns(tmp_path):
    path, _ = composite_run(tmp_path)
    config = importing_config(
        tmp_path, {"pretrained": {"checkpoint": str(path), "role": "model"}},
    )

    with pytest.warns(DeprecationWarning, match=r"entries \['pretrained'\] use the deprecated form"):
        session = TrainingSession(config)
    assert session.resolve_component_name("model") == "kimp_composite"


def test_a_key_the_source_does_not_hold_is_not_read_as_a_label(tmp_path):
    path, _ = composite_run(tmp_path)

    with pytest.raises(ValueError, match="'pretrained'.*holds .*'kimp_composite'.*import label.*add `resource: model`"):
        importing(tmp_path, {"pretrained": {"checkpoint": str(path)}})


def test_a_mistyped_key_is_refused_naming_what_the_source_holds(tmp_path):
    path, _ = composite_run(tmp_path)

    with pytest.raises(ValueError, match="the checkpoint has no component 'kimp_compsite'; it holds .*'kimp_composite'"):
        importing(tmp_path, {"kimp_compsite": {"checkpoint": str(path)}})


def test_a_role_key_is_refused_outside_a_list_too(tmp_path):
    path, _ = composite_run(tmp_path)

    with pytest.raises(ValueError, match=r"'model' is a role of the source run, bound to \['kimp_composite'\]"):
        importing(tmp_path, {"model": {"checkpoint": str(path)}})


def test_a_missing_key_with_no_model_to_fall_back_on_is_refused(tmp_path):
    path, _ = source_run(tmp_path, {}, kimp_block={})

    with pytest.raises(ValueError, match=r"import_components.kimp_blok: the checkpoint has no component 'kimp_blok'; it holds .*'kimp_block'.*keyed by the source's instance name") as error:
        importing(tmp_path, {"kimp_blok": {"checkpoint": str(path)}})
    assert ".resource" not in str(error.value)


# -- what is refused ----------------------------------------------------------------


def test_a_key_the_source_does_not_hold_is_refused_when_keyed(tmp_path):
    path, _ = composite_run(tmp_path)

    with pytest.raises(ValueError, match=r"import_components.kimp_missing: the checkpoint has no component 'kimp_missing'; it holds .*'kimp_composite'"):
        importing(tmp_path, {"kimp_missing": {"checkpoint": str(path), "instance_name": "a"}})


def test_a_key_that_is_a_role_of_the_source_is_refused(tmp_path):
    path, _ = composite_run(tmp_path)

    with pytest.raises(ValueError, match=r"'model' is a role of the source run, bound to \['kimp_composite'\]; key the import by the instance name"):
        importing(tmp_path, {"model": [{"checkpoint": str(path)}]})


@pytest.mark.parametrize("imports, message", [
    ({"kimp_composite": [{"checkpoint": "x", "suffix": "a"}]}, r"uses \['suffix'\], which only the deprecated labelled form accepts"),
    ({"kimp_composite": {"checkpoint": "x", "role": "model", "instance_name": "a"}}, r"unknown keys \['instance_name'\].*belongs to the keyed form"),
    ({"kimp_composite": {"checkpoint": "x", "instance_name": "a-b"}}, r"instance_name must be one or more letters, digits or underscores"),
    ({"kimp_composite": {"checkpoint": "x", "instance_name": "imported"}}, r"instance_name 'imported' is reserved"),
    ({"kimp_composite": {"checkpoint": "x", "instance_name": "imported_a"}}, r"instance_name 'imported_a' is reserved"),
    ({"kimp_composite": {"checkpoint": "x", "resourse": "y"}}, r"unknown keys \['resourse'\]"),
    ({"kimp_composite": []}, r"kimp_composite is an empty list"),
    ({"kimp_composite": ["x"]}, r"kimp_composite\[0\] must be a mapping"),
    ({"kimp_composite": {"instance_name": "a"}}, r"kimp_composite.checkpoint is required"),
])
def test_a_malformed_import_is_refused(tmp_path, imports, message):
    with pytest.raises(ValueError, match=message):
        importing(tmp_path, imports)


def test_canvas_imports_can_be_planned_from_the_manifest_alone(tmp_path):
    from pathlib import Path

    from naavik.session import plan_execution_graph

    checkpoint, _ = composite_run(tmp_path)
    preview_source = tmp_path / "manifest-only"
    preview_source.mkdir()
    (preview_source / "manifest.json").write_bytes((Path(checkpoint) / "manifest.json").read_bytes())
    config = importing_config(tmp_path, composite_import(
        preview_source, instance_name="teacher",
        overwritten_dependencies={"block": "kimp_block#new"},
    ), {"net": "kimp_composite#teacher"}, kimp_consumer={}, **{"kimp_block#new": {}})

    graph = plan_execution_graph(config, keep_invalid_components=True, import_root=tmp_path)

    assert [(item.instance, item.entry) for item in graph.imported] == [
        ("kimp_composite#teacher", "import_components.kimp_composite"),
    ]
    assert graph.import_previews[0].problem is None
    assert {(edge.source, edge.asked, edge.target) for edge in graph.edges} >= {
        ("kimp_composite#teacher", "block", "kimp_block#new"),
        ("kimp_consumer", "net", "kimp_composite#teacher"),
    }


def test_a_planned_import_says_which_instance_it_names_and_which_only_came_with_it(tmp_path):
    from naavik.session import plan_execution_graph

    checkpoint, _ = composite_run(tmp_path)
    config = importing_config(tmp_path, composite_import(checkpoint, instance_name="teacher"),
                              {"net": "kimp_composite#teacher"}, kimp_consumer={})

    graph = plan_execution_graph(config, keep_invalid_components=True, import_root=tmp_path)

    (preview,) = graph.import_previews
    assert preview.instance == "kimp_composite#teacher"
    assert {(item.instance, item.entry) for item in graph.imported} == {
        ("kimp_composite#teacher", preview.entry), ("kimp_block#teacher", preview.entry)}


def test_a_planned_import_has_the_config_each_component_was_saved_with(tmp_path):
    from pathlib import Path

    from naavik.components.execution_graph import ExecutionGraph
    from naavik.session import plan_execution_graph

    checkpoint, _ = source_run(tmp_path, {"model": "kimp_composite", "block": "kimp_block"},
                               kimp_composite={"scale": 2.0, "limits": (1, float("inf"))}, kimp_block={"width": 8})
    config = importing_config(tmp_path, composite_import(checkpoint, instance_name="teacher"),
                              {"net": "kimp_composite#teacher"}, kimp_consumer={})

    graph = plan_execution_graph(config, keep_invalid_components=True, import_root=tmp_path)

    configs = {node.name: node.imported_config for node in graph.nodes}
    assert configs["kimp_composite#teacher"] == {"scale": 2.0, "limits": [1, "inf"]}
    assert configs["kimp_block#teacher"] == {"width": 8}
    assert configs["kimp_consumer"] is None                             # the session's own: its entry has it
    assert ExecutionGraph.from_json(graph.as_json()) == graph

    (Path(checkpoint) / "session.pt").unlink()                          # its manifest alone still plans
    unread = plan_execution_graph(config, keep_invalid_components=True, import_root=tmp_path)
    assert {node.name: node.imported_config for node in unread.nodes if node.name.startswith("kimp_")} == {
        "kimp_composite#teacher": None, "kimp_block#teacher": None, "kimp_consumer": None}


# -- checked before it runs (a launch's check, the canvas) ------------------------------------------


def wired_to_an_import(tmp_path, checkpoint):
    """A session importing `kimp_composite` as `teacher` from `checkpoint`,
    its consumer wired to the imported instance."""
    return importing_config(tmp_path, composite_import(checkpoint, instance_name="teacher"),
                            {"net": "kimp_composite#teacher"}, kimp_consumer={})


def test_a_session_that_imports_is_checked_like_any_other(tmp_path):
    from naavik.session import check_session_config

    checkpoint, _ = composite_run(tmp_path)
    config = wired_to_an_import(tmp_path, checkpoint)
    assert check_session_config(config, import_root=tmp_path).problems == []

    config["kimp_no_such_component"] = {}
    problems = check_session_config(config, import_root=tmp_path).problems
    assert any("'kimp_no_such_component'" in problem for problem in problems)


LAUNCHS_CHECKPOINT = "launch:pretrain-20261201T080000Z-0123456789ab/base/000@latest"


@pytest.mark.parametrize("checkpoint", ["ask_at_launch", LAUNCHS_CHECKPOINT])
def test_an_import_whose_checkpoint_a_launch_gives_or_finds_is_no_problem(tmp_path, checkpoint):
    from naavik.session import check_session_config, plan_execution_graph

    config = wired_to_an_import(tmp_path, checkpoint)
    check = check_session_config(config, import_root=tmp_path)
    assert check.problems == []
    assert any(note.startswith("not checked: import_components.kimp_composite: its checkpoint is ")
               and "launch" in note for note in check.notes)
    assert not any("does not exist" in note for note in check.notes)

    graph = plan_execution_graph(config, keep_invalid_components=True, import_root=tmp_path)
    (preview,) = graph.import_previews
    assert preview.problem is None and preview.at_launch
    (consumer,) = [node for node in graph.nodes if node.name == "kimp_consumer"]
    assert (consumer.unfilled, consumer.unavailable) == ((), ())

    config["role_bindings"]["net"] = "kimp_composite#teachr"          # what no import would bring is still refused
    assert any("'kimp_composite#teachr'" in problem
               for problem in check_session_config(config, import_root=tmp_path).problems)


def test_an_import_naming_a_launchs_checkpoint_is_planned_from_where_it_is_here(tmp_path):
    from naavik.session import plan_execution_graph

    checkpoint, _ = composite_run(tmp_path)
    repository = tmp_path / "repository"                              # the launch's folder is not in it
    repository.mkdir()
    config = wired_to_an_import(tmp_path, LAUNCHS_CHECKPOINT)

    graph = plan_execution_graph(config, keep_invalid_components=True, import_root=repository,
                                 launch_checkpoints={LAUNCHS_CHECKPOINT: {"path": str(checkpoint)}})
    assert (graph.import_previews[0].problem, graph.import_previews[0].at_launch) == (None, None)
    assert "kimp_composite#teacher" in {item.instance for item in graph.imported}
    assert ("kimp_consumer", "net", "kimp_composite#teacher") in {
        (edge.source, edge.asked, edge.target) for edge in graph.edges}

    graph = plan_execution_graph(config, keep_invalid_components=True, import_root=repository,
                                 launch_checkpoints={LAUNCHS_CHECKPOINT: {"problem": "no such launch"}})
    assert graph.import_previews[0].problem == "import_components.kimp_composite: no such launch"


@pytest.mark.parametrize("checkpoint", [
    "on-the-host/checkpoint",           # a relative path not here (made on the host)
    "/elsewhere/checkpoint",            # outside the repository
    "${chosen_when_it_starts}",         # filled in when the session starts
])
def test_an_import_whose_checkpoint_is_not_here_leaves_only_what_it_brings_unchecked(tmp_path, checkpoint):
    from naavik.session import check_session_config, plan_execution_graph

    config = wired_to_an_import(tmp_path, checkpoint)
    check = check_session_config(config, import_root=tmp_path)
    assert check.problems == []
    assert any(note.startswith("not checked: import_components.kimp_composite: ") for note in check.notes)
    assert "not checked: kimp_consumer: net points to 'kimp_composite#teacher', which is unavailable " \
           "in this preview." in check.notes
    (consumer,) = [node for node in plan_execution_graph(
        config, keep_invalid_components=True, import_root=tmp_path).nodes if node.name == "kimp_consumer"]
    assert (consumer.unfilled, len(consumer.unavailable)) == ((), 1)

    # What no import would bring, and the session's own errors, are still refused.
    config["role_bindings"]["net"] = "kimp_composite#teachr"
    config["kimp_no_such_component"] = {}
    problems = check_session_config(config, import_root=tmp_path).problems
    assert any("'kimp_composite#teachr'" in problem for problem in problems)
    assert any("'kimp_no_such_component'" in problem for problem in problems)


def test_what_a_checkpoint_offers_to_import_is_what_an_import_of_it_takes(tmp_path):
    from naavik.components.registry import component_registry
    from naavik.session.imports import checkpoint_manifest, importable_components

    checkpoint, _ = composite_run(tmp_path, block="kimp_block#x")
    offered = {item.name: item for item in importable_components(
        checkpoint_manifest(str(checkpoint), "import_components"), component_registry("training"))}

    assert offered["kimp_composite"].brings == ("kimp_block#x",) and offered["kimp_composite"].problem is None
    assert offered["kimp_block#x"].brings == ()
    assert "checkpointer" not in offered                                # only resources can be imported
    for name, item in offered.items():
        session = importing(tmp_path, {name: {"checkpoint": str(checkpoint), "instance_name": "taken"}})
        for each in (name, *item.brings):
            component, _, own = each.partition("#")
            assert has_resource_named(session, f"{component}#taken" + (f"_{own}" if own else ""))


@pytest.mark.parametrize("entry, instance", [
    ({"kimp_composite": {}}, "kimp_composite#imported"),
    ({"kimp_composite": {"instance_name": "teacher"}}, "kimp_composite#teacher"),
    ({"kimp_composite#x": {"instance_name": "teacher"}}, "kimp_composite#teacher_x"),
    ({"pretrained": {}}, None),                                         # a label says nothing of what it imports
])
def test_the_name_an_import_gets_is_known_before_its_checkpoint_when_it_names_a_component(tmp_path, entry, instance):
    from naavik.session import plan_execution_graph

    imports = {name: {"checkpoint": "ask_at_launch", **options} for name, options in entry.items()}
    graph = plan_execution_graph(importing_config(tmp_path, imports), keep_invalid_components=True, import_root=tmp_path)
    assert graph.import_previews[0].instance == instance


# -- one entry, whichever run the checkpoint is of --------------------------------------


IMPORTED_AS_NET = {"dependency_bindings": {"net": "kimp_composite#imported"}}


def generations(tmp_path, *suffixes, block="kimp_block"):
    """The checkpoint of a run that built the composite, then of one that
    imported it from the one before for each of `suffixes`; the last session."""
    path, session = composite_run(tmp_path, block=block)
    paths = [path]
    for number, suffix in enumerate(suffixes):
        path, session = source_run(
            tmp_path, {}, f"tuned{number}",
            import_components={"kimp_composite": {
                "checkpoint": str(paths[-1]), **({"instance_name": suffix} if suffix else {})}},
            kimp_consumer={"dependency_bindings": {"net": f"kimp_composite#{suffix or 'imported'}"}},
        )
        paths.append(path)
    return paths, session


@pytest.mark.parametrize("suffixes", [(), (None,), (None, None), ("teacher",), ("teacher", None)])
@pytest.mark.parametrize("block, brought", [("kimp_block", "kimp_block#imported"), ("kimp_block#x", "kimp_block#imported_x")])
def test_an_import_gets_the_same_names_whether_its_source_built_or_imported_the_component(
        tmp_path, suffixes, block, brought):
    from naavik.session import check_session_config

    paths, source = generations(tmp_path, *suffixes, block=block)
    imports = composite_import(paths[-1])
    assert check_session_config(
        importing_config(tmp_path, imports, kimp_consumer=IMPORTED_AS_NET), import_root=tmp_path).problems == []

    session = importing(tmp_path, imports, kimp_consumer=IMPORTED_AS_NET)

    held = resource_named(session, "kimp_composite#imported")
    assert resource_named(session, "kimp_consumer").net is held
    assert held.block is resource_named(session, brought)
    stored = f"kimp_composite#{suffixes[-1] or 'imported'}" if suffixes else "kimp_composite"
    assert_same_weights(held, resource_named(source, stored))


def test_a_run_that_imported_from_an_imported_component_resumes(tmp_path):
    paths, _ = generations(tmp_path, None)
    session = importing(tmp_path, composite_import(paths[-1]), kimp_consumer=IMPORTED_AS_NET)
    saved = Checkpointer.save_checkpoint(session, tmp_path / "own-ckpt")

    resumed = Checkpointer.load_checkpoint(saved)

    assert_same_weights(resource_named(resumed, "kimp_composite#imported"),
                        resource_named(session, "kimp_composite#imported"))


def test_what_an_imported_component_was_given_can_be_overwritten_by_its_plain_name(tmp_path):
    paths, _ = generations(tmp_path, None)

    session = importing(
        tmp_path, composite_import(paths[-1], overwritten_dependencies={"kimp_block": "kimp_block"}),
        kimp_block={}, kimp_consumer=IMPORTED_AS_NET,
    )

    assert resource_named(session, "kimp_composite#imported").block is resource_named(session, "kimp_block")


def test_a_key_that_several_components_of_the_source_answer_is_refused_naming_them(tmp_path):
    first, _ = composite_run(tmp_path)
    both, _ = source_run(tmp_path, {}, "both", import_components={"kimp_composite": [
        {"checkpoint": str(first), "instance_name": "teacher"}, {"checkpoint": str(first), "instance_name": "student"}]})

    with pytest.raises(ValueError, match=r"several 'kimp_composite'.*'kimp_composite#student', 'kimp_composite#teacher'"):
        importing(tmp_path, composite_import(both))

    session = importing(tmp_path, {"kimp_composite#teacher": {"checkpoint": str(both)}})
    assert has_resource_named(session, "kimp_composite#imported_teacher")


def test_two_components_an_import_brings_in_keep_names_apart(tmp_path):
    """The source wires one it imported to one of its own by the same name."""
    first, _ = composite_run(tmp_path)
    mixed, source = source_run(tmp_path, {}, "mixed", import_components={
        "kimp_block": {"checkpoint": str(first), "instance_name": "a"},
        "kimp_composite": {"checkpoint": str(first), "instance_name": "b",
                           "overwritten_dependencies": {"block": "kimp_block#a"}}})

    session = importing(tmp_path, composite_import(mixed))

    held = resource_named(session, "kimp_composite#imported")
    assert held.block is resource_named(session, "kimp_block#imported_a")
    assert_same_weights(held, resource_named(source, "kimp_composite#b"))


def test_a_refused_import_is_one_error_naming_what_needed_it(tmp_path):
    from naavik.session import check_session_config, plan_execution_graph

    path, _ = source_run(tmp_path, {}, kimp_block={})
    config = importing_config(tmp_path, composite_import(path), kimp_consumer=IMPORTED_AS_NET)

    (problem,) = check_session_config(config, import_root=tmp_path).problems
    assert problem.count("import_components.kimp_composite") == 1
    assert "has no component 'kimp_composite'; it holds" in problem and "kimp_block" in problem
    assert "kimp_consumer" in problem and "kimp_composite#imported" in problem

    graph = plan_execution_graph(config, keep_invalid_components=True, import_root=tmp_path)
    assert [item.refused for item in graph.import_previews] == [True]
    (consumer,) = [node for node in graph.nodes if node.name == "kimp_consumer"]
    (why,) = (*consumer.unfilled, *consumer.unavailable)
    assert "import_components.kimp_composite" in why


def test_a_label_without_a_resource_is_refused_before_its_checkpoint_is_known(tmp_path):
    from naavik.session import check_session_config

    config = importing_config(tmp_path, {"pretrained": {"checkpoint": "ask_at_launch"}})
    (problem,) = check_session_config(config, import_root=tmp_path).problems
    assert "import_components.pretrained" in problem and "resource: model" in problem


def test_what_a_suffixed_import_brings_waits_for_its_launch_too(tmp_path):
    from naavik.session import check_session_config

    config = importing_config(
        tmp_path, {"kimp_composite#x": {"checkpoint": "ask_at_launch"}},
        kimp_consumer={"dependency_bindings": {"net": "kimp_composite#imported_x"}})
    assert check_session_config(config, import_root=tmp_path).problems == []


@pytest.mark.parametrize("checkpoint", ["ask_at_launch", "on-the-host/checkpoint"])
def test_an_import_whose_checkpoint_is_not_here_is_not_refused(tmp_path, checkpoint):
    from naavik.session import plan_execution_graph

    graph = plan_execution_graph(wired_to_an_import(tmp_path, checkpoint), keep_invalid_components=True, import_root=tmp_path)
    assert [item.refused for item in graph.import_previews] == [False]
