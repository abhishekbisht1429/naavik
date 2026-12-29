"""`data_recorder`: the one way a session records its values, in a section per
kind, each with its own `call_every` -- `scalars` as `session.metrics` events
and a printed line, `tensors` and `tables` as data files in the session
directory, each described by a `session.data_saved` event -- and `logger`,
which it replaces (deprecated)."""

from __future__ import annotations

import csv
import warnings
from pathlib import Path

import numpy as np
import pytest
import torch

from naavik import events
from naavik.components import Step, step, writes
from naavik.components.builtin import SessionDataSaved
from naavik.session import TrainingSession
from tests.test_utils import build_session, make_config


def declare_results(**values):
    """A step writing each of `values` (a function of the iteration) to its key."""
    @step("results_step")
    @writes(*values)
    class ResultsStep(Step):
        def run(self, session):
            produced = {key: make(session.iteration) for key, make in values.items()}
            return produced if len(produced) > 1 else next(iter(produced.values()))


def recorder(**sections):
    return {"results_step": {}, "data_recorder": sections}


def scalars(values, **config):
    return {"call_every": 1, "optimizer": False, "values": values, **config}


def _events(session, kind) -> list:
    found, cursor = [], None
    while True:
        result = session.events.read(cursor)
        found.extend(result.events)
        cursor = result.cursor
        if not result.events:
            return [events.decode(e) for e in found if e.type == kind]


def _metrics(session) -> list:
    return _events(session, "session.metrics")


def _saved(session) -> list:
    return _events(session, "session.data_saved")


def _session_dir(session) -> Path:
    return Path(session.session_config.session_dir)


def _run(session, iterations):
    with session:
        for _ in range(iterations):
            next(session)


def _max_iterations(tmp_path, iterations):
    """`build_session`'s session settings, for `iterations` iterations."""
    settings = make_config(tmp_path, max_iterations=iterations)["session_config"]
    return {"session_config": {**settings, "show_execution_graph": False}}


# -- scalars ------------------------------------------------------------------------------------------

def test_scalars_are_recorded_as_events_and_printed(tmp_path, capsys):
    declare_results(accuracy=lambda i: torch.tensor([0.5, 0.75, 1.0][i % 3]))
    session = build_session(tmp_path, recorder(scalars=scalars({"acc": "accuracy"})))
    _run(session, 2)

    recorded = _metrics(session)
    assert [(m.iteration, m.values) for m in recorded] == [(1, {"acc": 0.75}), (2, {"acc": 1.0})]
    assert recorded[0].lrs is None and recorded[0].loss is None     # optimizer: false
    lines = [line for line in capsys.readouterr().out.splitlines() if line.startswith("Iteration")]
    assert lines == ["Iteration 1/2 | acc: 7.5000e-01", "Iteration 2/2 | acc: 1.0000e+00"]
    assert not _saved(session)


def test_a_dict_of_scalars_is_recorded_one_name_per_entry(tmp_path):
    declare_results(losses=lambda i: {"train": 1.0, "val": {"kl": torch.tensor(2.0)}})
    session = build_session(tmp_path, recorder(scalars=scalars({"loss": "losses"})))
    _run(session, 1)
    assert _metrics(session)[0].values == {"loss/train": 1.0, "loss/val/kl": 2.0}


def test_the_line_goes_to_the_log_file_when_one_is_given(tmp_path):
    declare_results(accuracy=lambda i: 0.75)
    path = tmp_path / "logs" / "metrics.log"
    session = build_session(tmp_path, recorder(scalars=scalars({"acc": "accuracy"}, log_file=str(path))))
    _run(session, 1)
    assert path.read_text() == "Iteration 1/2 | acc: 7.5000e-01\n"


@pytest.mark.parametrize("value, problem", [
    (lambda i: torch.zeros(2), r"'acc' is a tensor of shape \(2,\); a scalar needs one element"),
    (lambda i: "high", r"'acc' is a str, not a number"),
])
def test_a_value_that_is_no_scalar_is_refused_naming_it(tmp_path, value, problem):
    declare_results(accuracy=value)
    session = build_session(tmp_path, recorder(scalars=scalars({"acc": "accuracy"})))
    with session, pytest.raises(TypeError, match=problem):
        next(session)


def test_a_fresh_session_records_its_optimizer_scalars_by_default_and_not_with_the_logger(tmp_path):
    session = build_session(tmp_path)
    (hook,) = [h for h in session.get_all_hooks() if h.name == "data_recorder"]
    assert "logger" not in {h.name for h in session.get_all_hooks()}
    assert hook.call_every == 10 and hook.context_reads() == {}


@pytest.mark.parametrize("layout", ["flat", "grouped"])
def test_a_config_still_naming_the_logger_keeps_it_alone_and_is_warned(tmp_path, layout):
    entry = {"logger": {"log_every": 5}}
    with pytest.warns(FutureWarning, match="use data_recorder.scalars"):
        session = build_session(tmp_path, entry if layout == "flat" else {"hooks": entry})
    hooks = {hook.name for hook in session.get_all_hooks()}
    assert "logger" in hooks and "data_recorder" not in hooks     # never two lines


