"""Which host a command uses, and how it is reached."""

from __future__ import annotations

import shutil
from dataclasses import dataclass, replace
from pathlib import Path

from naavik.launcher.actions.reporting import Reporter
from naavik.launcher.config.hosts_file import read_hosts_file
from naavik.launcher.config.schema import CODE_FROM, Profile, parse_profiles
from naavik.launcher.errors import HpcError

HOSTS_FILE = "hosts.yaml"
#: The hosts file's earlier names, newest first; still read when
#: `hosts.yaml` is absent.
EARLIER_HOSTS_FILES = ("targets.yaml", "hpc.yaml")


@dataclass(frozen=True)
class HostSelection:
    """The hosts file (None: the default one) and the host in it (None: its
    `default_host`), as `--hosts-file` and `--host` give them."""

    hosts_file: Path | None = None
    host: str | None = None
    #: How this command takes the code, over the declared `code_to_run`
    #: (`--code-from`): `commit` or `working_tree`; None: as the host says.
    code_from: str | None = None

    @property
    def explicit(self) -> bool:
        """Whether either was given (not left to the defaults)."""
        return self.hosts_file is not None or self.host is not None


def _config_dir() -> Path:
    from naavik.paths import app_dir

    return app_dir("config")


def hosts_file_path(report: Reporter) -> Path:
    """The hosts file: `hosts.yaml`, else an earlier name (`targets.yaml`,
    then `hpc.yaml`) if only that exists (with a note), else `hosts.yaml`
    (to create)."""
    directory = _config_dir()
    current = directory / HOSTS_FILE
    earlier = [directory / name for name in EARLIER_HOSTS_FILES if (directory / name).exists()]
    if current.exists():
        for path in earlier:
            report.note(f"{path} is ignored; hosts are read from {current}", diagnostic=True)
        return current
    if earlier:
        report.note(f"reading hosts from {earlier[0]}; rename it to {current} "
                    f"({earlier[0].name} is an earlier name)", diagnostic=True)
        for path in earlier[1:]:
            report.note(f"{path} is ignored; hosts are read from {earlier[0]}", diagnostic=True)
        return earlier[0]
    return current


def load_host(selection: HostSelection, report: Reporter) -> Profile:
    """The selected host of the hosts file; the selection's `code_from`, if
    any, decides how the code is taken (`schema.code_source`)."""
    path = selection.hosts_file or hosts_file_path(report)
    if not path.exists():
        if selection.hosts_file is None:
            raise HpcError(f"no hosts file: {path} does not exist (nor do its earlier names "
                           f"{', '.join(EARLIER_HOSTS_FILES)})")
        raise HpcError(f"hosts file {path} does not exist")
    profile = parse_profiles(read_hosts_file(path.read_text(), str(path)), selection.host, str(path))
    if selection.code_from is not None:
        if selection.code_from not in CODE_FROM:
            raise HpcError(f"--code-from must be one of {', '.join(CODE_FROM)}, not '{selection.code_from}'")
        profile = replace(profile, worktree=CODE_FROM[selection.code_from], code_from_command=True)
    if profile.renamed:
        report.warning(f"{path} uses earlier names ({'; '.join(profile.renamed)}); "
                       "change them with `naavik migrate-settings`, or by hand (old -> new)")
    return profile


def require_tools(*names: str) -> None:
    """Fail before any slow work (hashing, staging) when a tool is missing,
    or is one too old for what naavik asks of it (rsync's options)."""
    missing = [name for name in names if shutil.which(name) is None]
    if missing:
        raise HpcError(
            f"{' and '.join(missing)} not found on this machine's PATH; submit uses "
            "ssh to reach the cluster and rsync to copy the source and data "
            "(install them, e.g. `apt install openssh-client rsync` or "
            "`conda install -c conda-forge rsync`)"
        )
    from naavik.launcher.ports.ssh import rsync_refuses

    if "rsync" in names and (option := rsync_refuses()) is not None:
        raise HpcError(
            f"the rsync on this machine's PATH ({shutil.which('rsync')}) does not take {option}, "
            "which submit's copies use; rsync 3.1 or newer does (macOS's own rsync is older: "
            "install one, e.g. `brew install rsync` or `conda install -c conda-forge rsync`)"
        )


