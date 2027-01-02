"""What missions there are and how each one stands."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

from naavik.launcher.actions.hosts import (
    HostSelection,
    hosts_file_path,
    load_host,
    require_tools,
    target_ports,
)
from naavik.launcher.actions.receipts import load_launch, load_receipt, queued_states, receipt_host
from naavik.launcher.actions.reporting import Reporter
from naavik.launcher.errors import HpcError, NotFound

if TYPE_CHECKING:
    from naavik.launcher.services.mission_file_versions import FileDifference, MissionFileContent
    from naavik.launcher.services.step_progress import StepRelease, StepStageProgress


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
    setup_stages: dict[str, list[StepStageProgress]] = field(default_factory=dict)
    #: What each step on the login node did with the jobs held for it, once it said.
    setup_releases: dict[str, StepRelease] = field(default_factory=dict)

    @property
    def mission(self):
        """The mission as a listing shows it (`services.batches.BatchView`)."""
        from naavik.launcher.services.batches import BatchView
        from naavik.launcher.services.launch_states import now_final

        return BatchView(self.receipt, "local", rows=self.rows, launch=self.launch,
                         receipt_path=str(self.receipt_path) if self.receipt_path else None,
                         state_is_final=now_final(self.receipt_path, self.receipt, self.rows))

    @property
    def kind(self) -> str | None:
        """What its experiments run: `analysis`, `training`, or `mixed`
        (`services.receipt.launch_kind`); None when that is not known."""
        from naavik.launcher.services.receipt import launch_kind

        return launch_kind(self.receipt)

    @property
    def analysed(self) -> dict[str, dict]:
        """What each of its analysis experiments analyses, by experiment
        name: `{mission, experiment, iteration}`
        (`services.receipt.analysed_checkpoints`); those not known left out."""
        from naavik.launcher.services.receipt import analysed_checkpoints

        return analysed_checkpoints(self.receipt)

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
                   report: Reporter, setup_stages: bool = False) -> MissionStatus:
    """A mission's experiments and steps, with recorded stage progress when asked."""
    from naavik.launcher.scheduler import get_scheduler
    from naavik.launcher.services.launch_states import keep_observation
    from naavik.launcher.services.status import fetch_batches, missing_files, task_rows

    path, receipt, launch = load_launch(mission, receipts_dir)
    # The mission went where its receipt says.
    host, scheduler, _ = receipt_host(receipt, selection, report)
    require_tools(*host.tools(transfer=False))
    ports = target_ports(host, report)
    executor = ports.executor
    live = queued_states(get_scheduler(scheduler), executor, receipt)
    files = fetch_batches(executor, [receipt["batch_dir"]]).get(receipt["batch_dir"])
    if problem := missing_files(receipt, files):
        keep_observation(path, receipt, rows=None, problem=f"{problem} on {host}")
        return MissionStatus(receipt, host, None, f"{problem} on {host}", launch, path)
    status = MissionStatus(receipt, host, task_rows(receipt, files, live), launch=launch, receipt_path=path)
    keep_observation(path, receipt, rows=status.rows)
    if setup_stages:
        from naavik.launcher.services.step_progress import read_step_progress, step_event_store, step_stages

        for step in status.steps:
            if not step_stages(step.name):
                continue
            try:
                store = step_event_store(ports.filesystem, receipt["batch_dir"], step.name) if receipt.get("staged") else None
                progress = read_step_progress(store, step, launch_interrupted=launch == "interrupted")
            except HpcError as error:
                report.warning(f"Could not read the stages of {step.name}: {error}")
                continue
            if progress.stages:
                status.setup_stages[step.name] = progress.stages
            if progress.release:
                status.setup_releases[step.name] = progress.release
    return status


@dataclass
class MissionList:
    #: `services.batches.BatchView`s, newest first.
    views: list
    #: Hosts of the hosts file that could not be listed (`all_hosts`).
    unreachable_hosts: list = field(default_factory=list)
    receipts_dir: str = ""


