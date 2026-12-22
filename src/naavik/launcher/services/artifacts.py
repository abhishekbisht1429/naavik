"""Workstation-side artifact services: each owns its artifact's lifecycle and
recovery policy, using only the outbound ports and the B3 primitive.

- `EnvironmentCache`: site interpreter identity, readiness, setup on the
  login node (the bootstrap builds; a takeover rebuilds).
- `DataUploader`: content-keyed uploads under a lease owned by the
  submitting process (a takeover resumes the transfer).
- `DataPreparer`: readiness, and prepare steps on the login node (a takeover
  re-runs the command).
"""

from __future__ import annotations

import dataclasses
import inspect
import json
import socket
from collections.abc import Callable

from naavik.launcher.compile.data import COPIED_FROM, FETCHED_COPY, upload_name
from naavik.launcher.compile.plan import Artifact, ExecutionContext, ExecutionPlan
from naavik.launcher.errors import HpcError
from naavik.launcher.ports import Owner
from naavik.launcher.remote import runtime
from naavik.launcher.remote.lease import (
    KeyMismatch,
    Lease,
    LeaseError,
    check_marker,
    write_marker,
)

IDENTITY_FIELDS = ("implementation", "version", "executable", "platform")
IDENTITY_PROGRAM = (
    "import json, os, platform, sys\n"
    + inspect.getsource(runtime.interpreter_identity)
    + "print(json.dumps(interpreter_identity()))\n"
)


class WorkstationProbe:
    """Owner liveness as seen from the workstation: jobs via the cluster
    probe; processes here directly, elsewhere via the cluster probe (which
    answers only when SSH lands on the owner's host)."""

    def __init__(self, cluster_probe, local_probe):
        self.cluster_probe = cluster_probe
        self.local_probe = local_probe

    def is_alive(self, owner: dict):
        if owner.get("job_ref") is None and owner.get("host") == socket.gethostname():
            return self.local_probe.is_alive(Owner(**owner))
        return self.cluster_probe.is_alive(Owner(**owner))


def probe_identity(executor, context) -> dict:
    result = executor.run([context.interpreter, "-c", IDENTITY_PROGRAM], context)
    if result.status != 0:
        raise HpcError(f"probing {context.interpreter} failed: {result.stderr.strip()}")
    return json.loads(result.stdout.strip().splitlines()[-1])


def identity_block(identity: dict) -> str:
    """The host's own Python, as hosts.yaml says it (inside
    `python_environment: {venv: ...}`)."""
    lines = ["base_python:", "  on_host:", "    identity:"]
    lines += [f"      {field}: {json.dumps(identity.get(field))}" for field in IDENTITY_FIELDS]
    return "\n".join(lines)


#: Printed when a program is not there: commands before may print too.
_MISSING = "naavik: not found:"


def missing_build_tools(profile, executor) -> list[str]:
    """What building the host's environment needs and the host does not
    have, looked for after the shell commands the build runs after. (A
    command among them that fails is reported by the build itself.)"""
    from naavik.launcher.compile.compiler import missing_build_tool

    context = ExecutionContext(
        phase="setup", interpreter="python3", environment=None, working_directory=".", pythonpath=(),
        set_variables=(), unset_variables=(),
        hooks=tuple(profile.hooks["common"]) + tuple(profile.hooks["setup"]))
    problems = []
    for tool in profile.env.build_tools:
        result = executor.run(
            ["sh", "-c", f'command -v "$1" >/dev/null 2>&1 || echo "{_MISSING} $1"', "sh", tool], context)
        if f"{_MISSING} {tool}" in result.stdout.splitlines():
            problems.append(missing_build_tool(tool))
    return problems


class EnvironmentCache:
    def __init__(self, plan: ExecutionPlan, filesystem, executor):
        self.plan = plan
        self.filesystem = filesystem
        self.executor = executor

    @property
    def managed(self) -> bool:
        return self.plan.environment["managed"]

    def check_identity(self) -> None:
        """Before any cache lookup: a declared site identity must match the
        interpreter the bootstrap will use."""
        declared = self.plan.preflight["interpreter"].get("identity")
        if not self.managed or declared is None:
            return
        # Runs before the batch directory exists, so from the remote home.
        context = dataclasses.replace(self.plan.node("setup").context, working_directory=".")
        found = probe_identity(self.executor, context)
        if any(found.get(field) != declared.get(field) for field in IDENTITY_FIELDS):
            raise HpcError(
                "the host's site interpreter does not match its "
                f"python_environment.venv.base_python.on_host.identity:\n"
                f"  declared: {json.dumps(declared, sort_keys=True)}\n"
                f"  found:    {json.dumps(found, sort_keys=True)}\n"
                "If the site changed its Python, update the host with:\n"
                + identity_block(found)
            )

    def ready(self, notify=None) -> bool:
        """Built and still whole (`check_marker`; `notify(text)` says when it
        lost files since, so it is built again)."""
        if not self.managed:
            return True
        return check_marker(self.filesystem, self.plan.environment["location"],
                            self.plan.environment["key"], notify)


