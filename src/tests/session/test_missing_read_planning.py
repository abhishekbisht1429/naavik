"""An unfinished session still has a graph the editor can draw after reload."""

import pytest

from naavik.components import Step, reads, step, writes
from naavik.session import plan_execution_graph


def test_missing_key_writer_is_a_node_problem_in_tolerant_planning(tmp_path):
    @step("missing_read_source")
    @writes("image_batch")
    class Source(Step):
        def run(self, session):
            return 1

    @step("missing_read_backward")
    @reads("loss")
    class Backward(Step):
        def run(self, session, loss):
            pass

    config = {"session_config": {
        "rng_seed": 0, "sessions_dir": str(tmp_path), "max_iterations": 1,
        "device": "cpu", "components_package": "naavik.components.builtin",
    }, "missing_read_source": {}, "missing_read_backward": {}}

    with pytest.raises(RuntimeError, match="no step or hook writes"):
        plan_execution_graph(config)
    graph = plan_execution_graph(config, keep_invalid_components=True)
    backward = next(node for node in graph.nodes if node.name == "missing_read_backward")
    assert any("'loss'" in problem for problem in backward.unfilled)
    assert {call.node for call in graph.steps} == {"missing_read_source", "missing_read_backward"}
