"""`import_components.from`: several components of one checkpoint, listed as
`component_names`. Each is found and named as an import keyed by it would be
(`test_imports_v2.py`); what several of them use comes in once."""

from __future__ import annotations

import os

import pytest

from naavik.components.builtin import Checkpointer
from naavik.components.execution_graph import AwaitedDependency, ExecutionGraph
from naavik.engine import load_session_for_worker
from naavik.session import TrainingSession, check_session_config, plan_execution_graph
from tests.session.test_imports_v2 import (  # noqa: F401 (_components registers them)
    LAUNCHS_CHECKPOINT,
    _components,
    assert_same_weights,
    composite_run,
    importing,
    importing_config,
    source_run,
)
from tests.test_utils import has_resource_named, resource_named

BOTH = ["kimp_composite", "kimp_plain_composite"]
"""Two components wired to one block in `shared_run`."""


def shared_run(tmp_path, name="source", **components):
    """A run whose two composites use the same block."""
    return source_run(tmp_path, {"model": "kimp_composite", "block": "kimp_block"}, name,
                      kimp_composite={}, kimp_plain_composite={}, kimp_block={}, **components)


def listing(path, names, **options):
    return {"from": {"checkpoint": str(path), "component_names": names, **options}}


def consuming(target):
    return {"kimp_consumer": {"dependency_bindings": {"net": target}}}


# -- what comes in -----------------------------------------------------------------


@pytest.mark.parametrize("as_list", [False, True])
def test_the_components_listed_come_in_with_what_they_share_once(tmp_path, as_list):
    path, source = shared_run(tmp_path)
    imports = listing(path, BOTH)
    if as_list:
        imports["from"] = [imports["from"]]

    session = importing(tmp_path, imports, **consuming("kimp_composite#imported"))

    first, second = (resource_named(session, f"{name}#imported") for name in BOTH)
    assert first.block is second.block is resource_named(session, "kimp_block#imported")
    assert resource_named(session, "kimp_consumer").net is first
    for held, name in ((first, BOTH[0]), (second, BOTH[1])):
        assert_same_weights(held, resource_named(source, name))


def test_one_component_may_be_listed_and_brings_only_what_it_uses(tmp_path):
    path, _ = shared_run(tmp_path)
    session = importing(tmp_path, listing(path, ["kimp_composite"]))
    assert has_resource_named(session, "kimp_block#imported")
    assert not has_resource_named(session, "kimp_plain_composite#imported")


@pytest.mark.parametrize("names", [["kimp_composite", "kimp_block"], ["kimp_block", "kimp_composite"]])
def test_a_component_that_another_listed_one_uses_is_the_one_it_uses(tmp_path, names):
    path, _ = composite_run(tmp_path)
    session = importing(tmp_path, listing(path, names))
    assert resource_named(session, "kimp_composite#imported").block is resource_named(session, "kimp_block#imported")


def test_instance_name_and_overwritten_dependencies_are_for_every_component_listed(tmp_path):
    path, _ = shared_run(tmp_path)
    session = importing(tmp_path, listing(path, BOTH, instance_name="pre", overwritten_dependencies={"block": "kimp_block"}),
                        kimp_block={})
    own = resource_named(session, "kimp_block")
    assert [resource_named(session, f"{name}#pre").block for name in BOTH] == [own, own]
    assert not has_resource_named(session, "kimp_block#pre")


def test_a_dependency_only_one_of_them_uses_can_be_overwritten(tmp_path):
    path, _ = source_run(tmp_path, {"block": "kimp_block"}, kimp_composite={}, kimp_plain={}, kimp_block={})
    session = importing(tmp_path, listing(path, ["kimp_plain", "kimp_composite"], overwritten_dependencies={"block": "kimp_block"}),
                        kimp_block={})
    assert resource_named(session, "kimp_composite#imported").block is resource_named(session, "kimp_block")


def test_a_list_imports_from_several_checkpoints_beside_an_import_by_its_key(tmp_path):
    first, one = shared_run(tmp_path, "first")
    second, two = shared_run(tmp_path, "second", kimp_plain={})
    session = importing(tmp_path, {
        "from": [{"checkpoint": str(first), "component_names": BOTH, "instance_name": "teacher"},
                 {"checkpoint": str(second), "component_names": BOTH, "instance_name": "student"}],
        "kimp_plain": {"checkpoint": str(second)}})

    for suffix, source in (("teacher", one), ("student", two)):
        assert_same_weights(resource_named(session, f"kimp_composite#{suffix}"), resource_named(source, "kimp_composite"))
    entries = {item.instance: item.entry for item in session.describe_execution_graph().imported}
    assert (entries["kimp_composite#teacher"], entries["kimp_block#student"], entries["kimp_plain#imported"]) == (
        "import_components.from[0]", "import_components.from[1]", "import_components.kimp_plain")


