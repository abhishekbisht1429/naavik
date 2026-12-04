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

from naavik.launcher import task_module
from naavik.launcher.compile.plan import Artifact, ExecutionContext, ExecutionPlan
from naavik.launcher.errors import HpcError
from naavik.launcher.ports import Owner
from naavik.launcher.services.login_step import LoginStep, run_login_step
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

    def ready(self) -> bool:
        if not self.managed:
            return True
        return check_marker(self.filesystem, self.plan.environment["location"],
                            self.plan.environment["key"])

    def build_on_login(self, **follow) -> None:
        """Build it on the login node, detached, to its end (`follow`: what
        `run_login_step` takes)."""
        context = self.plan.node("setup").context
        step = LoginStep.of(self.plan.batch_dir, "setup")
        end = run_login_step(
            step, [context.interpreter, f"{self.plan.batch_dir}/bootstrap.py",
                   "--plan", f"{self.plan.batch_dir}/plan.json", "--detach", step.directory, step.log],
            context, executor=self.executor, filesystem=self.filesystem, **follow)
        if end.status != 0:
            raise HpcError(f"environment setup failed:\n{end.output}")


#: Next to an upload in progress: the key being uploaded. rsync never deletes
#: at the destination, so resuming an interrupted upload with different
#: content would leave files the new content does not have.
PENDING_SUFFIX = ".tf-hpc-pending"


class DataUploader:
    def __init__(self, plan: ExecutionPlan, filesystem, transfer, probe, owner: dict):
        self.plan = plan
        self.filesystem = filesystem
        self.transfer = transfer
        self.probe = probe
        self.owner = owner

    def pending(self) -> list[Artifact]:
        pending = []
        for artifact in self.plan.artifacts:
            if artifact.kind != "upload":
                continue
            try:
                if not check_marker(self.filesystem, artifact.location, artifact.key):
                    pending.append(artifact)
            except KeyMismatch as error:
                raise HpcError(f"data source '{artifact.source}': {error}") from error
        return pending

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
            if check_marker(self.filesystem, artifact.location, artifact.key):
                return 0
            pending_path = artifact.location + PENDING_SUFFIX
            pending = self.filesystem.read(pending_path)
            if pending is not None:
                started = json.loads(pending.decode())["key"]
                if started != artifact.key:
                    raise HpcError(
                        f"data source '{artifact.source}': {artifact.location} holds an "
                        f"interrupted upload of different content (key {started[:12]}, "
                        f"now {artifact.key[:12]}); resuming would keep files the new "
                        f"content does not have. Delete {artifact.location} and "
                        f"{pending_path} on the cluster, then submit again"
                    )
            else:
                self.filesystem.write(pending_path, json.dumps({"key": artifact.key}).encode())
            sent = self.transfer.sync(artifact.details["local"], artifact.location)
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

    def _artifact(self, node) -> Artifact:
        return next(a for a in self.plan.artifacts if a.kind == "prepare" and a.key == node.artifact)

    def ready(self, node) -> bool:
        artifact = self._artifact(node)
        try:
            return check_marker(self.filesystem, artifact.location, artifact.key)
        except KeyMismatch as error:
            raise HpcError(f"data source '{artifact.source}': {error}") from error

    def run_on_login(self, node, **follow) -> None:
        """Prepare it on the login node, detached, to its end (`follow`: what
        `run_login_step` takes)."""
        context = node.context
        step = LoginStep.of(self.plan.batch_dir, node.id)
        end = run_login_step(
            step, [context.interpreter, f"{self.plan.batch_dir}/login_step.py", step.directory, step.log,
                   context.interpreter, "-m", task_module(self.plan.protocol_version), "--prepare", node.id,
                   "--plan", f"{self.plan.batch_dir}/plan.json"],
            context, executor=self.executor, filesystem=self.filesystem, **follow)
        if end.status != 0:
            record = self.filesystem.read(f"{self.plan.batch_dir}/nodes/{node.id}/record.json")
            detail = json.loads(record)["error"] if record else end.output[-2000:]
            raise HpcError(f"prepare step {node.id} failed: {detail}")