def test_an_analysis_session_records_by_default_and_prints_its_own_line(tmp_path):
    session = build_session(tmp_path, session_type="analysis")
    (hook,) = [h for h in session.get_all_hooks() if h.name == "data_recorder"]
    assert hook.call_every == 10 and hook.line_prefix == "Analysis iteration"


# -- tensors and tables -------------------------------------------------------------------------------

def test_tensors_and_tables_are_written_as_data_files_each_described_by_an_event(tmp_path):
    declare_results(attention=lambda i: torch.arange(6, dtype=torch.float32).reshape(2, 3) * i,
                    per_layer=lambda i: {"layer": ["fc1", "fc2"], "norm": torch.tensor([0.5, 1.5]) * i,
                                         "frozen": [True, False]})
    session = build_session(tmp_path, recorder(
        tensors={"call_every": 1, "values": {"attention/l3": {"key": "attention", "view": "heatmap"}}},
        tables={"call_every": 1, "values": {"layers": "per_layer"}}))
    _run(session, 2)

    saved = _saved(session)
    assert [(s.name, s.iteration, s.path, s.kind) for s in saved] == [
        ("attention/l3", 1, "data/attention/l3/1.npy", "tensor"), ("layers", 1, "data/layers/1.csv", "table"),
        ("attention/l3", 2, "data/attention/l3/2.npy", "tensor"), ("layers", 2, "data/layers/2.csv", "table")]
    tensor, table = saved[2], saved[3]
    assert (tensor.shape, tensor.dtype, tensor.columns, tensor.view) == ((2, 3), "float32", None, "heatmap")
    assert (table.shape, table.dtype, table.columns, table.view) == ((2, 3), None, ("layer", "norm", "frozen"), None)

    directory = _session_dir(session)
    np.testing.assert_array_equal(np.load(directory / tensor.path), np.arange(6, dtype=np.float32).reshape(2, 3) * 2)
    with open(directory / table.path, newline="") as file:
        assert list(csv.reader(file)) == [["layer", "norm", "frozen"], ["fc1", "1.0", "True"], ["fc2", "3.0", "False"]]
    assert not list(directory.rglob("*.partial"))
    assert not _metrics(session)          # no scalars section: no session.metrics


def test_each_data_file_names_its_format_and_reads_back_through_it(tmp_path):
    from naavik import presentation
    from naavik.data_files import data_file_format

    declare_results(attention=lambda i: torch.arange(6, dtype=torch.float32).reshape(2, 3) * i,
                    per_layer=lambda i: {"layer": ["fc1", "fc2"], "norm": [0.5 * i, 1.5 * i]})
    session = build_session(tmp_path, recorder(
        tensors={"call_every": 1, "values": {"attention": "attention"}},
        tables={"call_every": 1, "values": {"layers": "per_layer"}}))
    _run(session, 2)

    tensor, table = _saved(session)[2:]
    assert (tensor.format, table.format) == ("npy", "csv")
    directory = _session_dir(session)
    np.testing.assert_array_equal(data_file_format(tensor.format, tensor.kind).read(directory / tensor.path),
                                  np.arange(6, dtype=np.float32).reshape(2, 3) * 2)
    read = data_file_format(table.format, table.kind).read(directory / table.path)
    assert (read.columns, read.rows) == (("layer", "norm"), (("fc1", "1.0"), ("fc2", "3.0")))
    # And as it is presented: the same files, found by their events.
    recorded = presentation.RecordedSession("run", str(directory))
    assert presentation.recorded_value(recorded, "attention", view="heatmap").cells.values == (0.0, 2.0, 4.0, 6.0, 8.0, 10.0)
    assert presentation.recorded_value(recorded, "layers", view="table").table.rows == (("fc1", "1.0"), ("fc2", "3.0"))


def test_a_dict_of_tensors_is_written_one_file_per_entry(tmp_path):
    declare_results(outputs=lambda i: {"fc1": torch.ones(2), "block": {"attn": np.zeros((2, 2))}})
    session = build_session(tmp_path, recorder(
        tensors={"call_every": 1, "values": {"layers": {"key": "outputs", "view": "histogram"}}}))
    _run(session, 1)
    saved = _saved(session)
    assert [(s.name, s.path, s.shape, s.view) for s in saved] == [
        ("layers/fc1", "data/layers/fc1/1.npy", (2,), "histogram"),
        ("layers/block/attn", "data/layers/block/attn/1.npy", (2, 2), "histogram")]
    assert np.load(_session_dir(session) / saved[1].path).shape == (2, 2)


def test_the_event_reads_back_the_same_from_the_session_event_file(tmp_path):
    declare_results(scores=lambda i: np.ones((4,), dtype=np.int64))
    session = build_session(tmp_path, recorder(tensors={"call_every": 1, "values": {"scores": "scores"}}))
    _run(session, 1)
    store = events.FileStore(_session_dir(session) / "events.jsonl")
    (recorded,) = [events.decode(e) for e in store.read(None).events if e.type == "session.data_saved"]
    assert recorded == _saved(session)[0]
    assert (recorded.shape, recorded.dtype) == ((4,), "int64")


def test_an_event_stored_when_tensors_were_named_arrays_reads_as_a_tensor():
    stored = SessionDataSaved(name="a", iteration=1, path="data/a/1.npy", kind="array", shape=[2])
    assert (stored.kind, stored.shape) == ("tensor", (2,))


