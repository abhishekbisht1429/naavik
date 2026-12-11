"""How long listing a launch's checkpoints takes (`find_checkpoints`, as the
Analyse page's `/missions/{m}/checkpoints` asks it): `runs` experiments (230 by
default) of `per_run` checkpoints each, on this machine's disk (a cluster's
shared filesystem is slower).

Run by hand, not by the suites:

    PYTHONPATH=src python -m tests.performance.time_checkpoint_listing FOLDER --make   # build it once
    PYTHONPATH=src python -m tests.performance.time_checkpoint_listing FOLDER
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

from naavik.launcher.ports.local import LocalExecutor
from naavik.launcher.services.checkpoints import find_checkpoints


def tasks_of(runs: int) -> list[str]:
    return [f"cpu/sweep/{index:03d}" for index in range(runs)]


def make(root: Path, runs: int, per_run: int) -> None:
    for task in tasks_of(runs):
        for k in range(1, per_run + 1):
            directory = root / "tasks" / task / "sessions" / "session_20261201_120000" / "checkpoints" / f"iter_{k * 500:08d}"
            directory.mkdir(parents=True)
            (directory / "manifest.json").write_text(json.dumps({
                "format": 1, "iteration": k * 500, "total_iterations": per_run * 500,
                "created_at": "2026-12-01T00:00:00Z", "files": ["model.pt", "optimizer.pt"]}, indent=2))
        (root / "tasks" / task / "config.yaml").write_text("session_config:\n  rng_seed: 1\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("folder", type=Path)
    parser.add_argument("--make", action="store_true", help="build it first (it must not exist)")
    parser.add_argument("--runs", type=int, default=230)
    parser.add_argument("--per-run", type=int, default=20)
    arguments = parser.parse_args()
    if arguments.make:
        make(arguments.folder, arguments.runs, arguments.per_run)
    for configs in (False, True):
        start = time.perf_counter()
        listed = find_checkpoints(LocalExecutor(), str(arguments.folder), tasks_of(arguments.runs), configs=configs)
        count = sum(len(found) for found in listed.checkpoints.values())
        print(f"{count} checkpoints of {arguments.runs} experiments{' with configs' if configs else ''}: "
              f"{time.perf_counter() - start:.2f} s", flush=True)


if __name__ == "__main__":
    main()