def test_a_run_that_lists_its_imports_resumes_and_starts_its_workers_without_the_source(tmp_path):
    path, _ = shared_run(tmp_path)
    config = importing_config(tmp_path, listing(path, BOTH), {"model": "kimp_consumer"}, **consuming("kimp_composite#imported"))
    config["ddp"] = {"world_size": 2, "backend": "gloo", "master_addr": "127.0.0.1", "master_port": "12399"}
    session = TrainingSession(config)
    saved = Checkpointer.save_checkpoint(session, tmp_path / "own-ckpt")
    os.rename(path, tmp_path / "moved")

    resumed = Checkpointer.load_checkpoint(saved)
    first, second = (resource_named(resumed, f"{name}#imported") for name in BOTH)
    assert first.block is second.block
    assert_same_weights(first, resource_named(session, "kimp_composite#imported"))
    assert_same_weights(second, resource_named(session, "kimp_plain_composite#imported"))

    worker = load_session_for_worker(session.get_state(), rank=1)
    assert resource_named(worker, "kimp_consumer").net is resource_named(worker, "kimp_composite#imported")


# -- names, whichever run the checkpoint is of --------------------------------------


def test_what_the_source_had_itself_imported_gets_the_same_names(tmp_path):
    path, _ = shared_run(tmp_path)
    again, source = source_run(tmp_path, {}, "tuned", import_components=listing(path, BOTH, instance_name="pre"))

    session = importing(tmp_path, listing(again, BOTH))

    first, second = (resource_named(session, f"{name}#imported") for name in BOTH)
    assert first.block is second.block is resource_named(session, "kimp_block#imported")
    assert_same_weights(first, resource_named(source, "kimp_composite#pre"))


def test_a_shared_component_the_names_listed_would_call_two_things_is_refused(tmp_path):
    path, _ = shared_run(tmp_path)
    again, _ = source_run(tmp_path, {}, "tuned", import_components=listing(path, BOTH, instance_name="pre"))

    with pytest.raises(ValueError, match=r"import_components\.from: the source's 'kimp_block#pre'.*"
                                         r"both 'kimp_block#imported' and 'kimp_block#imported_pre'.*with their suffix"):
        importing(tmp_path, listing(again, ["kimp_composite", "kimp_plain_composite#pre"]))

    session = importing(tmp_path, listing(again, [f"{name}#pre" for name in BOTH]))     # as it says
    assert has_resource_named(session, "kimp_block#imported_pre")


def test_two_components_of_the_source_that_would_get_one_name_are_refused(tmp_path):
    path, _ = shared_run(tmp_path)
    mixed, _ = source_run(tmp_path, {}, "mixed", import_components={
        "kimp_composite": {"checkpoint": str(path), "instance_name": "a"},
        "kimp_plain_composite": {"checkpoint": str(path), "instance_name": "b"}})

    with pytest.raises(ValueError, match=r"'kimp_block#a' and 'kimp_block#b' would both be called 'kimp_block#imported'"):
        importing(tmp_path, listing(mixed, BOTH))

    session = importing(tmp_path, listing(mixed, ["kimp_composite#a", "kimp_plain_composite#b"]))
    assert has_resource_named(session, "kimp_block#imported_a") and has_resource_named(session, "kimp_block#imported_b")


# -- refused -----------------------------------------------------------------------


@pytest.mark.parametrize("names, said", [
    ([], r"from\.component_names must be a list of the components to import"),
    ("kimp_composite", r"from\.component_names must be a list of the components to import"),
    (None, r"from\.component_names must be a list of the components to import"),
    (["kimp_composite", 3], r"from\.component_names entry must be a non-empty string; got 3"),
    (["kimp_composite", ""], r"from\.component_names entry must be a non-empty string"),
    (["kimp_block", "kimp_composite", "kimp_block"], r"from\.component_names lists \['kimp_block'\] more than once"),
    (["kimp_composite", "nothing_of_it"], r"from: the checkpoint has no component 'nothing_of_it'; it holds .*kimp_block"),
    (["model"], r"'model' is a role of the source run, bound to \['kimp_composite'\]; list the instance in component_names"),
    (["kimp_composite", "checkpointer"], r"cannot import 'kimp_composite', 'checkpointer':\n.*only resources can be imported"),
])
def test_names_that_cannot_be_imported_are_refused(tmp_path, names, said):
    path, _ = shared_run(tmp_path)
    with pytest.raises((ValueError, RuntimeError), match=said):
        importing(tmp_path, listing(path, names))


def test_one_component_listed_by_two_names_is_refused(tmp_path):
    path, _ = composite_run(tmp_path, block="kimp_block#x")
    with pytest.raises(ValueError, match="lists 'kimp_block' and 'kimp_block#x', which are both the source's 'kimp_block#x'"):
        importing(tmp_path, listing(path, ["kimp_block", "kimp_block#x"]))


def test_a_name_several_components_of_the_source_answer_is_refused_naming_them(tmp_path):
    first, _ = shared_run(tmp_path)
    both, _ = source_run(tmp_path, {}, "both", import_components={"from": [
        {"checkpoint": str(first), "component_names": ["kimp_block"], "instance_name": suffix} for suffix in ("a", "b")]})
    with pytest.raises(ValueError, match=r"several 'kimp_block' components, \['kimp_block#a', 'kimp_block#b'\]; "
                                         r"list the one to take in component_names"):
        importing(tmp_path, listing(both, ["kimp_block"]))