@pytest.mark.parametrize("section, value, problem", [
    ("tensors", lambda i: 0.5, r"tensors value 'r' \(iteration_context key 'x'\) is a float: tensors records "
                               r"tensors .*; record numbers under scalars"),
    ("tensors", lambda i: [1, 2], r"is a list: tensors records tensors and numpy arrays, or a dict of them$"),
    ("tensors", lambda i: {}, r"is an empty dict"),
    ("tensors", lambda i: {"a/b": torch.ones(1)}, r"has the key 'a/b': a dict's keys name folders"),
    ("tensors", lambda i: {"..": torch.ones(1)}, r"has the key '..'"),
    ("tensors", lambda i: {"checkpoints": torch.ones(1)}, r"has the key 'checkpoints'"),
    ("tensors", lambda i: {1: torch.ones(1)}, r"has the key 1"),
    ("tensors", lambda i: torch.zeros(2, dtype=torch.bfloat16), r"bfloat16 tensor has no .npy element type"),
    ("tensors", lambda i: np.array([object()]), r"cannot be written as .npy"),
    ("tables", lambda i: 0.5, r"tables value 'r' .* is a float: tables records tables, .*; record numbers "
                              r"under scalars"),
    ("tables", lambda i: torch.ones(2), r"is a Tensor: tables records tables, .*; record tensors under tensors"),
    ("tables", lambda i: [1, 2], r"is a list: tables records tables, dicts of equal-length columns$"),
    ("tables", lambda i: {"a": [1, 2], "b": [1]}, r"columns must have equal lengths; got \{'a': 2, 'b': 1\}"),
    ("tables", lambda i: {"a": [[1], [2]]}, r"column 'a' holds numbers, booleans or strings; got \[1\]"),
    ("tables", lambda i: {"a": [1, None]}, r"for a missing number use nan"),
    ("tables", lambda i: {"a": torch.zeros(2, 2)}, r"column 'a' must be 1-D; got shape \(2, 2\)"),
    ("tables", lambda i: {"a": "text"}, r"column 'a' must be a list, a tuple or a 1-D tensor"),
    ("tables", lambda i: {}, r"at least one column"),
])
def test_a_value_its_section_cannot_write_is_refused_naming_it_and_leaves_no_file(tmp_path, section, value, problem):
    declare_results(x=value)
    session = build_session(tmp_path, recorder(**{section: {"call_every": 1, "values": {"r": "x"}}}))
    with session, pytest.raises((TypeError, ValueError), match=problem):
        next(session)
    assert not list((_session_dir(session) / "data").rglob("*.*"))


# -- each section on its own cadence ------------------------------------------------------------------

def test_each_section_records_on_its_own_call_every_and_the_first_and_last_iteration(tmp_path):
    declare_results(accuracy=lambda i: float(i), attention=lambda i: torch.ones(1))
    config = recorder(scalars=scalars({"acc": "accuracy"}, call_every=2),
                      tensors={"call_every": 3, "values": {"attention": "attention"}})
    config.update(_max_iterations(tmp_path, 7))
    session = build_session(tmp_path, config)
    (hook,) = [h for h in session.get_all_hooks() if h.name == "data_recorder"]
    assert hook.call_every == 1                      # gcd(2, 3)
    _run(session, 7)
    assert [m.iteration for m in _metrics(session)] == [1, 2, 4, 6, 7]
    assert [s.iteration for s in _saved(session)] == [1, 3, 6, 7]


def test_a_value_a_hook_writes_less_often_than_the_recorder_runs_is_refused_when_built(tmp_path):
    from naavik.components import IterationHook, hook

    @hook("every_four")
    @writes("val_kl")
    class EveryFour(IterationHook):
        call_every = 4

        def pre_iteration_callback(self, session):
            return 1.0

        def post_iteration_callback(self, session):
            return None

    with pytest.raises(Exception, match=r"val_kl.*multiple of 4"):
        build_session(tmp_path, {"every_four": {}, "data_recorder": {"scalars": scalars(
            {"kl": "val_kl"}, call_every=8), "tensors": {"call_every": 2, "values": {"t": "val_kl"}}}})
    session = build_session(tmp_path, {"every_four": {}, "data_recorder#validation": {
        "scalars": scalars({"kl": "val_kl"}, call_every=8)}})
    assert {h.name for h in session.get_all_hooks()} >= {"data_recorder", "data_recorder#validation"}


# -- several instances --------------------------------------------------------------------------------

def test_instances_recording_different_names_record_side_by_side(tmp_path):
    declare_results(accuracy=lambda i: 0.5, kl=lambda i: 2.0, attention=lambda i: torch.ones(1))
    session = build_session(tmp_path, {**recorder(scalars=scalars({"acc": "accuracy"}),
                                                  tensors={"call_every": 1, "values": {"kl": "attention"}}),
                                       "data_recorder#validation": {"scalars": scalars({"kl": "kl"})}})
    _run(session, 1)
    assert sorted((m.values for m in _metrics(session)), key=str) == [{"acc": 0.5}, {"kl": 2.0}]
    assert [s.name for s in _saved(session)] == ["kl"]       # a scalar and a tensor may share a name


