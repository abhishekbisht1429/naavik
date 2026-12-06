"""`data_recorder`: arrays and tables a session computes, written as data files
in the session directory, each described by a `session.data_saved` event."""

from __future__ import annotations

import csv
import warnings
from pathlib import Path

import numpy as np
import pytest
import torch

from naavik import events
from naavik.components import Step, step, writes
from naavik.session import TrainingSession
from tests.test_utils import build_session


def declare_results(**values):
    """A step writing each of `values` (a function of the iteration) to its key."""
    @step("results_step")
    @writes(*values)
    class ResultsStep(Step):
        def run(self, session):
            produced = {key: make(session.iteration) for key, make in values.items()}
            return produced if len(produced) > 1 else next(iter(produced.values()))


def recorder(values, **config):
    return {"results_step": {}, "data_recorder": {"call_every": 1, "values": values, **config}}


def _saved(session) -> list:
    found, cursor = [], None
    while True:
        result = session.events.read(cursor)
        found.extend(result.events)
        cursor = result.cursor
        if not result.events:
            return [events.decode(e) for e in found if e.type == "session.data_saved"]


def _session_dir(session) -> Path:
    return Path(session.session_config.session_dir)


def test_arrays_and_tables_are_written_as_data_files_each_described_by_an_event(tmp_path):
    declare_results(attention=lambda i: torch.arange(6, dtype=torch.float32).reshape(2, 3) * i,
                    per_layer=lambda i: {"layer": ["fc1", "fc2"], "norm": torch.tensor([0.5, 1.5]) * i,
                                         "frozen": [True, False]})
    session = build_session(tmp_path, recorder({"attention/l3": {"key": "attention", "view": "heatmap"},
                                                "layers": "per_layer"}))
    with session:
        next(session)
        next(session)

    saved = _saved(session)
    assert [(s.name, s.iteration, s.path, s.kind) for s in saved] == [
        ("attention/l3", 1, "data/attention/l3/1.npy", "array"), ("layers", 1, "data/layers/1.csv", "table"),
        ("attention/l3", 2, "data/attention/l3/2.npy", "array"), ("layers", 2, "data/layers/2.csv", "table")]
    array, table = saved[2], saved[3]
    assert (array.shape, array.dtype, array.columns, array.view) == ((2, 3), "float32", None, "heatmap")
    assert (table.shape, table.dtype, table.columns, table.view) == ((2, 3), None, ("layer", "norm", "frozen"), None)

    directory = _session_dir(session)
    np.testing.assert_array_equal(np.load(directory / array.path), np.arange(6, dtype=np.float32).reshape(2, 3) * 2)
    with open(directory / table.path, newline="") as file:
        assert list(csv.reader(file)) == [["layer", "norm", "frozen"], ["fc1", "1.0", "True"], ["fc2", "3.0", "False"]]
    assert not list(directory.rglob("*.partial"))


def test_the_event_reads_back_the_same_from_the_session_event_file(tmp_path):
    declare_results(scores=lambda i: np.ones((4,), dtype=np.int64))
    session = build_session(tmp_path, recorder({"scores": "scores"}))
    with session:
        next(session)
    store = events.FileStore(_session_dir(session) / "events.jsonl")
    (recorded,) = [events.decode(e) for e in store.read(None).events if e.type == "session.data_saved"]
    assert recorded == _saved(session)[0]
    assert (recorded.shape, recorded.dtype) == ((4,), "int64")


@pytest.mark.parametrize("value, problem", [
    (lambda i: 0.5, r"'r' \(iteration_context key 'x'\) is a float, .*record numbers with metrics_recorder"),
    (lambda i: [1, 2], r"is a list, which no data file format writes"),
    (lambda i: {"a": [1, 2], "b": [1]}, r"columns must have equal lengths; got \{'a': 2, 'b': 1\}"),
    (lambda i: {"a": [[1], [2]]}, r"column 'a' holds numbers, booleans or strings; got \[1\]"),
    (lambda i: {"a": [1, None]}, r"for a missing number use nan"),
    (lambda i: {"a": torch.zeros(2, 2)}, r"column 'a' must be 1-D; got shape \(2, 2\)"),
    (lambda i: {"a": "text"}, r"column 'a' must be a list, a tuple or a 1-D tensor"),
    (lambda i: {}, r"at least one column"),
    (lambda i: torch.zeros(2, dtype=torch.bfloat16), r"bfloat16 tensor has no .npy element type"),
    (lambda i: np.array([object()]), r"cannot be written as .npy"),
])
def test_a_value_that_cannot_be_written_is_refused_naming_it_and_leaves_no_file(tmp_path, value, problem):
    declare_results(x=value)
    session = build_session(tmp_path, recorder({"r": "x"}))
    with session, pytest.raises((TypeError, ValueError), match=problem):
        next(session)
    assert not list((_session_dir(session) / "data").rglob("*.*"))


@pytest.mark.parametrize("config, problem", [
    ({"call_every": 0}, "call_every must be a positive integer"),
    ({"values": ["x"]}, "values must be a mapping"),
    ({"values": {"r": ""}}, "non-empty iteration_context key"),
    ({"values": {"../r": "x"}}, "names are folder names"),
    ({"values": {"a//b": "x"}}, "names are folder names"),
    ({"values": {"a": "x", "a/b": "x"}}, "'a' and 'a/b' would share the folder data/a"),
    ({"values": {"eval/checkpoints_best": "x"}}, "fetching a session leaves such folders out"),
    ({"values": {"r": {"key": "x", "view": "pie"}}}, "view must be one of"),
    ({"values": {"r": {"view": "line"}}}, "key"),
    ({"values": {"r": {"key": "x", "colour": "red"}}}, "colour"),
])
def test_a_wrong_config_is_refused_with_what_is_wrong(tmp_path, config, problem):
    with pytest.raises(ValueError, match=problem):
        build_session(tmp_path, {"data_recorder": config})


def test_a_value_no_step_writes_is_refused_when_the_session_is_built(tmp_path):
    with pytest.raises(Exception, match="attention"):
        build_session(tmp_path, {"data_recorder": {"values": {"a": "attention"}}})


def test_an_analysis_session_may_record_data_too(tmp_path):
    session = build_session(tmp_path, {"data_recorder": {}}, session_type="analysis")
    assert "data_recorder" in {hook.name for hook in session.get_all_hooks()}


def test_a_restored_session_keeps_its_recorder_and_an_extension_changes_call_every(tmp_path):
    declare_results(x=lambda i: torch.zeros(2))
    session = build_session(tmp_path, recorder({"r": {"key": "x", "view": "line"}}, call_every=2))
    with session:
        next(session)
    with warnings.catch_warnings():
        warnings.simplefilter("error", FutureWarning)
        restored = TrainingSession.from_state(session.get_state())
    (hook,) = [h for h in restored.get_all_hooks() if h.name == "data_recorder"]
    assert hook.call_every == 2
    assert hook.context_reads() == {"x": "x"}

    restored.apply_extension_overrides(("data_recorder.call_every=3",))
    assert hook.call_every == 3
    with pytest.raises(ValueError, match="does not allow changes to: values"):
        restored.apply_extension_overrides(("data_recorder.values.r=other",))