def target_ports(target, report: Reporter, *, upload_streams: int = 1, cancellation=None):
    """The executor, filesystem and transfer reaching `target`, reporting a
    transfer's progress to `report` (lines, and how far each upload is);
    a directory is uploaded in up to `upload_streams` rsyncs at once, and a
    transfer stops as soon as `cancellation` is asked for."""
    from naavik.launcher.actions.cancellation import check
    from naavik.launcher.actions.reporting import upload_amounts
    from naavik.launcher.ports.targets import ports_for

    stop = None if cancellation is None else (lambda: check(cancellation, "the transfer ended"))
    return ports_for(target, progress=report.progress, amounts=upload_amounts(report),
                     live_terminal=report.live_terminal, upload_streams=upload_streams,
                     raise_if_cancelled=stop)


def host_ports(profile: Profile, report: Reporter, cancellation=None) -> dict:
    """What a launch uses on the host: executor, filesystem, transfer (which
    stops when `cancellation` is asked for), the scheduler's submitter, and
    the probe of who holds the host's resources."""
    from naavik.launcher.ports.local import LocalProcessProbe
    from naavik.launcher.ports.targets import target_of_profile
    from naavik.launcher.scheduler import get_scheduler
    from naavik.launcher.services.artifacts import WorkstationProbe

    ports = target_ports(target_of_profile(profile), report, upload_streams=profile.upload_streams,
                         cancellation=cancellation)
    executor = ports.executor
    scheduler = get_scheduler(profile.scheduler)
    return {
        "executor": executor,
        "filesystem": ports.filesystem,
        "transfer": ports.transfer,
        "submitter": scheduler.submitter(executor),
        "probe": WorkstationProbe(scheduler.owner_probe(executor), LocalProcessProbe()),
    }


# What a host is doing --------------------------------------------------------------


@dataclass(frozen=True)
class HostEntry:
    """A host of the hosts file: its name, how it is reached and its
    scheduler; `problem` when its entry cannot be read."""

    name: str
    transport: str | None
    scheduler: str | None
    problem: str | None = None


def list_hosts(selection: HostSelection, report: Reporter) -> list[HostEntry]:
    """Every host of the hosts file, in its order."""
    from naavik.launcher.config.schema import target_names
    from naavik.launcher.ports.targets import target_of_profile

    path = selection.hosts_file or hosts_file_path(report)
    if not path.exists():
        raise HpcError(f"no hosts file: {path} does not exist")
    raw = read_hosts_file(path.read_text(), str(path))
    entries = []
    for name in target_names(raw):
        try:
            profile = parse_profiles(raw, name, str(path))
            entries.append(HostEntry(name, target_of_profile(profile).transport, profile.scheduler))
        except HpcError as error:
            entries.append(HostEntry(name, None, None, str(error).replace("\n", " ")))
    return entries


@dataclass(frozen=True)
class JobUsage:
    """One of this user's jobs (or job elements) queued or running on the
    host, and what it is, when a receipt here says: the mission, its job
    node, and the experiment it runs."""

    job: str
    name: str | None
    state: str
    waiting: str | None
    gpus: int | None
    mission: str | None
    node: str | None
    experiment: str | None


@dataclass(frozen=True)
class GpuUsage:
    """One GPU of the host: memory, whether experiments may use it, and who
    holds it (`held_by`, one of `HostUsage.jobs`' `job`, or its job alone
    when the lease predates recording the element), or `busy_outside`:
    in use by something naavik's runners did not start."""

    index: int
    uuid: str
    memory_used_mib: int | None
    memory_total_mib: int | None
    in_pool: bool
    held_by: str | None
    mission: str | None
    experiment: str | None
    busy_outside: bool


@dataclass(frozen=True)
class HostUsage:
    """What a host is doing now, for this user: its GPUs (None: its
    scheduler does not list them; `gpu_problem` when they could not be
    read), the pool and limit of the hosts file, and this user's jobs."""

    host: str
    scheduler: str
    gpus: list[GpuUsage] | None
    gpu_problem: str | None
    gpu_pool: tuple[int, ...] | None
    gpu_limit: int | None
    jobs: list[JobUsage]


