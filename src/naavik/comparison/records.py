"""What experiments' runs recorded beside their configs: the code each ran,
where, its environment, its devices and what it cost. Read on this machine
(a launch's folder when it ran here, else its fetched copy: each holds its
runs' records), never from another host: a launch not here is named."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

from naavik.comparison.effective import parts_of

#: The groups of facts, in the order they are told.
CODE, WHERE, ENVIRONMENT, DEVICES, COST = "code", "where", "environment", "devices", "cost"

#: What a fact's values count, when they add up over experiments (several experiments' is their sum).
HOURS, COUNT = "hours", "count"


@dataclass(frozen=True)
class RecordFact:
    """One thing the records say, of each experiment (`values`, in their order; None: it has no record of it)."""

    group: str
    name: str
    values: tuple[Any, ...]
    #: What its values count when they add up over experiments (`HOURS`, `COUNT`); None: they are said, not added.
    unit: str | None = None

    @property
    def differs(self) -> bool:
        """The experiments with a record do not all say the same."""
        return len({repr(value) for value in self.values if value is not None}) > 1


@dataclass(frozen=True)
class ExperimentRecords:
    """`experiment_records`' answer."""

    experiments: tuple[str, ...]
    facts: tuple[RecordFact, ...]
    #: How many runs (attempts) each experiment has a record of.
    attempts: tuple[int, ...]
    #: The launches whose records are not on this machine (fetch them).
    not_here: tuple[str, ...] = ()
    problems: tuple[str, ...] = ()


def experiment_records(experiments: Iterable[str], *, receipts_dir: str | Path | None = None,
                       fetched: str | Path | None = None) -> ExperimentRecords:
    """What the runs of `experiments` (graph ids) recorded: the code (its commit; whether a snapshot of
    uncommitted changes), the host, the environment (python, torch, CUDA, the packages' hash, the framework's
    version and commit) and the devices (each rank's, how many workers) of each experiment's latest run; and its
    cost over every run of it (resumes and restarts: how many, their hours summed, GPUs used x hours, how the
    latest ended)."""
    from naavik.comparison.experiments import launches_of
    from naavik.launcher.actions.experiments import gpus_used, run_hours
    from naavik.reporting.sessions import ReportError
    from naavik.reporting.sources import NotFetched, mission_sources
    from naavik.runs.registry import RUN_RECORDS, list_runs

    experiments = tuple(dict.fromkeys(experiments))
    views = {view.batch_id: view for view in launches_of(experiments, receipts_dir=receipts_dir)}
    if fetched is None:                      # the project's, found once for all the launches
        from naavik.launcher.actions.experiments import fetch_destination

        fetched = fetch_destination(Path("."))
    runs_of: dict[str, list] = {}
    not_here, problems = [], []
    for launch in dict.fromkeys(parts_of(experiment)[0] for experiment in experiments):
        view = views.get(launch)
        if view is None or view.receipt_path is None:
            problems.append(f"{launch} has no receipt here: its records are not read")
            continue
        try:
            (source,) = mission_sources([str(view.receipt_path)], fetched=fetched)
        except NotFetched:
            not_here.append(launch)
            continue
        except ReportError as error:
            problems.append(f"{launch}'s records cannot be read: {error}")
            continue
        runs, unread = list_runs(Path(source.path, RUN_RECORDS))
        problems += unread
        for run in reversed(runs):                                      # the first started first
            runs_of.setdefault(f"{launch}/{run.launch.get('task')}", []).append(run)

    rows: dict[tuple[str, str], list] = {}
    units: dict[tuple[str, str], str] = {}

    def say(at: int, group: str, name: str, value: Any, unit: str | None = None) -> None:
        rows.setdefault((group, name), [None] * len(experiments))[at] = value
        if unit:
            units[(group, name)] = unit

    attempts = []
    for at, experiment in enumerate(experiments):
        its = runs_of.get("/".join(parts_of(experiment)), [])
        attempts.append(len(its))
        if not its:
            continue
        latest = its[-1]
        code, environment = latest.code or {}, latest.record.get("environment") or {}
        framework = environment.get("framework") if isinstance(environment.get("framework"), dict) else {}
        say(at, CODE, "commit", code.get("base_sha") if code.get("snapshot") else code.get("sha"))
        say(at, CODE, "uncommitted changes", bool(code.get("snapshot") or code.get("dirty")) if code else None)
        say(at, WHERE, "host", latest.host)
        for name in ("python", "torch", "cuda"):
            say(at, ENVIRONMENT, name, environment.get(name))
        say(at, ENVIRONMENT, "packages", (environment.get("packages_sha256") or None) and environment["packages_sha256"][:12])
        say(at, ENVIRONMENT, "framework", framework.get("version"))
        say(at, ENVIRONMENT, "framework commit", framework.get("sha") and (
            framework["sha"][:10] + (" (uncommitted changes)" if framework.get("dirty") else "")))
        ranks = [facts for _, facts in sorted(latest.ranks.items())]
        say(at, DEVICES, "devices", _devices(ranks))
        say(at, DEVICES, "workers", next((facts.get("world_size") for facts in ranks if facts.get("world_size")), None))
        say(at, COST, "runs", len(its), COUNT)
        hours = [run_hours(run)[0] for run in its]
        say(at, COST, "hours", sum(each for each in hours if each is not None) if any(
            each is not None for each in hours) else None, HOURS)
        gpu_hours = [gpus_used(run) * each for run, each in zip(its, hours) if each is not None]
        say(at, COST, "GPU-hours", sum(gpu_hours) if gpu_hours else None, HOURS)
        finished = latest.finished or {}
        say(at, COST, "ended", finished.get("status") or latest.state)
    order = {group: place for place, group in enumerate((CODE, WHERE, ENVIRONMENT, DEVICES, COST))}
    facts = tuple(RecordFact(group, name, tuple(values), units.get((group, name)))
                  for (group, name), values in sorted(rows.items(), key=lambda item: order[item[0][0]]))
    return ExperimentRecords(experiments, facts, tuple(attempts), tuple(not_here), tuple(problems))


def _devices(ranks: list[dict]) -> str | None:
    """A run's devices in short, each kind counted: `2 x NVIDIA A100`, `cpu`."""
    names: dict[str, int] = {}
    for facts in ranks:
        name = facts.get("name") or facts.get("device")
        if name:
            names[str(name)] = names.get(str(name), 0) + 1
    return ", ".join(name if count == 1 else f"{count} x {name}" for name, count in names.items()) or None
