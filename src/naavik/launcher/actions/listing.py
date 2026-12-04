"""What missions there are and how each one stands."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from naavik.launcher.actions.hosts import (
    HostSelection,
    hosts_file_path,
    load_host,
    require_tools,
    target_ports,
)
from naavik.launcher.actions.receipts import load_launch, load_receipt, queued_states, receipt_host
from naavik.launcher.actions.reporting import Reporter
from naavik.launcher.errors import HpcError


@dataclass
class MissionStatus:
    receipt: dict
    host: Any
    #: One row per experiment attempt (`services.status.Row`); None when the
    #: mission's files could not be read (`problem` says why).
    rows: list | None
    problem: str | None = None
    #: How its launch stands when the receipt does not record its end
    #: (`services.mission_lock.LaunchState`); None otherwise.
    launch: str | None = None
    receipt_path: Path | None = None

    @property
    def mission(self):
        """The mission as a listing shows it (`services.batches.BatchView`)."""
        from naavik.launcher.services.batches import BatchView

        return BatchView(self.receipt, "local", rows=self.rows, launch=self.launch,
                         receipt_path=str(self.receipt_path) if self.receipt_path else None)

    @property
    def experiments(self) -> list:
        """Its experiments' rows (empty when its files could not be read)."""
        from naavik.launcher.services.status import is_task

        return [row for row in self.rows or [] if is_task(row, self.receipt)]

    @property
    def steps(self) -> list:
        """Its setup steps' rows (setup, prepare)."""
        from naavik.launcher.services.status import is_task

        return [row for row in self.rows or [] if not is_task(row, self.receipt)]


def mission_status(mission: str, *, receipts_dir: Path | None, selection: HostSelection,
                   report: Reporter) -> MissionStatus:
    """A launched mission's experiments, from its files and the queue."""
    from naavik.launcher.scheduler import get_scheduler
    from naavik.launcher.services.status import fetch_batches, missing_files, task_rows

    path, receipt, launch = load_launch(mission, receipts_dir)
    # The mission went where its receipt says.
    host, scheduler, _ = receipt_host(receipt, selection, report)
    require_tools(*host.tools(transfer=False))
    executor = target_ports(host, report).executor
    live = queued_states(get_scheduler(scheduler), executor, receipt)
    files = fetch_batches(executor, [receipt["batch_dir"]]).get(receipt["batch_dir"])
    if problem := missing_files(receipt, files):
        return MissionStatus(receipt, host, None, f"{problem} on {host}", launch, path)
    return MissionStatus(receipt, host, task_rows(receipt, files, live), launch=launch, receipt_path=path)


@dataclass
class MissionList:
    #: `services.batches.BatchView`s, newest first.
    views: list
    #: Hosts of the hosts file that could not be listed (`all_hosts`).
    unreachable_hosts: list = field(default_factory=list)
    receipts_dir: str = ""