def host_usage(selection: HostSelection, report: Reporter, *,
               receipts_dir: Path | None = None) -> HostUsage:
    """The selected host's GPUs and this user's jobs there, each job named
    by the mission, node and experiment its receipt here records (one read
    of the host for the usage, one for the missions' experiment tables)."""
    from naavik.launcher.ports.targets import target_of_profile
    from naavik.launcher.scheduler import get_scheduler

    profile = load_host(selection, report)
    target = target_of_profile(profile)
    bundle = get_scheduler(profile.scheduler)
    if bundle.usage is None:
        raise HpcError(f"the {profile.scheduler} scheduler cannot say what {profile.name} is doing")
    require_tools(*target.tools(transfer=False))
    executor = target_ports(target, report).executor
    try:
        usage = bundle.usage(executor, profile.scheduler_settings)
    except RuntimeError as error:
        raise HpcError(f"{profile.name}: {error}") from None
    held = [gpu.held_by for gpu in usage.gpus or () if gpu.held_by]
    named = _jobs_by_ref(target, [*(job.job for job in usage.jobs), *held], receipts_dir)
    tables = _experiment_tables(executor, named, [job.job for job in usage.jobs])
    jobs = [JobUsage(job.job, job.name, job.state, job.waiting, job.gpus,
                     *_what_runs(job.job, named, tables)) for job in usage.jobs]
    gpus = None
    if usage.gpus is not None:
        gpus = []
        for gpu in usage.gpus:
            mission, _, experiment = (_what_runs(gpu.held_by, named, tables) if gpu.held_by
                                      else (None, None, None))
            gpus.append(GpuUsage(gpu.index, gpu.uuid, gpu.memory_used_mib, gpu.memory_total_mib,
                                 gpu.in_pool, gpu.held_by, mission, experiment,
                                 gpu.busy and gpu.held_by is None))
    return HostUsage(profile.name, profile.scheduler, gpus, usage.gpu_problem, usage.gpu_pool,
                     usage.gpu_limit, jobs)


def _jobs_by_ref(target, jobs: list[str], receipts_dir: Path | None) -> dict[str, tuple[dict, str, dict]]:
    """Job reference -> (receipt, node id, node) of those of `jobs` (jobs and
    their elements) that missions launched from here on `target` submitted."""
    from naavik.launcher.services.batches import load_receipts
    from naavik.launcher.services.launch_place import launch_place
    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.status import receipt_problem

    asked = {*jobs, *(job.rpartition("_")[0] for job in jobs)}
    found = {}
    for view in load_receipts(str(receipts_dir or default_receipts_dir())):
        receipt = view.receipt
        if receipt_problem(receipt):
            continue
        submitted = {str(node["job_ref"]): (receipt, node_id, node) for node_id, node in receipt["nodes"].items()
                     if node.get("job_ref") and str(node["job_ref"]) in asked}
        if submitted and launch_place(receipt).target == target:
            found.update(submitted)
    return found


def _node_of(job: str, named: dict) -> tuple[tuple[dict, str, dict] | None, int | None]:
    """The receipt node of a job or job element id, and the element's index."""
    if job in named:
        return named[job], None
    ref, _, index = job.rpartition("_")
    if ref in named and index.isdigit():
        return named[ref], int(index)
    return None, None


def _group_of(node_id: str, node: dict) -> str | None:
    if node.get("group"):
        return node["group"]
    return node_id[len("group-"):] if node_id.startswith("group-") else None


def _experiment_tables(executor, named: dict, jobs: list[str]) -> dict[str, dict]:
    """Mission id -> {(group, index): experiment} of the missions `jobs`
    belong to, read from their experiment tables in one call."""
    from naavik.launcher.services.resume import task_index
    from naavik.launcher.services.status import fetch_batches

    receipts = {}
    for job in jobs:
        node, _ = _node_of(job, named)
        if node is not None:
            receipts[node[0]["batch_dir"]] = node[0]
    files = fetch_batches(executor, sorted(receipts)) if receipts else {}
    return {receipt["batch_id"]: {place: name for name, place in
                                  task_index(files[batch_dir].tables).items()}
            for batch_dir, receipt in receipts.items() if batch_dir in files}


def _what_runs(job: str, named: dict, tables: dict) -> tuple[str | None, str | None, str | None]:
    """(mission, node, experiment) of a job or job element id; None where a
    receipt here does not say."""
    node, index = _node_of(job, named)
    if node is None:
        return None, None, None
    receipt, node_id, entry = node
    group = _group_of(node_id, entry)
    experiment = None
    if group is not None and index is not None:
        experiment = tables.get(receipt["batch_id"], {}).get((group, index))
    return receipt["batch_id"], node_id, experiment
