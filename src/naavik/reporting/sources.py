"""Which sessions a report reads: the directories of recorded runs and of
missions, a mission read where it ran when that is this machine, else from
its fetched copy (never downloaded)."""

from __future__ import annotations

import os
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

from naavik.reporting.sessions import ReportError


@dataclass(frozen=True)
class MissionSource:
    """Where a mission's sessions are read: its own directory when it ran on
    this machine (`fetched` False), else the copy fetched from `host` (None:
    a receipt that does not say), last fetched at `fetched_at` (ISO 8601;
    None: a copy without a fetch index, made by hand)."""

    mission: str
    path: str
    fetched: bool
    host: str | None
    fetched_at: str | None
    #: Its receipt's file (None: not known).
    receipt: str | None = None


@dataclass(frozen=True)
class MissingCopy:
    """A mission that ran elsewhere with no fetched copy here: the `index`-th
    of the missions asked for, which ran on `host`, looked for at `looked_at`."""

    index: int
    mission: str
    host: str | None
    looked_at: str

    @property
    def message(self) -> str:
        return (f"--mission {self.mission} ran on {self.host or 'another host'}; fetch it first "
                f"(`naavik fetch {self.mission}`), or give --fetched DIR (looked at {self.looked_at})")


class NotFetched(ReportError):
    """Missions that ran elsewhere have no fetched copy here (`missing`, each
    a `MissingCopy`); fetching them is what is left to do."""

    def __init__(self, missing: Sequence[MissingCopy]):
        self.missing = tuple(missing)
        super().__init__("\n".join(copy.message for copy in self.missing))


def session_roots(*, runs: Sequence[str] = (), missions: Sequence[str] = (),
                  fetched: str | os.PathLike | None = None) -> list[str]:
    """The directories to read for recorded runs `runs` (id prefixes) and
    missions `missions` (ids or receipt paths): each run's session
    directories, then each mission's directory when it ran here, else its
    copy in `fetched` (None: where `naavik fetch` run here puts it,
    `fetch_destination`). ReportError naming the run or mission otherwise;
    NotFetched when missions that ran elsewhere have no copy."""
    return _recorded_session_dirs(list(runs)) + [source.path for source in
                                                  mission_sources(missions, fetched=fetched)]


def tensorboard_command(sessions: Mapping[str, str]) -> str | None:
    """The command that shows `sessions` (each session's name, such as its
    session id, to its directory: the sessions a report read) in
    TensorBoard, run by whoever wants it (nothing is served): one session
    as `--logdir`, more each under its name (`--logdir_spec name:dir,...`;
    a `,` or `:` in a name is written `_`, a leading `/` dropped, and a
    name made unique). A directory whose path has a `,` cannot be named to
    TensorBoard (it splits the spec there); then the sessions' common
    parent is shown whole. None for no session."""
    import shlex

    roots: dict[str, str] = {}
    for name, directory in sessions.items():
        roots.setdefault(str(Path(directory)), str(name))
    if not roots:
        return None
    if len(roots) == 1:
        return f"tensorboard --logdir {shlex.quote(next(iter(roots)))}"
    if any("," in root for root in roots):
        return f"tensorboard --logdir {shlex.quote(os.path.commonpath(list(roots)))}"
    names: list[str] = []
    for name in roots.values():
        name = re.sub(r"[,:]", "_", name).lstrip("/") or "session"
        unique, number = name, 2
        while unique in names:
            unique, number = f"{name}-{number}", number + 1
        names.append(unique)
    spec = ",".join(f"{name}:{root}" for name, root in zip(names, roots))
    return f"tensorboard --logdir_spec {shlex.quote(spec)}"


def mission_sources(missions: Sequence[str], *,
                    fetched: str | os.PathLike | None = None) -> list[MissionSource]:
    """Where each of `missions` (ids or receipt paths) is read, in order (see
    `session_roots`). NotFetched names every one that ran elsewhere and has
    no copy in `fetched`; ReportError for a mission that cannot be read."""
    if fetched is None:
        from naavik.launcher.actions.experiments import fetch_destination

        fetched = fetch_destination(Path("."))
    return _batch_sources(list(missions), str(fetched))


def _recorded_session_dirs(prefixes: list[str]) -> list[str]:
    """The session directories of recorded runs (`naavik runs`)."""
    if not prefixes:
        return []
    from naavik.launcher.actions.mission_runs import local_registries
    from naavik.runs.registry import find_run_in

    roots = local_registries()
    if not roots:
        raise ReportError("--runs needs the run registry, which is turned off")
    directories = []
    for prefix in prefixes:
        try:
            run = find_run_in(roots, prefix)
        except LookupError as error:
            raise ReportError(str(error)) from None
        if not run.session_dirs:
            raise ReportError(f"run {run.run_id} has no session (it failed while building)")
        directories += run.session_dirs
    return directories


def _batch_sources(batches, fetched: str) -> list[MissionSource]:
    """Where to read each batch: its batch directory when it ran on this
    machine (`launch_place`: its folder here, under whatever hostname it was
    launched), else its fetched copy (`naavik fetch` puts it in
    `<fetched>/<batch-id>`); never downloaded."""
    if not batches:
        return []
    import json

    from naavik.launcher.errors import HpcError
    from naavik.launcher.services.fetch import last_fetch
    from naavik.launcher.services.launch_place import launch_place
    from naavik.launcher.ports.targets import target_of_receipt
    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.status import receipt_problem

    sources, missing = [], []
    for index, batch in enumerate(batches):
        path = batch if os.path.isfile(batch) else os.path.join(default_receipts_dir(), f"{batch}.json")
        if not os.path.isfile(path):
            raise ReportError(f"--mission {batch}: no receipt for it on this machine "
                              f"(looked at {path})")
        try:
            receipt = json.loads(open(path, encoding="utf-8").read())
        except (OSError, ValueError) as error:
            raise ReportError(f"--mission {batch}: its receipt {path} cannot be read ({error})") from None
        if problem := receipt_problem(receipt):
            raise ReportError(f"--mission {batch}: its receipt {path} is {problem}")
        batch_id = receipt["batch_id"]
        try:
            target, place = target_of_receipt(receipt), launch_place(receipt)
        except HpcError as error:
            raise ReportError(f"--mission {batch}: {error}") from None
        if place.target is not None and place.target.is_local:
            if not os.path.isdir(receipt["batch_dir"]):
                raise ReportError(f"--mission {batch_id} ran on this machine, but its mission "
                                  f"directory {receipt['batch_dir']} is gone")
            sources.append(MissionSource(batch_id, receipt["batch_dir"], False, None, None, receipt=path))
            continue
        host = None if target is None else str(target)
        copy = os.path.join(fetched, batch_id)
        if not os.path.isdir(copy):
            if place.problem:          # `naavik fetch` cannot bring it here either
                raise ReportError(f"--mission {batch_id} {place.refusal}, and it has no fetched copy here "
                                  f"(looked at {copy})")
            missing.append(MissingCopy(index, batch_id, host, copy))
            continue
        sources.append(MissionSource(batch_id, copy, True, host, last_fetch(copy), receipt=path))
    if missing:
        raise NotFetched(missing)
    return sources
