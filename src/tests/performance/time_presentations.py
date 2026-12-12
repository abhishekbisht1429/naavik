"""How long the analysis presentations take on a large store: `runs` training
runs (230 by default, of two lengths), each analysed at 20 checkpoints (4,600
analysis sessions, each with a weighted scalar, nine more and a family of 24).

Run by hand, not by the suites:

    PYTHONPATH=src python -m tests.performance.time_presentations STORE --make   # build it once (~1 min)
    PYTHONPATH=src python -m tests.performance.time_presentations STORE

Each presentation is asked twice in one process: the first (cold for the
first one asked) reads the store, the second is what a serving process pays
again for an unchanged store. The bridge's routes are these calls.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import yaml

from naavik import events, presentation
from naavik.components.builtin.observability import SessionMetrics
from naavik.presentation import Selection
from naavik.quantities import SessionQuantitiesDeclared
from naavik.reporting.sessions import discover_sessions
from naavik.session.session_events import SESSION_EVENTS_FILE

TRAINED = "train-20261118T090000Z-9e04101571a2"
LRS = [0.001, 0.003, 0.01, 0.03, 0.1]
WDS = [round(0.0001 * i, 6) for i in range(23)]
SEEDS = [1, 2]
LR = {"component": "optimizer", "path": ["optimizer", "kwargs", "lr"]}
WD = {"component": "optimizer", "path": ["optimizer", "kwargs", "weight_decay"]}
SEED = {"path": ["session_config", "rng_seed"]}
INTO = {"component": "trained_model", "path": ["model_checkpoint_path"]}
SCALARS = [f"m{k}" for k in range(9)]
LAYERS = [f"l{k:02d}" for k in range(24)]
DECLARED = {"acc": {"weight": "n"}, "norm": {"family": "layer"}}
# The settings the runs differ in (besides their seed), as the presentations name them.
LR_SETTING = "optimizer:optimizer.kwargs.lr"
WD_SETTING = "optimizer:optimizer.kwargs.weight_decay"


def make(root: Path, count: int = 230) -> None:
    index = 0
    runs = [(lr, wd, seed) for lr in LRS for wd in WDS for seed in SEEDS][:count]
    for run, (lr, wd, seed) in enumerate(runs):
        length = 1000 * (10 if run % 2 else 13)                      # runs of two lengths
        for k in range(1, 21):
            checkpoint = length * k // 20
            task_dir = root / "tasks" / "eval" / "probe" / f"{index:05d}"
            session_dir = task_dir / "sessions" / "session_20261201_120000"
            session_dir.mkdir(parents=True)
            trained = f"cpu/sweep/{run:03d}"
            path = f"/m/{TRAINED}/tasks/{trained}/sessions/s/checkpoints/{checkpoint}"
            config = {"session_type": "analysis",
                      "session_config": {"rng_seed": 0, "sessions_dir": str(task_dir / "sessions"), "max_iterations": 10,
                                         "components_package": "my_project.components"},
                      "trained_model": {"model_checkpoint_path": path}, "probe": {"depth": 1}}
            (session_dir / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
            (task_dir / "variant.json").write_text("[]")
            source = {"mission": TRAINED, "experiment": trained, "checkpoint": path, "iteration": checkpoint, "into": INTO,
                      "total_iterations": length, "variant": [{"address": LR, "value": lr}, {"address": WD, "value": wd}, {"address": SEED, "value": seed}]}
            (task_dir / "record.json").write_text(json.dumps({"exit_status": 0, "source": source,
                                                              "config_file": "configs/probe.yaml"}))
            with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
                writer.emit(SessionQuantitiesDeclared(quantities=DECLARED))
                for iteration in range(1, 11):
                    level = lr * 3 + k / 20 + iteration / 100
                    values = {"acc": level, "n": 4}
                    values.update({name: level * (j + 1) for j, name in enumerate(SCALARS)})
                    values.update({f"norm/{layer}": level + j for j, layer in enumerate(LAYERS)})
                    writer.emit(SessionMetrics(iteration=iteration, values=values))
            index += 1


def timed(name: str, call) -> None:
    for when in ("first", "again"):
        start = time.perf_counter()
        shown = call()
        computed = time.perf_counter() - start
        text = json.dumps(shown.as_json()) if hasattr(shown, "as_json") else ""
        total = time.perf_counter() - start
        print(f"{name:<46} {when:<6} computed {computed:6.2f} s   with JSON {total:6.2f} s   "
              f"{len(text) / 1e6:6.2f} MB", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("store", type=Path)
    parser.add_argument("--make", action="store_true", help="build the store first (it must not exist)")
    parser.add_argument("--runs", type=int, default=230)
    arguments = parser.parse_args()
    if arguments.make:
        start = time.perf_counter()
        make(arguments.store, arguments.runs)
        print(f"made {arguments.runs * 20} analysis sessions in {time.perf_counter() - start:.1f} s", flush=True)
    selection = Selection(directories=(str(arguments.store),))
    timed("discovery", lambda: discover_sessions(str(arguments.store)))
    timed("analysis_values acc", lambda: presentation.analysis_values(selection, "acc"))
    timed("across_checkpoints acc", lambda: presentation.across_checkpoints(selection, "acc"))
    timed("change_between_checkpoints acc", lambda: presentation.change_between_checkpoints(selection, "acc"))
    timed("value_over_training norm (24)", lambda: presentation.value_over_training(selection, "norm"))
    timed("analysis_values norm (24, every cell)", lambda: presentation.analysis_values(selection, "norm"))
    timed("analysis_values acc, share", lambda: presentation.analysis_values(selection, "acc", along="share"))
    timed("across_checkpoints acc, share", lambda: presentation.across_checkpoints(selection, "acc", along="share"))
    timed("value_over_settings acc (lr x wd)",
          lambda: presentation.value_over_settings(selection, "acc", rows=LR_SETTING, columns=WD_SETTING))
    timed("value_over_settings norm/l00 (lr x wd)",
          lambda: presentation.value_over_settings(selection, "norm", entry="l00", rows=LR_SETTING, columns=WD_SETTING))
    timed("analysis_against acc, m0 by lr", lambda: presentation.analysis_against(selection, "acc", "m0", colour_by=LR_SETTING))
    timed("analysis_against acc, norm/l00, m0 by place",
          lambda: presentation.analysis_against(selection, "acc", "norm/l00", "m0", colour_by=presentation.PLACE_ALONG_TRAINING))


if __name__ == "__main__":
    main()