def test_two_instances_recording_one_scalar_name_are_refused_naming_both(tmp_path):
    declare_results(accuracy=lambda i: 0.5)
    with pytest.raises(ValueError, match=r"data_recorder and data_recorder#val both record the scalar 'acc': "
                                         r"the run's charts and metrics table would keep only one"):
        build_session(tmp_path, {**recorder(scalars=scalars({"acc": "accuracy"})),
                                 "data_recorder#val": {"scalars": scalars({"acc": "accuracy"})}})


@pytest.mark.parametrize("first, second, problem", [
    ({"tensors": {"values": {"a": "x"}}}, {"tables": {"values": {"a": "x"}}},
     r"data_recorder records 'a' and data_recorder#b records 'a': both would write into the folder data/a"),
    ({"tensors": {"values": {"a": "x"}}}, {"tensors": {"values": {"a/b": "x"}}},
     r"data_recorder records 'a' and data_recorder#b records 'a/b'"),
    ({"tables": {"values": {"a/b": "x"}}}, {"tensors": {"values": {"a": "x"}}},
     r"data_recorder#b records 'a' and data_recorder records 'a/b'"),
])
def test_two_instances_writing_into_one_data_folder_are_refused_naming_both(tmp_path, first, second, problem):
    declare_results(x=lambda i: torch.ones(1))
    with pytest.raises(ValueError, match=problem):
        build_session(tmp_path, {"results_step": {}, "data_recorder": first, "data_recorder#b": second})


def test_an_instance_whose_own_config_is_wrong_is_refused_for_its_own_problem(tmp_path):
    with pytest.raises(ValueError, match="scalars.call_every must be a positive integer"):
        build_session(tmp_path, {"data_recorder#b": {"scalars": {"call_every": 0}}})


# -- the config ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("config, problem", [
    ({}, "data_recorder records nothing: give scalars, tensors, tables or summaries"),
    ({"scalars": {"optimizer": False}}, "data_recorder.scalars records nothing"),
    ({"tensors": {"call_every": 5}}, "data_recorder.tensors records nothing: give values"),
    ({"tables": {}}, "data_recorder.tables records nothing"),
    ({"scalars": "often"}, "data_recorder.scalars must be a mapping"),
    ({"scalars": {"every": 2}}, r"data_recorder.scalars has unknown keys \['every'\]"),
    ({"tensors": {"optimizer": True, "values": {"a": "x"}}}, r"data_recorder.tensors has unknown keys \['optimizer'\]"),
    ({"scalars": {"call_every": 0}}, "scalars.call_every must be a positive integer"),
    ({"tables": {"call_every": True, "values": {"a": "x"}}}, "tables.call_every must be a positive integer"),
    ({"scalars": {"values": ["accuracy"]}}, "scalars.values must be a mapping"),
    ({"scalars": {"values": {"acc": ""}}}, "non-empty iteration_context keys"),
    ({"scalars": {"optimizer": "yes"}}, "scalars.optimizer must be true or false"),
    ({"scalars": {"log_file": ""}}, "scalars.log_file must be a file path"),
    ({"tensors": {"values": ["x"]}}, "tensors.values must be a mapping"),
    ({"tensors": {"values": {"r": ""}}}, "non-empty iteration_context key"),
    ({"tensors": {"values": {"../r": "x"}}}, "names are folder names"),
    ({"tables": {"values": {"a//b": "x"}}}, "names are folder names"),
    ({"tensors": {"values": {"a": "x", "a/b": "x"}}}, "'a' and 'a/b' would share the folder data/a"),
    ({"tensors": {"values": {"a": "x"}}, "tables": {"values": {"a/b": "y"}}}, "would share the folder data/a"),
    ({"tensors": {"values": {"a": "x"}}, "tables": {"values": {"a": "y"}}}, "'a' under both tensors and tables"),
    ({"tensors": {"values": {"eval/checkpoints_best": "x"}}}, "fetching a session leaves such folders out"),
    ({"tensors": {"values": {"r": {"key": "x", "view": "pie"}}}}, "view must be one of"),
    ({"tables": {"values": {"r": {"view": "line"}}}}, "key"),
    ({"tensors": {"values": {"r": {"key": "x", "colour": "red"}}}}, "colour"),
    ({"tensors": {"values": {"r": 3}}}, "must be a key or"),
    ({"values": {"a": "x"}}, r"move values into them: values -> tensors.values"),
    ({"call_every": 5, "optimizer": False}, r"move call_every, optimizer into them: call_every -> each section's "
                                            r"call_every; optimizer -> scalars.optimizer"),
    ({"log_file": "a.log"}, r"log_file -> scalars.log_file"),
])
def test_a_wrong_config_is_refused_with_what_is_wrong(tmp_path, config, problem):
    with pytest.raises(ValueError, match=problem):
        build_session(tmp_path, {"data_recorder": config})


def test_a_value_no_step_writes_is_refused_when_the_session_is_built(tmp_path):
    with pytest.raises(Exception, match="attention"):
        build_session(tmp_path, {"data_recorder": {"tensors": {"values": {"a": "attention"}}}})