@pytest.mark.parametrize("overwritten, said", [
    ({"kimp_plain_composite": "kimp_block"}, "which is the imported resource 'kimp_plain_composite' itself"),
    ({"kimp_plain": "kimp_block"}, "which none of 'kimp_composite', 'kimp_plain_composite' is wired to"),
])
def test_what_cannot_be_overwritten_is_refused(tmp_path, overwritten, said):
    path, _ = shared_run(tmp_path, kimp_plain={})
    with pytest.raises(ValueError, match=said):
        importing(tmp_path, listing(path, BOTH, overwritten_dependencies=overwritten), kimp_block={})


def test_entries_that_bring_in_one_name_clash_as_any_imports_do(tmp_path):
    path, _ = shared_run(tmp_path)
    entry = {"checkpoint": str(path)}
    with pytest.raises(ValueError, match=r"from\[1\] imports 'kimp_block#imported', but import_components.from\[0\] imports one too. "
                                         "Give the import an `instance_name:`"):
        importing(tmp_path, {"from": [{**entry, "component_names": [name]} for name in BOTH]})


@pytest.mark.parametrize("imports, said", [
    ({"kimp_composite": {"component_names": ["kimp_block"]}}, r"unknown keys \['component_names'\].*only an entry under `from`"),
    ({"from": {"component_names": ["kimp_block"], "role": "net"}}, r"from has unknown keys \['role'\]"),
    ({"from": {}}, r"from: the checkpoint has no component 'from'.*as `component_names`"),
])
def test_components_are_listed_under_from_only_and_there_they_have_to_be(tmp_path, imports, said):
    path, _ = shared_run(tmp_path)
    with pytest.raises(ValueError, match=said):
        importing(tmp_path, {key: {"checkpoint": str(path), **entry} for key, entry in imports.items()})


# -- planned -----------------------------------------------------------------------


def planned(tmp_path, config):
    graph = plan_execution_graph(config, keep_invalid_components=True, import_root=tmp_path)
    assert ExecutionGraph.from_json(graph.as_json()) == graph
    return graph


def test_a_plan_says_every_component_listed_and_draws_them_with_what_they_share(tmp_path):
    path, _ = shared_run(tmp_path)
    config = importing_config(tmp_path, listing(path, BOTH), **consuming("kimp_plain_composite#imported"))
    assert check_session_config(config, import_root=tmp_path).problems == []

    graph = planned(tmp_path, config)

    [preview] = graph.import_previews
    assert (preview.entry, preview.path, preview.problem) == ("import_components.from", ("import_components", "from"), None)
    assert preview.instances == ("kimp_composite#imported", "kimp_plain_composite#imported")
    assert {(edge.source, edge.target) for edge in graph.edges} >= {
        ("kimp_composite#imported", "kimp_block#imported"), ("kimp_plain_composite#imported", "kimp_block#imported"),
        ("kimp_consumer", "kimp_plain_composite#imported")}


@pytest.mark.parametrize("checkpoint", ["ask_at_launch", LAUNCHS_CHECKPOINT, "on-the-host/checkpoint"])
def test_each_component_listed_is_known_by_name_before_its_checkpoint_is(tmp_path, checkpoint):
    imports = {"from": [{"checkpoint": checkpoint, "component_names": BOTH, "instance_name": "pre"}],
               "kimp_block": {"checkpoint": checkpoint, "instance_name": "pre"}}
    config = importing_config(tmp_path, imports, **consuming("kimp_plain_composite#pre"))
    assert check_session_config(config, import_root=tmp_path).problems == []

    graph = planned(tmp_path, config)

    assert graph.import_previews[0].instances == ("kimp_composite#pre", "kimp_plain_composite#pre")
    assert graph.import_previews[0].path == ("import_components", "from", 0)
    # Expected from the import that lists it, not from every one with its suffix.
    assert graph.node("kimp_consumer").awaited == (
        AwaitedDependency("net", "kimp_plain_composite#pre", ("import_components.from[0]",)),)


def test_a_listed_name_that_is_no_component_is_refused_before_its_checkpoint_is_known(tmp_path):
    config = importing_config(tmp_path, listing("ask_at_launch", ["kimp_composite", "kimp_compsite"]))
    [problem] = check_session_config(config, import_root=tmp_path).problems
    assert problem.startswith("import_components.from: no component 'kimp_compsite' is registered")
    assert "resource: model" not in problem

    [preview] = planned(tmp_path, config).import_previews
    assert preview.refused and preview.instances == ("kimp_composite#imported",)


# -- described to an editor ----------------------------------------------------------


def test_a_listing_entrys_schema_describes_what_it_takes():
    from naavik.session.imports import import_entry_schema

    listing_entry, keyed = import_entry_schema(listing=True), import_entry_schema()
    assert set(listing_entry["properties"]) - set(keyed["properties"]) == {"component_names"}
    assert set(listing_entry["required"]) == {"checkpoint", "component_names"}
    assert listing_entry["properties"]["component_names"]["type"] == "array"
    assert listing_entry["properties"]["checkpoint"] == keyed["properties"]["checkpoint"]
