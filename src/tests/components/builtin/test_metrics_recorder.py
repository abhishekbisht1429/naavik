"""`metrics_recorder`: the default way a session reports its values -- a
printed line and a `session.metrics` event each `call_every` iterations --
and `logger`, which it replaces (deprecated)."""

from __future__ import annotations

import warnings

import pytest
import torch

from naavik import events
from naavik.components import Step, step, writes
from naavik.session import TrainingSession
from tests.test_utils import build_session


def declare_accuracy(values=(0.5, 0.75, 1.0)):
    @step("accuracy_step")
    @writes("accuracy")
    class AccuracyStep(Step):
        def run(self, session):
            return torch.tensor(values[session.iteration % len(values)])


def recorder(**config):
    return {"metrics_recorder": {"call_every": 1, "optimizer": False,
                                 "values": {"acc": "accuracy"}, **config}}


def _metrics(session) -> list:
    found, cursor = [], None
    while True:
        result = session.events.read(cursor)
        found.extend(result.events)
        cursor = result.cursor
        if not result.events:
            return [events.decode(e) for e in found if e.type == "session.metrics"]


def test_a_session_records_its_values_as_events_and_prints_them(tmp_path, capsys):
    declare_accuracy()
    session = build_session(tmp_path, {"accuracy_step": {}, **recorder()})
    with session:
        next(session)
        next(session)

    recorded = _metrics(session)
    assert [(m.iteration, m.values) for m in recorded] == [(1, {"acc": 0.75}), (2, {"acc": 1.0})]
    assert recorded[0].lrs is None and recorded[0].loss is None     # optimizer: false
    lines = [line for line in capsys.readouterr().out.splitlines() if line.startswith("Iteration")]
    assert lines == ["Iteration 1/2 | acc: 7.5000e-01", "Iteration 2/2 | acc: 1.0000e+00"]


def test_the_line_goes_to_the_log_file_when_one_is_given(tmp_path):
    declare_accuracy()
    path = tmp_path / "logs" / "metrics.log"
    session = build_session(tmp_path, {"accuracy_step": {}, **recorder(log_file=str(path))})
    with session:
        next(session)
    assert path.read_text() == "Iteration 1/2 | acc: 7.5000e-01\n"


def test_a_fresh_session_records_by_default_and_not_with_the_logger(tmp_path):
    session = build_session(tmp_path)
    hooks = {hook.name for hook in session.get_all_hooks()}
    assert "metrics_recorder" in hooks and "logger" not in hooks


@pytest.mark.parametrize("layout", ["flat", "grouped"])
def test_a_config_still_naming_the_logger_keeps_it_alone_and_is_warned(tmp_path, layout):
    entry = {"logger": {"log_every": 5}}
    with pytest.warns(FutureWarning, match="use metrics_recorder"):
        session = build_session(tmp_path, entry if layout == "flat" else {"hooks": entry})
    hooks = {hook.name for hook in session.get_all_hooks()}
    assert "logger" in hooks and "metrics_recorder" not in hooks     # never two lines


def test_a_restored_session_keeps_its_recorder_and_an_extension_changes_call_every(tmp_path):
    declare_accuracy()
    session = build_session(tmp_path, {"accuracy_step": {}, **recorder(call_every=2)})
    with session:
        next(session)
    with warnings.catch_warnings():
        warnings.simplefilter("error", FutureWarning)            # not deprecated
        restored = TrainingSession.from_state(session.get_state())
    (hook,) = [h for h in restored.get_all_hooks() if h.name == "metrics_recorder"]
    assert hook.call_every == 2

    restored.apply_extension_overrides(("metrics_recorder.call_every=3",))
    assert hook.call_every == 3
    with pytest.raises(ValueError, match="does not allow changes to: values"):
        restored.apply_extension_overrides(("metrics_recorder.values.acc=other",))


@pytest.mark.parametrize("config, problem", [
    ({"call_every": 0}, "call_every must be a positive integer"),
    ({"values": ["accuracy"]}, "values must be a mapping"),
    ({"values": {"acc": ""}}, "non-empty keys"),
    ({"optimizer": "yes"}, "optimizer must be true or false"),
    ({"log_file": ""}, "log_file must be a file path"),
])
def test_a_wrong_config_is_refused_with_what_is_wrong(tmp_path, config, problem):
    with pytest.raises(ValueError, match=problem):
        build_session(tmp_path, {"metrics_recorder": config})


def test_a_value_no_step_writes_is_refused_when_the_session_is_built(tmp_path):
    with pytest.raises(Exception, match="accuracy"):
        build_session(tmp_path, recorder())
