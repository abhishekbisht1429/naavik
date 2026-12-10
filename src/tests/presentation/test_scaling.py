"""How the presentations scale: each computes on whole fields (the algebra's operators applied to every
selected session at once), so the number of operator calls a presentation makes does not grow with the
number of sessions it presents. A loop that asks the operators once per session, line or entry would
make a presentation of thousands of sessions take minutes; this keeps one from coming back unnoticed."""

from __future__ import annotations

import json
from collections import Counter

import pytest
import yaml

from naavik import events, presentation
from naavik.components.builtin.observability import SessionMetrics
from naavik.presentation import RecordedSession, Selection
from naavik.quantities import SessionQuantitiesDeclared
from naavik.reporting import discover_sessions, summarize_sessions
from naavik.session.session_events import SESSION_EVENTS_FILE
from naavik.summaries import SummaryOperators
from naavik.summaries.numpy_operators import NumpyOperators

TRAINED = "train-20261118T090000Z-9e04101571a2"
LR = {"component": "optimizer", "path": ["optimizer", "kwargs", "lr"]}
SEED = {"path": ["session_config", "rng_seed"]}
INTO = {"component": "trained_model", "path": ["model_checkpoint_path"]}
LR_SETTING = "optimizer.optimizer.kwargs.lr"
#: How many training runs the small and the large selection have: the large four times the small.
SMALL, LARGE = 4, 16


@pytest.fixture
def counted(monkeypatch):
    """Every call of an operator, by name, while counting is on (`counted.clear()` starts again)."""
    calls: Counter = Counter()
    names = [name for name, member in vars(SummaryOperators).items()
             if not name.startswith("_") and callable(member)]
    for name in names:
        original = getattr(NumpyOperators, name)

        def counting(self, *args, _original=original, _name=name, **kwargs):
            calls[_name] += 1
            return _original(self, *args, **kwargs)

        monkeypatch.setattr(NumpyOperators, name, counting)
    return calls


def calls_of(counted: Counter, present) -> Counter:
    """The operator calls of `present()` once what it reads has been read (a second time)."""
    present()
    counted.clear()
    present()
    return Counter(counted)


# -- stores --------------------------------------------------------------------------------------


