"""Checkpoint copies at launch (`compile.data.plan_checkpoint_copy`): the
content of each, read where its checkpoint is, and the fetch that brings a
checkpoint held on another host into its mission's fetched copy here, from
which it is sent to the analysis's host like any upload.

A checkpoint's content (`CheckpointContent`) has two readers that keep one
contract, the same content for the same folder: `_CONTENTS`, one command on
a host for all of its checkpoints, and `checkpoint_content_here`, on this
machine (which may lack the GNU tools a host has)."""

from __future__ import annotations

import hashlib
import os
import posixpath
import shlex
import time
from collections.abc import Callable

from naavik.launcher.compile.data import (
    CHECKPOINT_KEY_FILES,
    COPIED_FROM,
    FETCHED_COPY,
    IN_MISSION,
    SHA256,
    CheckpointContent,
    upload_name,
)
from naavik.launcher.compile.plan import Artifact
from naavik.launcher.errors import HpcError
from naavik.launcher.ports.targets import Ports, Target, this_machine

# Arguments: checkpoint folders. Lines: `C <folder> <SHA-256 of each of
# CHECKPOINT_KEY_FILES, space-separated> <files> <bytes>`, or `M <folder>
# <file>` for a folder without one of them.
_CONTENTS = r'''
for checkpoint in "$@"; do
  digests=""
  for name in @NAMES@; do
    if [ ! -f "$checkpoint/$name" ]; then printf 'M\t%s\t%s\n' "$checkpoint" "$name"; continue 2; fi
    digest=$(sha256sum < "$checkpoint/$name") || exit 4
    digests="$digests ${digest%% *}"
  done
  totals=$(find "$checkpoint" -type f -printf '%s\n' | awk '{n += 1; s += $1} END {printf "%d\t%.0f", n, s}')
  printf 'C\t%s\t%s\t%s\n' "$checkpoint" "${digests# }" "$totals"
done
'''.replace("@NAMES@", " ".join(shlex.quote(name) for name in CHECKPOINT_KEY_FILES))


def held_on(copy: Artifact) -> Target:
    """The host a checkpoint copy's checkpoint is on."""
    return Target(**copy.details[COPIED_FROM]["host"])


def read_checkpoint_contents(copies: list[Artifact], executor_of: Callable[[Target], object]
                             ) -> dict[str, CheckpointContent]:
    """{place: content} of each of `copies`, read where its checkpoint is:
    one command per host (`executor_of(host)` runs it), here for this
    machine's; a checkpoint chosen by several copies is read once."""
    by_host: dict[Target, list[Artifact]] = {}
    for copy in copies:
        by_host.setdefault(held_on(copy), []).append(copy)
    contents: dict[str, CheckpointContent] = {}
    for host, held in by_host.items():
        checkpoints = sorted({copy.details[COPIED_FROM]["checkpoint"] for copy in held})
        if host == this_machine():
            read = {checkpoint: checkpoint_content_here(checkpoint) for checkpoint in checkpoints}
        else:
            read = checkpoint_contents_on(executor_of(host), checkpoints, f"host {host}")
        for copy in held:
            contents[copy.location] = read[copy.details[COPIED_FROM]["checkpoint"]]
    return contents


def checkpoint_contents_on(executor, checkpoints: list[str], where: str) -> dict[str, CheckpointContent]:
    """{folder: content} of `checkpoints`, read by one command `executor`
    runs (`where` names its machine in errors)."""
    result = executor.run(["sh", "-c", _CONTENTS, "sh", *checkpoints])
    if result.status != 0:
        raise HpcError(f"cannot read the checkpoints to copy on {where}: {result.stderr.strip()}")
    contents: dict[str, CheckpointContent] = {}
    lacking: dict[str, str] = {}
    for line in result.stdout.splitlines():
        kind, _, rest = line.partition("\t")
        if kind == "M":
            folder, _, name = rest.rpartition("\t")
            lacking[folder] = f"{folder} has no {name}"
        elif kind == "C":
            folder, digests, files, size = rest.rsplit("\t", 3)
            contents[folder] = CheckpointContent(dict(zip(CHECKPOINT_KEY_FILES, digests.split(), strict=True)),
                                                 int(files), int(size))
    problems = [lacking.get(folder, f"{folder} was not read") for folder in checkpoints if folder not in contents]
    if problems:
        raise HpcError(f"cannot copy the checkpoints on {where}: {'; '.join(problems)}")
    return contents