#: Next to an upload in progress: the key being uploaded. rsync never deletes
#: at the destination, so resuming an interrupted upload with different
#: content would leave files the new content does not have.
PENDING_SUFFIX = ".tf-hpc-pending"


def copy_ready(filesystem, artifact: Artifact, notify=None) -> bool:
    """An upload is at its place and still holds every file the launch sends
    (`check_marker` with the source's file count, whatever its marker
    recorded); `notify(text)` says when it lost some."""
    return check_marker(filesystem, artifact.location, artifact.key,
                        None if notify is None else lambda text: notify(f"{upload_name(artifact)}: {text}"),
                        files=artifact.details.get("files"))


def pending_uploads(plan: ExecutionPlan, filesystem, notify=None) -> list[Artifact]:
    """Copies whose destination does not have a matching ready marker, or
    lost files since it was marked (`check_marker`; `notify(text)` says so):
    sent again, rsync sending only what is missing (HpcError for a copy whose
    content key the launch has not worked out:
    `actions.missions.check_upload_sources`)."""
    pending = []
    for artifact in plan.artifacts:
        if artifact.kind != "upload":
            continue
        if artifact.key is None:
            raise HpcError(f"{upload_name(artifact)}: its content key is worked out when the "
                           "mission is launched, not before")
        try:
            if not copy_ready(filesystem, artifact, notify):
                pending.append(artifact)
        except KeyMismatch as error:
            raise HpcError(f"{upload_name(artifact)}: {error}") from error
    return pending


class DataUploader:
    """Sends each pending copy to the host under its lease there. A checkpoint
    copy is first brought to this machine by `fetch_first(copy)`
    (`services.checkpoint_copies.fetch_checkpoint_here`), once the host is
    known to lack it."""

    def __init__(self, plan: ExecutionPlan, filesystem, transfer, probe, owner: dict,
                 fetch_first: Callable[[Artifact], None] | None = None):
        self.plan = plan
        self.filesystem = filesystem
        self.transfer = transfer
        self.probe = probe
        self.owner = owner
        self.fetch_first = fetch_first

    def pending(self, notify=None) -> list[Artifact]:
        return pending_uploads(self.plan, self.filesystem, notify)

    @staticmethod
    def total_size(artifacts: list[Artifact]) -> int:
        return sum(artifact.details.get("size") or 0 for artifact in artifacts)

    def upload(self, artifact: Artifact) -> int:
        lease = Lease(self.filesystem, self.probe, artifact.location, self.owner)
        try:
            lease.acquire()
        except LeaseError as error:
            raise HpcError(str(error)) from error
        try:
            if copy_ready(self.filesystem, artifact):
                return 0
            if COPIED_FROM in artifact.details:
                if self.fetch_first is None:
                    raise HpcError(f"{upload_name(artifact)}: this launch cannot bring checkpoints to "
                                   "this machine to send them")
                self.fetch_first(artifact)
                if artifact.location_kind == FETCHED_COPY:
                    # Fetched into its place here (an analysis on this machine): nothing to send.
                    write_marker(self.filesystem, artifact.location, artifact.key)
                    return 0
            pending_path = artifact.location + PENDING_SUFFIX
            pending = self.filesystem.read(pending_path)
            if pending is not None:
                started = json.loads(pending.decode())["key"]
                if started != artifact.key:
                    raise HpcError(
                        f"{upload_name(artifact)}: {artifact.location} holds an "
                        f"interrupted upload of different content (key {started[:12]}, "
                        f"now {artifact.key[:12]}); resuming would keep files the new "
                        f"content does not have. Delete {artifact.location} and "
                        f"{pending_path} on the cluster, then submit again"
                    )
            else:
                self.filesystem.write(pending_path, json.dumps({"key": artifact.key}).encode())
            sent = self.transfer.sync(artifact.details["local"], artifact.location,
                                      size=artifact.details.get("size"))
            write_marker(self.filesystem, artifact.location, artifact.key)
            self.filesystem.delete(pending_path)
            return sent
        finally:
            lease.release()


class DataPreparer:
    def __init__(self, plan: ExecutionPlan, filesystem, executor):
        self.plan = plan
        self.filesystem = filesystem
        self.executor = executor

    def ready(self, node, notify=None) -> bool:
        nodes = (item for item in self.plan.nodes if item.kind == "prepare")
        artifacts = (item for item in self.plan.artifacts if item.kind == "prepare")
        artifact = next(item for step, item in zip(nodes, artifacts, strict=True) if step.id == node.id)
        if artifact.key != node.artifact:
            raise HpcError(f"data preparation step {node.id} does not match its artifact")
        try:
            return check_marker(self.filesystem, artifact.location, artifact.key,
                                None if notify is None else lambda text: notify(f"data source '{artifact.source}': {text}"))
        except KeyMismatch as error:
            raise HpcError(f"data source '{artifact.source}': {error}") from error