@pytest.mark.parametrize("name, rewritten", [
    ("metrics_recorder", "data_recorder: {scalars: {...}}"),
    ("metrics_recorder#validation", "data_recorder#validation: {scalars: {...}}"),
])
def test_a_config_naming_the_removed_metrics_recorder_is_told_how_to_write_it(tmp_path, name, rewritten):
    with pytest.raises(ValueError, match="(?s)'metrics_recorder' was removed; data_recorder does its work.*"
                                         + rewritten.replace("{", r"\{").replace("}", r"\}").replace(".", r"\.")):
        build_session(tmp_path, {name: {"call_every": 5}})


def test_a_checkpoint_naming_the_removed_metrics_recorder_says_why_it_cannot_resume(tmp_path):
    session = build_session(tmp_path)
    state = session.get_state()
    states = state["components_state"]
    states["metrics_recorder#val"] = {**states["data_recorder"], "implementation": "metrics_recorder"}
    with pytest.raises(ValueError, match="(?s)'metrics_recorder#val' is not registered.*was removed.*cannot be "
                                         "resumed or extended here: start the run again with "
                                         "data_recorder#val"):
        TrainingSession.from_state(state)


# -- restored and extended ----------------------------------------------------------------------------

def test_a_restored_session_keeps_its_recorder_and_an_extension_changes_a_sections_call_every(tmp_path):
    declare_results(accuracy=lambda i: 0.5, x=lambda i: torch.zeros(2))
    session = build_session(tmp_path, recorder(scalars=scalars({"acc": "accuracy"}, call_every=4),
                                               tensors={"call_every": 6, "values": {"r": {"key": "x", "view": "line"}}}))
    _run(session, 1)
    with warnings.catch_warnings():
        warnings.simplefilter("error", FutureWarning)            # not deprecated
        restored = TrainingSession.from_state(session.get_state())
    (hook,) = [h for h in restored.get_all_hooks() if h.name == "data_recorder"]
    assert hook.call_every == 2
    assert hook.context_reads() == {"accuracy": "accuracy", "x": "x"}

    restored.apply_extension_overrides(("data_recorder.tensors.call_every=9",))
    assert hook.call_every == 1                                  # gcd(4, 9)
    with pytest.raises(ValueError, match=r"does not allow changes to: tensors.values.r .*it may change "
                                         r"scalars.call_every, tensors.call_every"):
        restored.apply_extension_overrides(("data_recorder.tensors.values.r=other",))
    with pytest.raises(ValueError, match=r"does not allow changes to: tables"):
        restored.apply_extension_overrides(("data_recorder.tables.call_every=3",))


# What is declared of the quantities ---------------------------------------------------------


def _declared(session) -> list:
    return _events(session, "session.quantities_declared")


def test_what_an_entry_declares_of_its_quantity_is_said_once_before_anything_is_recorded(tmp_path):
    from naavik.quantities import QuantityDeclaration

    declare_results(accuracy=lambda i: 0.5 + 0.1 * i, batch=lambda i: 4, norms=lambda i: {"fc1": 1.0 * i, "fc2": 2.0 * i},
                    attention=lambda i: torch.zeros(3 + i, 2, 5), fitted=lambda i: 0.25 * i)
    session = build_session(tmp_path, recorder(
        scalars=scalars({"acc": {"key": "accuracy", "weight": "batch_size"}, "batch_size": "batch",
                         "norm": {"key": "norms", "family": "layer"}, "probe": {"key": "fitted", "role": "progress"}}),
        tensors={"call_every": 1, "values": {"attention": {
            "key": "attention", "view": "heatmap", "axes": ["sample", "layer", "head"], "sample_axis": "sample",
            "labels": {"layer": ["fc1", "fc2"]}}}}))
    _run(session, 2)

    (said,) = _declared(session)
    assert said.quantities == {
        "acc": {"weight": "batch_size"}, "norm": {"family": "layer"}, "probe": {"role": "progress"},
        "attention": {"sample_axis": "sample", "axes": ["sample", "layer", "head"], "labels": {"layer": ["fc1", "fc2"]}}}
    assert said.declarations()["attention"] == QuantityDeclaration(
        axes=("sample", "layer", "head"), labels={"layer": ("fc1", "fc2")}, sample_axis="sample")
    # A family is recorded as it always was, a name per key; the sample axis's length differs by iteration.
    assert _metrics(session)[1].values == {"acc": 0.7, "batch_size": 4.0, "norm/fc1": 2.0, "norm/fc2": 4.0, "probe": 0.5}
    assert [saved.shape for saved in _saved(session)] == [(4, 2, 5), (5, 2, 5)]
    # Said before the first value: whoever reads the events knows how to read what follows.
    kinds = [event.type for event in session.events.read(None).events
             if event.type in ("session.quantities_declared", "session.metrics", "session.data_saved")]
    assert kinds[0] == "session.quantities_declared" and kinds.count("session.quantities_declared") == 1


def test_a_recorder_that_declares_nothing_says_nothing(tmp_path):
    declare_results(accuracy=lambda i: 0.5)
    session = build_session(tmp_path, recorder(scalars=scalars({"acc": "accuracy"})))
    _run(session, 1)
    assert _declared(session) == [] and _metrics(session)[0].values == {"acc": 0.5}