def trained(root, runs: int) -> list[RecordedSession]:
    """`runs` training sessions, two seeds of each learning rate, each recording `acc` at 6 iterations."""
    made = []
    for run in range(runs):
        lr, seed = 0.1 * (1 + run // 2), 1 + run % 2
        directory = root / f"run{run:03d}" / "session_20261031_120000"
        directory.mkdir(parents=True)
        config = {"session_config": {"rng_seed": seed, "sessions_dir": str(directory.parent), "max_iterations": 6,
                                     "components_package": "my_project.components"},
                  "optimizer": {"optimizer": {"kind": "sgd", "kwargs": {"lr": lr}}}}
        (directory / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
        with events.EventWriter(events.FileStore(directory / SESSION_EVENTS_FILE)) as writer:
            for iteration in range(1, 7):
                writer.emit(SessionMetrics(iteration=iteration, values={"acc": lr + iteration / 10 + seed / 100}))
        made.append(RecordedSession(f"run{run:03d}", str(directory), f"lr={lr}"))
    return made


def analysed(root, runs: int) -> None:
    """Each of `runs` training runs analysed at checkpoints 10 and 20: `acc` weighed by `n` over 3
    batches, and `norm` a family of 3 layers."""
    index = 0
    for run in range(runs):
        lr, seed = 0.1 * (1 + run // 2), 1 + run % 2
        for checkpoint in (10, 20):
            task_dir = root / "tasks" / "eval" / "probe" / f"{index:03d}"
            session_dir = task_dir / "sessions" / "session_20261201_120000"
            session_dir.mkdir(parents=True)
            path = f"/m/{TRAINED}/tasks/cpu/sweep/{run:03d}/sessions/s/checkpoints/{checkpoint}"
            config = {"session_type": "analysis",
                      "session_config": {"rng_seed": 0, "sessions_dir": str(task_dir / "sessions"), "max_iterations": 3,
                                         "components_package": "my_project.components"},
                      "trained_model": {"model_checkpoint_path": path}}
            (session_dir / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
            (task_dir / "variant.json").write_text("[]")
            source = {"mission": TRAINED, "experiment": f"cpu/sweep/{run:03d}", "checkpoint": path,
                      "iteration": checkpoint, "into": INTO,
                      "variant": [{"address": LR, "value": lr}, {"address": SEED, "value": seed}]}
            (task_dir / "record.json").write_text(json.dumps({"exit_status": 0, "source": source,
                                                              "config_file": "configs/probe.yaml"}))
            with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
                writer.emit(SessionQuantitiesDeclared(quantities={"acc": {"weight": "n"}, "norm": {"family": "layer"}}))
                for batch in range(1, 4):
                    level = lr + checkpoint / 100 + batch / 10
                    writer.emit(SessionMetrics(iteration=batch, values={
                        "acc": level, "n": 4, **{f"norm/l{layer}": level * (layer + 1) for layer in range(3)}}))
            index += 1


# -- the presentations ---------------------------------------------------------------------------


def curves_calls(root, runs, counted):
    sessions = trained(root, runs)
    return calls_of(counted, lambda: presentation.curves(sessions, "acc"))


def across_calls(root, runs, counted):
    trained(root, runs)
    selection = Selection(directories=(str(root),))
    return calls_of(counted, lambda: presentation.across(selection, "acc", LR_SETTING))


def report_calls(root, runs, counted):
    trained(root, runs)
    return calls_of(counted, lambda: summarize_sessions(discover_sessions(str(root)), ["acc"]))


def analysis_calls(present):
    def made(root, runs, counted):
        analysed(root, runs)
        selection = Selection(directories=(str(root),))
        return calls_of(counted, lambda: present(selection))
    return made


PRESENTATIONS = {
    "curves": curves_calls,
    "across": across_calls,
    "a report": report_calls,
    "analysis values": analysis_calls(lambda selection: presentation.analysis_values(selection, "acc")),
    "analysis values of a family": analysis_calls(lambda selection: presentation.analysis_values(selection, "norm")),
    "across checkpoints": analysis_calls(lambda selection: presentation.across_checkpoints(selection, "acc")),
    "value over training": analysis_calls(lambda selection: presentation.value_over_training(selection, "norm")),
    "change between checkpoints": analysis_calls(
        lambda selection: presentation.change_between_checkpoints(selection, "norm")),
}


#: Those still computed a session (or an entry) at a time, and the step of `plan-reading-at-scale` that
#: moves each onto whole fields; strict, so a mark left after its step fails.
NOT_YET_WHOLE = {
    "curves": "step 4: each session's buckets made by its own series",
    "across": "step 4: a summary per session's series",
    "a report": "step 4: a summary per session and metric",
    "analysis values": "step 3: a summary per session and entry",
    "analysis values of a family": "step 3: a summary per session and entry",
    "across checkpoints": "step 3: a summary per session and entry",
    "value over training": "step 3: a summary per session and entry, a field per seed group",
    "change between checkpoints": "step 3: a summary per session and entry, a distance per checkpoint",
}


@pytest.mark.parametrize("name", [
    pytest.param(name, marks=pytest.mark.xfail(strict=True, reason=NOT_YET_WHOLE[name])) if name in NOT_YET_WHOLE
    else name for name in PRESENTATIONS])
def test_a_presentation_asks_the_operators_as_often_for_many_sessions_as_for_few(name, tmp_path, counted):
    present = PRESENTATIONS[name]
    few = present(tmp_path / "few", SMALL, counted)
    many = present(tmp_path / "many", LARGE, counted)
    assert sum(few.values()) > 0, f"{name} asks the operators nothing: the count would prove nothing"
    assert many == few, f"{name}: operator calls grow with the sessions ({dict(few)} for {SMALL} runs, {dict(many)} for {LARGE})"
