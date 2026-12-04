"""`naavik runs sync`: copy the runs recorded on targets into this registry.

Records are written once (or only appended, by their one writer), and ids
are unique, so a copy never conflicts with a run of this machine: files of
another machine's runs are only ever written here by sync. Nothing here is
deleted. A target on this machine shares this registry: nothing to copy.
"""

from __future__ import annotations

import sys
from collections.abc import Sequence
from dataclasses import dataclass
from enum import Enum
from pathlib import Path

from naavik.launcher.actions.cancellation import Cancellation, check

#: Prints the registry directory as `registry_dir` computes it, run with the
#: target's `python3` (standard library only).
_REMOTE_REGISTRY = r"""
import os
configured = os.environ.get("NAAVIK_RUNS")
if configured is None:
    configured = os.environ.get("TRAINING_FRAMEWORK_RUNS")   # the earlier name
if configured == "off":
    print("")
elif configured:
    print(configured)
else:
    base = os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share")
    current, earlier = os.path.join(base, "naavik"), os.path.join(base, "training-framework")
    used = earlier if os.path.isdir(earlier) and not os.path.exists(current) else current
    print(os.path.join(used, "runs"))
"""


def hosts_to_sync(hosts_file: Path | None, hosts: Sequence[str] = (),
                  all_hosts: bool = False) -> tuple[Path, list[str]]:
    """The hosts file and the hosts to sync: every one (`all_hosts`), the
    named `hosts`, else `default_host`. A file in the earlier names
    (`targets` / `profiles`, `default`) is read as the current one, as
    `parse_profiles` reads it."""
    from naavik.launcher.__main__ import default_profiles_path
    from naavik.launcher.config.names import hosts_file_from_earlier

    path = hosts_file or default_profiles_path()
    if not path.exists():
        raise _error(f"hosts file {path} does not exist")
    raw, _, problems = hosts_file_from_earlier(_hosts_file(path) or {}, str(path))
    if problems:
        raise _error("; ".join(problems))
    entries = raw.get("hosts") if isinstance(raw, dict) else None
    if not isinstance(entries, dict) or not entries:
        raise _error(f"{path} has no hosts")
    if all_hosts:
        return path, sorted(entries)
    if hosts:
        return path, list(hosts)
    if raw.get("default_host"):
        return path, [raw["default_host"]]
    raise _error(f"{path} has no default_host; pass --host or --all-hosts")


def _hosts_file(path: Path):
    from naavik.launcher.config.hosts_file import read_hosts_file
    from naavik.launcher.errors import PlanError

    try:
        return read_hosts_file(path.read_text(), str(path))
    except PlanError as error:
        raise _error(str(error)) from None


def _error(message: str):
    from naavik.runs.__main__ import RunsError

    return RunsError(message)


class SyncOutcome(str, Enum):
    """What syncing one host did."""

    #: The host is this machine: its runs are in this registry already.
    HERE = "here"
    #: No run was recorded on the host yet.
    NONE_YET = "none_yet"
    COPIED = "copied"
    FAILED = "failed"


@dataclass(frozen=True)
class HostSynced:
    """One host's sync: `host` (its name in the hosts file), what it did,
    the files `copied`, the host's address (`target`) and the registry
    directory there it was read from (`registry`) and, when it failed,
    `error`."""

    host: str
    outcome: SyncOutcome
    copied: int = 0
    target: str | None = None
    registry: str | None = None
    error: str | None = None


def sync_runs(root: Path, *, hosts_file: Path | None = None, hosts: Sequence[str] = (),
              all_hosts: bool = False, cancellation: Cancellation | None = None) -> list[HostSynced]:
    """Copy the runs recorded on hosts into the registry at `root`: every
    host (`all_hosts`), the named `hosts`, else the hosts file's
    `default_host`; one HostSynced per host, a host that fails not stopping
    the others. RunsError when the hosts file cannot be read. Cancelled,
    it stops before the next host."""
    from naavik.launcher.config.schema import parse_profiles
    from naavik.launcher.errors import HpcError
    from naavik.launcher.ports.targets import ports_for, target_of_profile

    path, names = hosts_to_sync(hosts_file, hosts, all_hosts)
    raw = _hosts_file(path)
    synced = []
    for name in names:
        check(cancellation, f"syncing {name}")
        try:
            target = target_of_profile(parse_profiles(raw, name, str(path)))
            if target.is_local:
                synced.append(HostSynced(name, SyncOutcome.HERE))
                continue
            ports = ports_for(target)
            found = ports.executor.run(["python3", "-c", _REMOTE_REGISTRY])
            remote = found.stdout.strip()
            if found.status != 0 or not remote:
                reason = found.stderr.strip() or "its registry is turned off"
                raise HpcError(f"cannot find {target}'s run registry ({reason})")
            if not ports.filesystem.exists(remote):
                synced.append(HostSynced(name, SyncOutcome.NONE_YET, target=str(target),
                                         registry=remote))
                continue
            copied = ports.transfer.pull_tree(remote, str(root))
            synced.append(HostSynced(name, SyncOutcome.COPIED, copied, str(target), remote))
        except HpcError as error:
            synced.append(HostSynced(name, SyncOutcome.FAILED, error=str(error)))
    return synced


def sync_targets(args, root: Path) -> int:
    """`naavik runs sync`: `sync_runs`, each host's outcome printed; 1 when
    a host failed."""
    synced = sync_runs(root, hosts_file=args.profiles, hosts=args.profile or (),
                       all_hosts=args.all_targets)
    for host in synced:
        if host.outcome is SyncOutcome.HERE:
            print(f"{host.host}: this machine; its runs are in this registry already")
        elif host.outcome is SyncOutcome.NONE_YET:
            print(f"{host.host}: no runs recorded on {host.target} yet ({host.registry})")
        elif host.outcome is SyncOutcome.COPIED:
            print(f"{host.host}: {host.copied} file(s) copied from {host.target}:{host.registry}")
        else:
            print(f"error: {host.host}: {host.error}", file=sys.stderr)
    return 1 if any(host.outcome is SyncOutcome.FAILED for host in synced) else 0
