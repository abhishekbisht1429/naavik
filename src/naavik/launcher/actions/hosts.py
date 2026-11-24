"""Which host a command uses, and how it is reached."""

from __future__ import annotations

import shutil
from dataclasses import dataclass
from pathlib import Path

import yaml

from naavik.launcher.actions.reporting import Reporter
from naavik.launcher.config.schema import Profile, parse_profiles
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
    """The selected host of the hosts file."""
    path = selection.hosts_file or hosts_file_path(report)
    if not path.exists():
        if selection.hosts_file is None:
            raise HpcError(f"no hosts file: {path} does not exist (nor do its earlier names "
                           f"{', '.join(EARLIER_HOSTS_FILES)})")
        raise HpcError(f"hosts file {path} does not exist")
    profile = parse_profiles(yaml.safe_load(path.read_text()), selection.host, str(path))
    if profile.renamed:
        report.warning(f"{path} uses earlier names ({'; '.join(profile.renamed)}); "
                       "rename them by hand (old -> new)")
    return profile


def require_tools(*names: str) -> None:
    """Fail before any slow work (hashing, staging) when a tool is missing."""
    missing = [name for name in names if shutil.which(name) is None]
    if missing:
        raise HpcError(
            f"{' and '.join(missing)} not found on this machine's PATH; submit uses "
            "ssh to reach the cluster and rsync to copy the source and data "
            "(install them, e.g. `apt install openssh-client rsync` or "
            "`conda install -c conda-forge rsync`)"
        )


def target_ports(target, report: Reporter):
    """The executor, filesystem and transfer reaching `target`, reporting a
    transfer's progress to `report`."""
    from naavik.launcher.ports.targets import ports_for

    return ports_for(target, progress=report.progress, live_terminal=report.live_terminal)


def host_ports(profile: Profile, report: Reporter) -> dict:
    """What a launch uses on the host: executor, filesystem, transfer, the
    scheduler's submitter, and the probe of who holds the host's resources."""
    from naavik.launcher.ports.local import LocalProcessProbe
    from naavik.launcher.ports.targets import target_of_profile
    from naavik.launcher.scheduler import get_scheduler
    from naavik.launcher.services.artifacts import WorkstationProbe

    ports = target_ports(target_of_profile(profile), report)
    executor = ports.executor
    scheduler = get_scheduler(profile.scheduler)
    return {
        "executor": executor,
        "filesystem": ports.filesystem,
        "transfer": ports.transfer,
        "submitter": scheduler.submitter(executor),
        "probe": WorkstationProbe(scheduler.owner_probe(executor), LocalProcessProbe()),
    }
