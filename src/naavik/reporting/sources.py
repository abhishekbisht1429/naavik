"""Which sessions a report reads: the directories of recorded runs and of
missions, a mission read where it ran when that is this machine, else from
its fetched copy (never downloaded)."""

from __future__ import annotations

import os
from collections.abc import Sequence
from pathlib import Path

from naavik.reporting.sessions import ReportError


def session_roots(*, runs: Sequence[str] = (), missions: Sequence[str] = (),
                  fetched: str | os.PathLike | None = None) -> list[str]:
    """The directories to read for recorded runs `runs` (id prefixes) and
    missions `missions` (ids or receipt paths): each run's session
    directories, then each mission's directory when it ran here, else its
    copy in `fetched` (None: where `naavik fetch` run here puts it,
    `fetch_destination`). ReportError naming the run or mission otherwise."""
    if fetched is None:
        from naavik.launcher.actions.experiments import fetch_destination

        fetched = fetch_destination(Path("."))
    return _recorded_session_dirs(list(runs)) + _batch_roots(list(missions), str(fetched))


def _recorded_session_dirs(prefixes: list[str]) -> list[str]:
    """The session directories of recorded runs (`naavik runs`)."""
    if not prefixes:
        return []
    from naavik.runs.registry import find_run, registry_dir

    root = registry_dir()
    if root is None:
        raise ReportError("--runs needs the run registry, which is turned off")
    directories = []
    for prefix in prefixes:
        try:
            run = find_run(root, prefix)
        except LookupError as error:
            raise ReportError(str(error)) from None
        if not run.session_dirs:
            raise ReportError(f"run {run.run_id} has no session (it failed while building)")
        directories += run.session_dirs
    return directories


def _batch_roots(batches, fetched: str) -> list[str]:
    """The directory to read each batch from: its batch directory when it ran
    on this machine, else its fetched copy (`naavik fetch` puts it in
    `<fetched>/<batch-id>`); never downloaded."""
    if not batches:
        return []
    import json

    from naavik.launcher.errors import HpcError
    from naavik.launcher.ports.targets import target_of_receipt
    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.status import receipt_problem

    roots = []
    for batch in batches:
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
            target = target_of_receipt(receipt)
        except HpcError as error:
            raise ReportError(f"--mission {batch}: {error}") from None
        if target is not None and target.is_local:
            if not os.path.isdir(receipt["batch_dir"]):
                raise ReportError(f"--mission {batch_id} ran on this machine, but its mission "
                                  f"directory {receipt['batch_dir']} is gone")
            roots.append(receipt["batch_dir"])
            continue
        copy = os.path.join(fetched, batch_id)
        if not os.path.isdir(copy):
            raise ReportError(f"--mission {batch_id} ran on {target or 'another host'}; fetch "
                              f"it first (`naavik fetch {batch_id}`), or give --fetched DIR "
                              f"(looked at {copy})")
        roots.append(copy)
    return roots
