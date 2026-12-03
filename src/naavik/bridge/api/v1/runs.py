"""The run registry, read-only (`naavik runs list|show|diff`):
`naavik.runs.registry` and `naavik.runs.compare`."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, Query

from naavik.bridge.api.paging import page
from naavik.bridge.api.v1.routing import FromDomain, Page, Reading, Reported, domain_route, run_registry

router = APIRouter(tags=["runs"])


class RunSummary(FromDomain):
    """A recorded run (`naavik.runs.registry.Run`)."""

    run_id: str
    started: datetime
    host: str | None
    #: "running", "done", "failed", "interrupted", "ended without a record", "unknown".
    state: str
    #: The code it ran: sha, dirty, snapshot, ...
    code: dict[str, Any] | None
    #: How it was launched: operation, command, mission and experiment, checkpoint, note.
    launch: dict[str, Any]


class RunList(Page[RunSummary]):
    registry: str
    #: Runs of the registry that could not be read.
    problems: list[str]


class RunCheckpoint(FromDomain):
    """A complete checkpoint of a run (`registry.RunCheckpoint`)."""

    path: str
    iteration: int | None


class RunDetail(FromDomain):
    summary: RunSummary
    record: dict[str, Any]
    events: list[dict[str, Any]]
    #: The facts of each rank (device, backend, world size, ...).
    ranks: dict[int, dict[str, Any]]
    #: Its first session's config, from the registry; None when not stored.
    config: dict[str, Any] | None
    checkpoints: list[RunCheckpoint]
    #: What of it could not be read.
    problems: list[str]


class Change(FromDomain):
    """A key that differs between two runs (`compare.Change`)."""

    key: str
    left: Any
    right: Any
    #: Whether each run has the key at all.
    in_left: bool
    in_right: bool


class MissionRunList(Reported):
    """A mission's runs (`actions.mission_runs.MissionRuns`)."""

    items: list[RunSummary]
    #: Where they were read: the mission's records on its host, else this
    #: machine's registry.
    where: str
    #: What could not be read.
    problems: list[str]


class RunDifferences(FromDomain):
    """What differs between two runs (`compare.Differences`)."""

    left: str
    right: str
    #: Each run's code, when their commits differ.
    code: tuple[dict[str, Any], dict[str, Any]] | None
    config: list[Change]
    environment: list[Change]
    #: The device of each rank, keyed by the rank.
    ranks: list[Change]
    #: Config keys that differ but were left out (`all_keys` compares them).
    not_compared: list[str]


@domain_route(router, "/runs", RunList)
def list_runs(cursor: str | None = None, limit: int = Query(50), state: str | None = None,
              registry=Depends(run_registry)):
    """Every recorded run, newest first (`state`: only those in it, such as
    `running`)."""
    from naavik.runs.registry import list_runs as listed

    runs, problems = listed(registry, state=state)
    items, next_cursor = page(runs, lambda run: run.run_id, cursor=cursor, limit=limit)
    return {"items": items, "next_cursor": next_cursor, "registry": str(registry),
            "problems": problems}


def _detail(registry, run: str) -> dict:
    from naavik.runs.registry import find_run

    found = find_run(registry, run)
    return {"summary": found, "record": found.record, "events": found.events, "ranks": found.ranks,
            "config": found.config(registry), "checkpoints": found.checkpoints(),
            "problems": found.problems}


@domain_route(router, "/runs/{run}", RunDetail)
def show_run(run: str, registry=Depends(run_registry)):
    """One run, by its id or the start of it."""
    return _detail(registry, run)


@domain_route(router, "/missions/{mission}/runs", MissionRunList)
def list_mission_runs(mission: str, reading: Reading = Depends()):
    """The mission's runs (every attempt of its experiments), newest first,
    as `naavik runs list --mission` reads them on its host."""
    with _mission_runs(mission, reading) as found:
        return {"items": found.runs, "where": found.where, "problems": found.problems}


@domain_route(router, "/missions/{mission}/runs/{run}", RunDetail)
def show_mission_run(mission: str, run: str, reading: Reading = Depends()):
    """One run of the mission, by its id or the start of it."""
    with _mission_runs(mission, reading) as found:
        detail = _detail(found.root, run)
        return {**detail, "problems": [*detail["problems"], *found.problems]}


@domain_route(router, "/missions/{mission}/runs/{left}/diff/{right}", RunDifferences)
def diff_mission_runs(mission: str, left: str, right: str, all_keys: bool = False, reading: Reading = Depends()):
    """What differs between two runs of the mission (`/runs/.../diff/...`)."""
    with _mission_runs(mission, reading) as found:
        return _differences(found.root, left, right, all_keys)


@domain_route(router, "/runs/{left}/diff/{right}", RunDifferences)
def diff_runs(left: str, right: str, all_keys: bool = False, registry=Depends(run_registry)):
    """What differs between two runs: code, config, environment, devices.
    Keys that differ between runs by construction are left out unless
    `all_keys`."""
    return _differences(registry, left, right, all_keys)


def _mission_runs(mission: str, reading: Reading):
    from naavik.launcher.actions.mission_runs import mission_runs

    return mission_runs(mission, **reading.arguments)


def _differences(registry, left: str, right: str, all_keys: bool):
    from naavik.reporting.summary import DEFAULT_IGNORED_KEYS
    from naavik.runs.compare import run_differences
    from naavik.runs.registry import find_run

    return run_differences(find_run(registry, left), find_run(registry, right), registry,
                           () if all_keys else DEFAULT_IGNORED_KEYS)