def list_missions(*, receipts_dir: Path | None, selection: HostSelection, report: Reporter,
                  since: str | None = None, name: str | None = None, limit: int | None = None,
                  live: bool = False, active: bool = False, remote: bool = False,
                  all_hosts: bool = False, campaign: str | None = None) -> MissionList:
    """The missions launched from this machine (their receipts), and with
    `remote` those on the selected host, or with `all_hosts` on every host
    of the hosts file. `campaign`: only those launched from that campaign's
    files (`BatchView.campaign`). `live` adds each one's state from its host and queue;
    `active` keeps those with jobs still queued or running."""
    from naavik.launcher.ports.targets import target_of_profile
    from naavik.launcher.scheduler import get_scheduler
    from naavik.launcher.services import batches as listing
    from naavik.launcher.services.receipt import default_receipts_dir

    live = live or active
    age = None
    if since:
        try:
            age = listing.parse_age(since)
        except ValueError as error:
            raise HpcError(str(error)) from None
    # Receipts name their host, so the hosts file is read only when it is
    # needed: for `remote`, when a host is named, or (lazily) for a live
    # lookup of a receipt written before receipts recorded the host.
    if all_hosts and (selection.host or remote):
        raise HpcError("--all-hosts lists every host; drop --host and --remote")
    profile = (load_host(selection, report)
               if remote or (selection.explicit and not all_hosts) else None)
    receipts = str(receipts_dir or default_receipts_dir())
    views = listing.load_receipts(receipts)
    unreachable_hosts = []
    if all_hosts:
        unreachable_hosts = _add_every_host(selection, views, report)
        views = listing.sort_views(views)

    def connect(target, scheduler: str):
        require_tools(*target.tools(transfer=False))
        executor = target_ports(target, report).executor
        bundle = get_scheduler(scheduler)
        return executor, (lambda: bundle.user_job_states(executor)) if bundle.user_job_states else None

    if remote:
        if profile is None:
            raise HpcError("--remote needs a host (it lists the host's missions_directory)")
        known = {view.batch_id for view in views}
        require_tools(*target_of_profile(profile).tools(transfer=False))
        executor = target_ports(target_of_profile(profile), report).executor
        for receipt in listing.remote_receipts(executor, profile.roots["batches"]):
            if receipt["batch_id"] not in known:
                views.append(listing.BatchView(receipt, "cluster"))
        views = listing.sort_views(views)
    # Cheap filters first, so a live listing only reads the missions shown.
    views = listing.select(views, since=age, name=name, campaign=campaign, limit=None if active else limit)
    if live:
        def fallback():
            selected = profile or load_host(selection, report)
            return target_of_profile(selected), selected.scheduler

        listing.add_live_state(views, connect, fallback)
        if active:
            views = listing.select(views, active=True, limit=limit)
    if live and not views:
        # Nothing to look up, but a live listing should still say whether the
        # host can be reached (e.g. after a launch failed before its receipt).
        try:
            selected = profile or load_host(selection, report)
        except HpcError:
            selected = None
        if selected is not None:
            require_tools(*target_of_profile(selected).tools(transfer=False))
            target_ports(target_of_profile(selected), report).executor.run(["true"])  # raises TransportError
    return MissionList(views, unreachable_hosts, receipts)


def _add_every_host(selection: HostSelection, views: list, report: Reporter) -> list:
    """Add the missions found on every host of the hosts file to `views`
    (those without a receipt here); the hosts that could not be read."""
    from naavik.launcher.config.hosts_file import read_hosts_file
    from naavik.launcher.config.schema import parse_profiles, target_names
    from naavik.launcher.ports.targets import target_of_profile
    from naavik.launcher.services import batches as listing

    path = selection.hosts_file or hosts_file_path(report)
    if not path.exists():
        raise HpcError(f"no hosts file: {path} does not exist")
    raw = read_hosts_file(path.read_text(), str(path))
    names = target_names(raw)
    if not names:
        raise HpcError(f"{path} lists no hosts")
    known = {view.batch_id for view in views}
    missing = []
    for name in names:
        try:
            profile = parse_profiles(raw, name, str(path))
            target = target_of_profile(profile)
            require_tools(*target.tools(transfer=False))
            receipts = listing.remote_receipts(target_ports(target, report).executor,
                                               profile.roots["batches"])
        except HpcError as error:          # transport errors too: one row, the others go on
            missing.append(listing.UnreachableTarget(name, str(error).replace("\n", " ")))
            continue
        for receipt in receipts:
            if receipt["batch_id"] not in known:
                known.add(receipt["batch_id"])
                views.append(listing.BatchView(receipt, "cluster"))
    return missing


def mission_events(mission: str, *, receipts_dir: Path | None):
    """The mission's own events (launch, resume, cancel), kept beside its
    receipt here (`services.mission_lock.mission_event_store`); read them
    with `naavik.events.EventReader`. `NotFound` without a receipt."""
    from naavik.launcher.services.mission_lock import mission_event_store

    path, _ = load_receipt(mission, receipts_dir)
    return mission_event_store(path)
