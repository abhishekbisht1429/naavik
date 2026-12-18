"""A launched mission's receipt, and the host its receipt says it went to."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from naavik.launcher.actions.hosts import HostSelection, load_host, require_tools, target_ports
from naavik.launcher.actions.reporting import Reporter
from naavik.launcher.errors import HpcError, NotFound

if TYPE_CHECKING:
    from naavik.launcher.services.mission_lock import LaunchState


def load_receipt(mission: str, receipts_dir: Path | None = None) -> tuple[Path, dict]:
    """The receipt of `mission`: a receipt file's path, or a mission id
    looked up in `receipts_dir` (None: the default one)."""
    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.status import receipt_problem

    path = Path(mission)
    if not path.is_file():
        path = Path(receipts_dir or default_receipts_dir()) / f"{mission}.json"
    if not path.is_file():
        raise NotFound(f"no receipt for {mission} (looked at {path})")
    try:
        receipt = json.loads(path.read_text())
    except ValueError as error:
        raise HpcError(f"{path} is not valid JSON: {error}") from None
    if problem := receipt_problem(receipt):
        raise HpcError(f"{path} is not a valid receipt ({problem})")
    return path, receipt


def load_launch(mission: str, receipts_dir: Path | None = None) -> tuple[Path, dict, LaunchState | None]:
    """`load_receipt`, with how its launch stands when the receipt does not
    record its end (else None): the receipt is read after that was asked, so
    a launch that ended meanwhile is seen ended."""
    from naavik.launcher.services.mission_lock import launch_state
    from naavik.launcher.services.receipt import SUBMITTING

    path, receipt = load_receipt(mission, receipts_dir)
    launch = None
    if receipt["status"] == SUBMITTING:
        launch = launch_state(path)
        _, receipt = load_receipt(str(path))
    return path, receipt, launch if receipt["status"] == SUBMITTING else None


def receipt_host(receipt: dict, selection: HostSelection, report: Reporter):
    """(target, scheduler, profile or None) for a receipt: where its mission
    went. A host is read only for older receipts that do not record it, or
    when one is named; a named host must be the one the mission is on
    (`launch_place`). HpcError when its folder here holds another mission."""
    from naavik.launcher.ports.targets import target_of_profile, target_of_receipt
    from naavik.launcher.scheduler import LEGACY_SCHEDULER
    from naavik.launcher.services.launch_place import launch_place

    target, scheduler = target_of_receipt(receipt), receipt.get("scheduler") or LEGACY_SCHEDULER
    place = launch_place(receipt)
    if place.another:
        raise HpcError(f"{receipt['batch_id']} {place.refusal}")
    profile = None
    if target is None or selection.explicit:
        profile = load_host(selection, report)
        named = target_of_profile(profile)
        if target is None:
            target, scheduler = named, profile.scheduler
        elif (named, profile.scheduler) != (place.target, scheduler):
            raise HpcError(
                f"{receipt['batch_id']} was launched on {target} ({scheduler}), but host "
                f"'{profile.name}' is {named} ({profile.scheduler}); drop --host "
                "to use the receipt's cluster")
    return target, scheduler, profile


@dataclass
class MissionOnHost:
    """A staged mission as its host has it: where, how to reach it, and the
    files it wrote there."""

    target: Any
    scheduler: Any          # the scheduler bundle
    ports: Any
    files: Any


def mission_on_host(receipt: dict, selection: HostSelection, report: Reporter) -> MissionOnHost:
    """Read a staged mission's files on the host its receipt names."""
    from naavik.launcher.scheduler import get_scheduler
    from naavik.launcher.services.status import fetch_batches, missing_files

    if not receipt.get("staged"):
        raise HpcError(f"{receipt['batch_id']} never reached its host ({receipt.get('status')})")
    host, scheduler, _ = receipt_host(receipt, selection, report)
    require_tools(*host.tools(transfer=False))
    ports = target_ports(host, report)
    files = fetch_batches(ports.executor, [receipt["batch_dir"]]).get(receipt["batch_dir"])
    if problem := missing_files(receipt, files):
        raise HpcError(f"{problem} on {host}")
    return MissionOnHost(host, get_scheduler(scheduler), ports, files)


def job_refs(receipt: dict) -> list[str]:
    """The scheduler's references of the receipt's submitted jobs (not the
    steps started on the login node, which the scheduler does not know)."""
    from naavik.launcher.services.login_step import is_login_ref

    return [node["job_ref"] for node in receipt["nodes"].values()
            if node.get("job_ref") and not is_login_ref(node["job_ref"])]


def queued_states(scheduler, executor, receipt: dict) -> dict:
    """The receipt's jobs still known to the scheduler, by reference."""
    refs = job_refs(receipt)
    return scheduler.job_states(executor)(refs) if scheduler.job_states and refs else {}