def test_a_declaration_reads_back_the_same_from_plain_data_and_from_the_session_event_file(tmp_path):
    from naavik.quantities import ROLES, QuantityDeclaration, SessionQuantitiesDeclared

    assert ROLES == ("progress", "sample")
    whole = QuantityDeclaration(role="sample", family="layer", axes=("sample", "head"), labels={"head": ("a", "b")},
                                sample_axis="sample")
    assert QuantityDeclaration.from_json(json_round_trip(whole.as_json())) == whole
    assert QuantityDeclaration().as_json() == {} and not QuantityDeclaration().declares and whole.declares
    assert QuantityDeclaration.from_json({"weight": "n"}) == QuantityDeclaration(weight="n")
    said = SessionQuantitiesDeclared(quantities={"acc": {"weight": "n"}, "attention": whole.as_json()})
    store = events.FileStore(tmp_path / "events.jsonl")
    with events.EventWriter(store) as writer:
        writer.emit(said)
    (stored,) = [events.decode(e) for e in store.read(None).events if e.type == "session.quantities_declared"]
    assert stored.declarations() == {"acc": QuantityDeclaration(weight="n"), "attention": whole}
    for wrong, why in (({"role": "time"}, "role is one of progress, sample"), ({"colour": "red"}, "got \\['colour'\\]"),
                       ("acc", "is a mapping")):
        with pytest.raises(ValueError, match=why):
            QuantityDeclaration.from_json(wrong)


def test_how_a_quantity_is_combined_over_batches_is_declared_where_it_is_recorded(tmp_path):
    from naavik.quantities import COMBINES, QuantityDeclaration

    assert COMBINES == ("mean", "sum", "min", "max", "last", "concat")
    declare_results(accuracy=lambda i: 0.5, batch=lambda i: 4, correct=lambda i: 2, scores=lambda i: torch.zeros(3 + i, 2),
                    rows=lambda i: {"image": [i, i + 1], "iou": [0.5, 0.6]}, activations=lambda i: torch.zeros(4, 3))
    session = build_session(tmp_path, recorder(
        scalars=scalars({"acc": {"key": "accuracy", "combine": "mean", "weight": "batch_size"}, "batch_size": "batch",
                         "n_correct": {"key": "correct", "combine": "sum"}}),
        tensors={"call_every": 1, "values": {"scores": {"key": "scores", "axes": ["image", "metric"], "sample_axis": "image",
                                                        "combine": "concat"}}},
        tables={"call_every": 1, "values": {"per_image": {"key": "rows", "combine": "concat"}}},
        summaries={"call_every": 1, "values": {"activations": {"key": "activations", "axes": ["sample", "unit"],
                                                               "sample_axis": "sample", "combine": "max"}}}))
    _run(session, 2)

    (said,) = _declared(session)
    declared = said.declarations()
    assert {name: each.combine for name, each in declared.items()} == {
        "acc": "mean", "n_correct": "sum", "scores": "concat", "per_image": "concat", "activations": "max"}
    assert "batch_size" not in declared                                       # nothing said of it: not combined
    assert QuantityDeclaration.from_json(json_round_trip(declared["acc"].as_json())) == declared["acc"]


def test_a_weight_and_a_progress_role_already_say_how_a_quantity_is_combined():
    from naavik.quantities import QuantityDeclaration

    assert QuantityDeclaration().combined_by is None                          # nothing chooses one for it
    assert QuantityDeclaration(weight="n").combined_by == "mean"              # a weight is a mean's
    assert QuantityDeclaration(role="progress").combined_by == "last"         # the last step's value is its result
    assert QuantityDeclaration(role="sample").combined_by is None
    assert QuantityDeclaration(role="progress", combine="max").combined_by == "max"    # what is said stands
    assert QuantityDeclaration(axes=("sample",), sample_axis="sample").combined_by is None


def json_round_trip(data):
    import json

    return json.loads(json.dumps(data))