def differing_session_paths(*, receipts_dir: Path | None, campaign: str | None = None) -> list[str]:
    """The places of a session whose value differs between the experiments
    launched from here (`campaign`: from that campaign's files), as
    `list_missions(session_path=...)` takes them
    (`services.batches.differing_session_paths`)."""
    from naavik.launcher.services import batches as listing
    from naavik.launcher.services.receipt import default_receipts_dir

    views = listing.load_receipts(str(receipts_dir or default_receipts_dir()))
    return listing.differing_session_paths(listing.select(views, campaign=campaign))


def launched_files(*, receipts_dir: Path | None, repository: Path | None = None) -> list:
    """Every file the launches made from here were launched from, with how
    many and the newest (`services.batches.LaunchedFileSummary`), the one
    launched from last first; from the receipts here, nothing is asked of a
    host. `repository`: only the launches made from that repository (a
    file's path names another file in another repository)."""
    from naavik.launcher.services import batches as listing
    from naavik.launcher.services.receipt import default_receipts_dir

    views = listing.load_receipts(str(receipts_dir or default_receipts_dir()))
    return listing.launched_files(listing.select(views, repository=repository) if repository is not None else views)


def list_missions(*, receipts_dir: Path | None, selection: HostSelection, report: Reporter,
                  since: str | None = None, name: str | None = None, limit: int | None = None,
                  live: bool = False, observed: bool = False, active: bool = False, remote: bool = False,
                  all_hosts: bool = False, campaign: str | None = None,
                  analysing: str | None = None, session_path: str | None = None,
                  launched_file: str | None = None, repository: Path | None = None,
                  trained_from: str | None = None) -> MissionList:
    """The missions launched from this machine (their receipts), and with
    `remote` those on the selected host, or with `all_hosts` on every host
    of the hosts file. `campaign`: only those launched from that campaign's
    files (`BatchView.campaign`). `analysing`: only those whose experiments
    analyse that mission's checkpoints (`BatchView.source_missions`); `trained_from`: only those
    whose training experiments start from that mission's checkpoints (`BatchView.trained_from`).
    `launched_file`: only those launched from that file (a path from the
    repository's root; `BatchView.launched_file`); `repository`: only those
    launched from that repository (give it with `launched_file`). `live` adds each one's state from its host and queue
    (a final one's from its last observation, `services.launch_states`); `observed`, without `live`,
    each one's state as last observed, asking no host (`BatchView.observed_at` says when);
    `active` keeps those with jobs still queued or running. `session_path`:
    each one's different values at that place of its experiments' sessions
    (`BatchView.session_values`; a path as `overrides` writes one)."""
    from naavik.launcher.ports.targets import target_of_profile
    from naavik.launcher.services import batches as listing
    from naavik.launcher.services.receipt import default_receipts_dir

    live = live or active
    address = None
    if session_path is not None:
        from naavik.config_files.address import parse_address

        address, problems = parse_address({"path": session_path}, "session_path")
        if address is None:
            raise HpcError("; ".join(problems))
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

    connect = _host_connection(report)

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
    views = listing.select(views, since=age, name=name, campaign=campaign, analysing=analysing,
                           launched_file=launched_file, repository=repository, trained_from=trained_from,
                           limit=None if active else limit)
    if address is not None:
        for view in views:
            view.session_values = listing.session_values(view, address)
    if live:
        def fallback():
            selected = profile or load_host(selection, report)
            return target_of_profile(selected), selected.scheduler

        listing.add_live_state(views, connect, fallback)
        if active:
            views = listing.select(views, active=True, limit=limit)
    elif observed:
        listing.fill_last_observations(views)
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


def _host_connection(report: Reporter):
    """`connect(target, scheduler)` for `batches.add_live_state`: the
    target's executor (its connections shared, `ports.ssh`) and a function
    returning all of the user's job states there (None when its scheduler
    has none)."""
    from naavik.launcher.scheduler import get_scheduler

    def connect(target, scheduler: str):
        require_tools(*target.tools(transfer=False))
        executor = target_ports(target, report).executor
        bundle = get_scheduler(scheduler)
        return executor, (lambda: bundle.user_job_states(executor)) if bundle.user_job_states else None

    return connect