def checkpoint_content_here(folder: str) -> CheckpointContent:
    """The content of the checkpoint `folder` on this machine."""
    sha256 = {}
    for name in CHECKPOINT_KEY_FILES:
        path = os.path.join(folder, name)
        if not os.path.isfile(path):
            raise HpcError(f"cannot copy the checkpoint {folder}: it has no {name}")
        sha256[name] = _sha256(path)
    files = size = 0
    for directory, _, names in os.walk(folder):
        for name in names:
            path = os.path.join(directory, name)
            if os.path.isfile(path) and not os.path.islink(path):
                files, size = files + 1, size + os.path.getsize(path)
    return CheckpointContent(sha256, files, size)


def fetch_checkpoint_here(copy: Artifact, ports_of: Callable[[Target], Ports], *,
                          progress: Callable[[str], None] = lambda text: None,
                          raise_if_cancelled: Callable[[], None] = lambda: None) -> None:
    """Make the folder a checkpoint copy is sent from (its `local`) hold its
    checkpoint. Nothing to do for a checkpoint on this machine (the folder is
    the checkpoint itself) or one the mission's fetched copy here holds
    already. Otherwise, holding a lease on that folder, its files and the
    mission's own small ones (`fetch.checkpoint_files`: no other checkpoint,
    no run folder) are fetched from its host (`ports_of(host)`), checked
    against the manifest and the content key (`fetch.verify_checkpoint`, the
    SHA-256 of `CHECKPOINT_KEY_FILES`), and recorded in the fetched copy's
    `fetched.json`. HpcError naming what does not match."""
    from naavik.launcher.remote.lease import Lease, LeaseError
    from naavik.launcher.remote.runtime import ProcessProbe, StdlibFilesystem, current_process_owner
    from naavik.launcher.services.fetch import checkpoint_files, record_fetched_checkpoint

    host = held_on(copy)
    if host == this_machine():
        return
    local = copy.details["local"]
    checkpoint = copy.details[COPIED_FROM]["checkpoint"]
    place = copy.details[IN_MISSION]
    relative = place["path"]
    mission_dir = _without(checkpoint, relative, posixpath.sep)
    fetched_copy = _without(local, os.path.join(*relative.split("/")), os.sep)

    def wait_for_lease(seconds: float) -> None:
        raise_if_cancelled()
        time.sleep(seconds)

    # A copy whose place is this folder (an analysis on this machine) is
    # under its uploader's lease on it already.
    lease = None if copy.location_kind == FETCHED_COPY else Lease(
        StdlibFilesystem(), ProcessProbe(), local, current_process_owner(), sleep=wait_for_lease, notify=progress)
    try:
        if lease is not None:
            lease.acquire()
    except LeaseError as error:
        raise HpcError(f"{upload_name(copy)}: {error}") from error
    try:
        if os.path.isdir(local) and not _differences(copy, local):
            progress(f"{upload_name(copy)}: the fetched copy {local} has it already")
            return
        raise_if_cancelled()
        progress(f"fetching {upload_name(copy)} from host {host} into {local}")
        ports = ports_of(host)
        files = checkpoint_files(ports.executor, mission_dir, [relative])
        transferred = ports.transfer.fetch(mission_dir, sorted(files), fetched_copy, size=sum(files.values()))
        raise_if_cancelled()
        progress(f"checking {upload_name(copy)} in {local}")
        problems = _differences(copy, local)
        record_fetched_checkpoint(fetched_copy, {"batch_id": place["mission"], "batch_dir": mission_dir},
                                  str(host), place["experiment"], (relative, place["iteration"]),
                                  problems, transferred)
        if problems:
            raise HpcError(f"{upload_name(copy)}: its fetched copy {local} does not match the checkpoint on "
                           f"host {host} ({'; '.join(problems)}), so it was not sent; delete {local} and "
                           "launch again to fetch it anew")
    finally:
        if lease is not None:
            lease.release()


def _differences(copy: Artifact, folder: str) -> list[str]:
    """How the checkpoint in `folder` differs from the one `copy` was keyed
    from: its component files against its manifest, and the SHA-256 of
    `CHECKPOINT_KEY_FILES`."""
    from naavik.launcher.services.fetch import verify_checkpoint

    problems = verify_checkpoint(folder)
    for name in CHECKPOINT_KEY_FILES:
        path = os.path.join(folder, name)
        if os.path.isfile(path) and _sha256(path) != copy.details[SHA256][name]:
            problems.append(f"{name} differs from the checkpoint's")
    return problems


def _without(path: str, relative: str, separator: str) -> str:
    """`path` without its last part `relative` (the mission's folder of a
    checkpoint)."""
    suffix = separator + relative
    if not path.endswith(suffix):
        raise HpcError(f"the checkpoint {path} is not at {relative} in its mission's folder")
    return path[:-len(suffix)]


def _sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()
