"""A dependency on what an import brings from a checkpoint not read here (a
launch gives it, or it is on another machine) names every import that may bring
it, so a reader can tell where it is expected from: one import, several, or
(none) nothing."""

from __future__ import annotations

import pytest

from naavik.components.execution_graph import AwaitedDependency, ExecutionGraph
from naavik.session import plan_execution_graph
from tests.session.test_imports_v2 import _components, composite_run, importing_config  # noqa: F401 (registers them)

AT_LAUNCH = {"checkpoint": "ask_at_launch"}


def consumer(tmp_path, imports, target):
    """The planned consumer whose `net` is `target`, in a session with `imports`."""
    config = importing_config(tmp_path, imports, kimp_consumer={"dependency_bindings": {"net": target}})
    graph = plan_execution_graph(config, keep_invalid_components=True, import_root=tmp_path)
    assert ExecutionGraph.from_json(graph.as_json()) == graph
    return graph.node("kimp_consumer")


@pytest.mark.parametrize("checkpoint, warns", [("ask_at_launch", False), ("on-the-host/checkpoint", True)])
def test_a_part_of_the_only_import_not_read_is_awaited_from_it(tmp_path, checkpoint, warns):
    node = consumer(tmp_path, {"kimp_block": {"checkpoint": checkpoint}}, "kimp_composite#imported")
    assert node.awaited == (AwaitedDependency("net", "kimp_composite#imported", ("import_components.kimp_block",)),)
    assert node.unfilled == () and bool(node.unavailable) == warns


def test_a_part_several_imports_may_bring_names_each(tmp_path):
    imports = {"kimp_block": AT_LAUNCH, "kimp_plain": AT_LAUNCH, "kimp_block#x": {**AT_LAUNCH, "instance_name": "teacher"}}
    [awaited] = consumer(tmp_path, imports, "kimp_composite#imported").awaited
    assert awaited.imports == ("import_components.kimp_block", "import_components.kimp_plain")


def test_an_import_that_is_refused_may_bring_it_too_once_it_is_mended(tmp_path):
    imports = {"kimp_block": AT_LAUNCH, "not_a_component": AT_LAUNCH}
    [awaited] = consumer(tmp_path, imports, "kimp_composite#imported").awaited
    assert awaited.imports == ("import_components.kimp_block", "import_components.not_a_component")


def test_what_an_import_names_is_awaited_from_that_import_alone(tmp_path):
    [awaited] = consumer(tmp_path, {"kimp_block": AT_LAUNCH, "kimp_composite": AT_LAUNCH}, "kimp_composite#imported").awaited
    assert awaited.imports == ("import_components.kimp_composite",)


def test_what_no_import_may_bring_or_a_read_one_brings_is_not_awaited(tmp_path):
    node = consumer(tmp_path, {"kimp_block": AT_LAUNCH}, "kimp_composite#teacher")
    assert node.awaited == () and len(node.unfilled) == 1

    checkpoint, _ = composite_run(tmp_path)
    node = consumer(tmp_path, {"kimp_composite": {"checkpoint": str(checkpoint)}}, "kimp_composite#imported")
    assert (node.awaited, node.unfilled) == ((), ())