def launch_state_observer(*, receipts_dir: Path | None, selection: HostSelection, report: Reporter):
    """A `services.launch_state_observer.LaunchStateObserver` of the
    launches made from here (their receipts), asking their hosts as a live
    listing does (a receipt that does not record its host: the selected one)."""
    from naavik.launcher.ports.targets import target_of_profile
    from naavik.launcher.services import batches
    from naavik.launcher.services.launch_state_observer import LaunchStateObserver
    from naavik.launcher.services.receipt import default_receipts_dir

    def fallback():
        selected = load_host(selection, report)
        return target_of_profile(selected), selected.scheduler

    return LaunchStateObserver(lambda: batches.load_receipts(str(receipts_dir or default_receipts_dir())),
                               _host_connection(report), fallback)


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


def file_in_repository(path: str | Path) -> tuple[Path, str]:
    """(its repository's root, `path` from that root) for `path` (as given:
    from the working directory, or absolute), as a launch's receipt records
    the repository and the file it was launched from. The file need not
    exist any more (its launches are still listed): the repository is the
    one holding its nearest folder."""
    from naavik.launcher.ports.repository import GitRepository

    resolved = Path(path).resolve()
    folder = next((parent for parent in resolved.parents if parent.is_dir()), None)
    if folder is None:
        raise HpcError(f"{path}: no folder of it exists")
    root = GitRepository(folder).root.resolve()
    try:
        return root, resolved.relative_to(root).as_posix()
    except ValueError:
        raise HpcError(f"{path} is not inside the repository {root}") from None


def repository_path(path: str | Path) -> str:
    """`path` from its repository's root (`file_in_repository`)."""
    return file_in_repository(path)[1]


def launched_mission_file(mission: str, *, receipts_dir: Path | None) -> MissionFileContent:
    """The file `mission` was launched from, its version and its text as
    launched (`services.mission_file_versions`)."""
    from naavik.launcher.services import mission_file_versions

    _, receipt = load_receipt(mission, receipts_dir)
    return mission_file_versions.launched_file(receipt)


def mission_file_difference(mission: str, *, compared_with: str | None,
                            receipts_dir: Path | None) -> FileDifference:
    """How the file `compared_with` (another launch) was launched, or (None)
    the file as it is now in the repository, differs from the file `mission`
    was launched from."""
    from naavik.launcher.services import mission_file_versions

    _, receipt = load_receipt(mission, receipts_dir)
    left = mission_file_versions.launched_file(receipt)
    if compared_with is not None:
        return mission_file_versions.difference(
            left, launched_mission_file(compared_with, receipts_dir=receipts_dir))
    if left.path is None:
        raise HpcError(f"{mission}: {left.problem}; it cannot be compared with the file as it is now")
    return mission_file_versions.difference(left, mission_file_versions.current_file_of(receipt))


def mission_events(mission: str, *, receipts_dir: Path | None):
    """The mission's own events (launch, resume, cancel), kept beside its
    receipt here (`services.mission_lock.mission_event_store`); read them
    with `naavik.events.EventReader`. `NotFound` without a receipt."""
    from naavik.launcher.services.mission_lock import mission_event_store

    path, _ = load_receipt(mission, receipts_dir)
    return mission_event_store(path)


def setup_step_events(mission: str, step: str, *, receipts_dir: Path | None, selection: HostSelection,
                      report: Reporter):
    """A setup or preparation node's own structured events, read on its host."""
    from naavik.launcher.services.step_progress import step_event_store, step_stages

    _, receipt = load_receipt(mission, receipts_dir)
    if step not in receipt["nodes"] or not step_stages(step):
        raise NotFound(f"{step!r} is not a setup step of {receipt['batch_id']}")
    host, _, _ = receipt_host(receipt, selection, report)
    require_tools(*host.tools(transfer=False))
    return step_event_store(target_ports(host, report).filesystem, receipt["batch_dir"], step)