@pytest.mark.parametrize("config, problem", [
    ({"scalars": {"values": {"acc": {"key": "x", "role": "time"}}}}, r"scalars.values.acc: role is one of progress, sample; got 'time'"),
    ({"scalars": {"values": {"acc": {"key": "x", "weight": "n"}}}},
     r"scalars.values.acc.weight names 'n', which is not a scalar this recorder records \(scalars.values has: acc\)"),
    ({"scalars": {"values": {"acc": {"key": "x", "weight": "acc"}}}}, r"a quantity is not its own weight"),
    ({"scalars": {"values": {"acc": {"key": "x", "weight": "n"}, "n": {"key": "y", "family": "layer"}}}},
     r"names 'n', a family: a weight is one scalar"),
    ({"scalars": {"values": {"acc": {"key": "x", "view": "line"}}}}, r"scalars.values.acc is \{key, weight, role, family, combine\}, key required"),
    ({"scalars": {"values": {"acc": {"weight": "n"}}}}, r"key required"),
    ({"scalars": {"values": {"acc": {"key": "x", "family": "a/b"}}}}, r"family names an axis, not a path"),
    ({"scalars": {"call_every": 4, "values": {"n": "y"}}, "tensors": {"call_every": 6, "values": {"t": {"key": "x", "weight": "n"}}}},
     r"t is recorded every 6 iterations and its weight n every 4.*make tensors.call_every a multiple of scalars.call_every"),
    ({"tensors": {"values": {"t": {"key": "x", "weight": "n"}}}}, r"which is not a scalar this recorder records \(scalars.values has: none\)"),
    ({"tensors": {"values": {"t": {"key": "x", "sample_axis": "sample"}}}}, r"sample_axis is one of the value's axes \(none declared\)"),
    ({"tensors": {"values": {"t": {"key": "x", "axes": ["a", "a"]}}}}, r"axes names each once; a is there twice"),
    ({"tensors": {"values": {"t": {"key": "x", "axes": "a"}}}}, r"axes is a list of names"),
    ({"tensors": {"values": {"t": {"key": "x", "axes": ["a"], "labels": {"b": ["u"]}}}}}, r"got labels of b"),
    ({"tensors": {"values": {"t": {"key": "x", "axes": ["a"], "sample_axis": "a", "labels": {"a": ["u"]}}}}},
     r"the sample axis 'a' has no labels"),
    ({"tensors": {"values": {"t": {"key": "x", "axes": ["a"], "family": "a"}}}}, r"the family's axis 'a' is not one of the value's own axes"),
    ({"scalars": {"values": {"n": "y"}}, "tensors": {"values": {"t": {"key": "x", "axes": ["a"], "sample_axis": "a", "weight": "n"}}}},
     r"a sample axis or a weight, not both"),
    ({"tables": {"values": {"r": {"key": "x", "role": "sample"}}}}, r"tables.values.r is \{key, view, combine\}, key required"),
    ({"scalars": {"values": {"acc": {"key": "x", "combine": "median"}}}},
     r"scalars.values.acc: combine is one of mean, sum, min, max, last, concat; got 'median'"),
    ({"scalars": {"values": {"acc": {"key": "x", "weight": "n", "combine": "sum"}, "n": "y"}}},
     r"a weight is what a mean weighs each value by: with combine 'sum' it has no use"),
    ({"tensors": {"values": {"t": {"key": "x", "combine": "concat"}}}},
     r"tensors.values.t: combine concat joins a tensor's records along its sample axis; name it"),
    ({"tables": {"values": {"r": {"key": "x", "combine": "mean"}}}}, r"tables.values.r.combine is one of concat for tables; got 'mean'"),
    ({"summaries": {"values": {"s": {"key": "x", "combine": "concat"}}}},
     r"summaries.values.s.combine is one of mean, sum, min, max, last for summaries; got 'concat'"),
])
def test_a_declaration_that_cannot_be_read_is_refused_when_the_session_is_built(tmp_path, config, problem):
    with pytest.raises(ValueError, match=problem):
        build_session(tmp_path, {"data_recorder": config})


@pytest.mark.parametrize("section, spec, value, problem", [
    ("scalars", {"key": "result", "family": "layer"}, 0.5, "declares the family 'layer': its value is a dict with an entry per layer; got a float"),
    ("scalars", {"key": "result", "family": "layer"}, {"a": {"b": 1.0}}, "a value per layer, not dicts of dicts \\(r/a/b\\)"),
    ("tensors", {"key": "result", "family": "layer"}, torch.zeros(2), "declares the family 'layer'.*got a Tensor"),
    ("tensors", {"key": "result", "axes": ["layer", "head"]}, torch.zeros(2), "declares 2 axes \\(layer, head\\) and has 1: shape \\(2,\\)"),
    ("tensors", {"key": "result", "axes": ["layer"], "labels": {"layer": ["a", "b"]}}, torch.zeros(3),
     "declares 2 labels along layer and has 3 there"),
    ("tensors", {"key": "result", "family": "layer", "axes": ["head"]}, {"fc1": torch.zeros(2), "fc2": torch.zeros(2, 2)},
     "r/fc2 declares 1 axes \\(head\\) and has 2"),
])
def test_a_value_that_is_not_what_its_entry_declares_is_refused_naming_it(tmp_path, section, spec, value, problem):
    declare_results(result=lambda i: value)
    sections = {section: {"call_every": 1, "values": {"r": spec}, **({"optimizer": False} if section == "scalars" else {})}}
    session = build_session(tmp_path, recorder(**sections))
    with pytest.raises((TypeError, ValueError), match=problem):
        _run(session, 1)


# Summaries: a value reduced over its samples where it is computed -----------------------------


def test_a_summary_is_the_value_reduced_over_its_samples_where_it_was_computed(tmp_path):
    from naavik import presentation
    from naavik.data_files import data_file_format
    from naavik.summaries import summary_operators

    # [sample, layer, head]: batches of 3 and then 5 samples of a 2 x 2 value.
    batch = lambda i: torch.arange((2 * i + 1) * 4, dtype=torch.float32).reshape(2 * i + 1, 2, 2) * i  # noqa: E731
    declare_results(attention=batch)
    declared = {"key": "attention", "axes": ["sample", "layer", "head"], "sample_axis": "sample", "labels": {"layer": ["fc1", "fc2"]}}
    session = build_session(tmp_path, recorder(tensors={"call_every": 1, "values": {"raw": declared}},
                                               summaries={"call_every": 1, "values": {"reduced": declared}}))
    _run(session, 2)

    reduced = [saved for saved in _saved(session) if saved.name == "reduced"]
    assert [(saved.kind, saved.format, saved.path, saved.shape) for saved in reduced] == [
        ("summary", "summary", "data/reduced/1.npz", (2, 2)), ("summary", "summary", "data/reduced/2.npz", (2, 2))]
    (said,) = _declared(session)
    assert said.quantities["reduced"] == said.quantities["raw"]
    directory = _session_dir(session)
    operators = summary_operators("numpy")
    for iteration, saved in enumerate(reduced, start=1):
        parts = data_file_format(saved.format, saved.kind).read(directory / saved.path)
        samples = batch(iteration).numpy().astype(np.float64)
        assert parts["count"].tolist() == [[len(samples)] * 2] * 2 and parts["nonfinite"].sum() == 0
        summaries = operators.of_parts({name: part.reshape(-1) for name, part in parts.items()})
        np.testing.assert_allclose(operators.mean(summaries).reshape(2, 2), samples.mean(axis=0))
        np.testing.assert_allclose(operators.sample_deviation(summaries).reshape(2, 2), samples.std(axis=0, ddof=1))
        np.testing.assert_array_equal(parts["low"], samples.min(axis=0))
        np.testing.assert_array_equal(parts["high"], samples.max(axis=0))
        assert set(parts["first_iteration"].reshape(-1).tolist()) == {iteration}
    # Presented, it is drawn as the mean of each entry, and said to be a summary.
    recorded = presentation.RecordedSession("run", str(directory))
    shown = presentation.recorded_value(recorded, "reduced", view="heatmap")
    assert (shown.kind, shown.shape, shown.iteration) == ("summary", (2, 2), 2)
    assert shown.cells.values == tuple(batch(2).numpy().astype(np.float64).mean(axis=0).reshape(-1))
    assert shown.notes == ("a summary: the mean of each entry over its samples (20 values counted)",)
    assert {quantity.name: quantity.kind for quantity in presentation.quantities([recorded])} == {"raw": "tensor", "reduced": "summary"}


def test_a_value_without_a_sample_axis_is_summarised_as_one_sample(tmp_path):
    from naavik.data_files import data_file_format

    declare_results(weights=lambda i: np.array([1.0, float("nan"), 3.0]) * i)
    session = build_session(tmp_path, recorder(summaries={"call_every": 1, "values": {"w": "weights"}}))
    _run(session, 1)
    (saved,) = _saved(session)
    parts = data_file_format(saved.format, saved.kind).read(_session_dir(session) / saved.path)
    assert (saved.shape, parts["count"].tolist(), parts["nonfinite"].tolist(), parts["low"][0], parts["high"][2]) == ((3,), [1, 0, 1], [0, 1, 0], 1.0, 3.0)
    assert _declared(session) == []


@pytest.mark.skipif(not torch.cuda.is_available(), reason="needs a GPU")
def test_a_summary_is_reduced_on_the_device_its_value_is_on(tmp_path):
    from naavik.data_files import data_file_format

    declare_results(scores=lambda i: torch.arange(12, dtype=torch.float32, device="cuda").reshape(4, 3))
    session = build_session(tmp_path, recorder(summaries={"call_every": 1, "values": {
        "s": {"key": "scores", "axes": ["sample", "class"], "sample_axis": "sample"}}}))
    _run(session, 1)
    (saved,) = _saved(session)
    parts = data_file_format(saved.format, saved.kind).read(_session_dir(session) / saved.path)
    assert parts["count"].tolist() == [4, 4, 4] and parts["high"].tolist() == [9.0, 10.0, 11.0]


@pytest.mark.parametrize("config, problem", [
    ({"summaries": {"values": {"s": {"key": "x", "weight": "n"}}}}, r"summaries.values.s is \{key, view, axes, labels, sample_axis, role, combine\}, key required"),
    ({"summaries": {"values": {"s": {"key": "x", "sample_axis": "sample"}}}}, r"summaries.values.s: sample_axis is one of the value's axes"),
    ({"summaries": {"call_every": 0, "values": {"s": "x"}}}, r"summaries.call_every"),
    ({"summaries": {}}, r"data_recorder.summaries records nothing: give values"),
    ({"tensors": {"values": {"s": "x"}}, "summaries": {"values": {"s": "y"}}}, r"records 's' under both"),
])
def test_a_wrong_summaries_section_is_refused_with_what_is_wrong(tmp_path, config, problem):
    with pytest.raises(ValueError, match=problem):
        build_session(tmp_path, {"data_recorder": config})


@pytest.mark.parametrize("spec, value, problem", [
    ({"key": "result", "axes": ["sample", "head"], "sample_axis": "sample"}, torch.zeros(0, 3), "has no sample at iteration 1: its sample axis is empty"),
    ("result", torch.zeros(2, dtype=torch.complex64), "is a torch.complex64 tensor: real numbers are summarised"),
    ("result", 0.5, "is a float: tensors records tensors and numpy arrays"),
    ({"key": "result", "axes": ["sample"], "sample_axis": "sample"}, torch.zeros(2, 3), "declares 1 axes \\(sample\\) and has 2"),
])
def test_a_value_that_cannot_be_summarised_is_refused_naming_it_and_leaves_no_file(tmp_path, spec, value, problem):
    declare_results(result=lambda i: value)
    session = build_session(tmp_path, recorder(summaries={"call_every": 1, "values": {"r": spec}}))
    with pytest.raises((TypeError, ValueError), match=problem):
        _run(session, 1)
    assert not list(_session_dir(session).rglob("*.npz")) and not list(_session_dir(session).rglob("*.partial"))
