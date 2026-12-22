"""The submit service: stage a compiled plan, upload its data, check it
remotely, and hand its nodes to the host, recording everything in the
submission receipt (B11). It ends once every node is handed over: a job
submitted to the scheduler, or a step started on the login node, which runs
on there; it never waits for one to run.

Each check runs before the irreversible action that depends on it (B8):
interpreter identity before any environment cache lookup, artifact markers
before uploads or builds, uploads before any job is queued, preflight
before any training task can start: here for an environment that is ready
already, in the bootstrap for one it builds (its jobs wait for it, or are
held until it succeeds).
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Callable

from packaging.specifiers import SpecifierSet

from naavik.launcher import task_module
from naavik.launcher.compile.data import COPIED_FROM, FETCHED_COPY, upload_name
from naavik.launcher.compile.plan import Artifact, ExecutionPlan
from naavik.launcher.compile.render import plan_files
from naavik.launcher.errors import HpcError
from naavik.launcher.services.mission_events import MissionLaunchEnded, MissionLaunchProgress, MissionSubmitted
from naavik.launcher.services.mission_lock import MissionLock
from naavik.launcher.ports import (
    RemoteExecutor,
    RemoteFilesystem,
    SchedulerSubmitter,
    SubmissionFailed,
    SubmissionUncertain,
)
from naavik.launcher.ports.targets import Target, this_machine
from naavik.launcher.remote import preflight
from naavik.launcher.scheduler import get_scheduler, scheduler_of, script_path
from naavik.launcher.actions.cancellation import Cancellation, OperationCancelled, check
from naavik.launcher.services import checked_facts
from naavik.launcher.services import receipt as receipts
from naavik.launcher.services.artifacts import DataPreparer, DataUploader, EnvironmentCache
from naavik.launcher.services.login_step import LoginSubmitter, NodeSubmitter, login_log
from naavik.launcher.services.receipt import Receipt


class PreflightFailed(HpcError):
    def __init__(self, problems: list[str]):
        super().__init__("preflight failed", problems)


@dataclass(frozen=True)
class Summary:
    """What the user confirms before anything large happens."""

    tasks: int
    groups: int
    uploads: list            # (source, local path, size) pending upload
    upload_bytes: int
    upload_limit: int | None
    environment_ready: bool
    pending_uploads: tuple[Artifact, ...] = ()

    @property
    def over_limit(self) -> bool:
        return self.upload_limit is not None and self.upload_bytes > self.upload_limit

    def lines(self, mission: str) -> list[str]:
        """The summary as it is told before submitting."""
        told = [f"launch {mission}: {self.tasks} experiment(s) in {self.groups} job(s)",
                f"environment: {'ready' if self.environment_ready else 'will be built'}"]
        told += [f"upload {source}: {local} ({'size unknown' if size is None else _size(size)})"
                 for source, local, size in self.uploads]
        if self.uploads:
            limit = f" (limit {_size(self.upload_limit)})" if self.upload_limit is not None else ""
            unknown = " plus unknown sizes" if any(size is None for _, _, size in self.uploads) else ""
            told.append(f"total upload: {_size(self.upload_bytes)}{unknown}{limit}")
        return told


def _upload_label(artifact: Artifact) -> str:
    """What the summary's line of a pending copy names: a data source by its
    name (as before), a checkpoint copy as such, with the host it comes from."""
    if COPIED_FROM not in artifact.details:
        return artifact.source
    host = Target(**artifact.details[COPIED_FROM]["host"])
    if host == this_machine():
        return upload_name(artifact)
    if artifact.location_kind == FETCHED_COPY:
        return f"{upload_name(artifact)} from host {host}, fetched here"
    return f"{upload_name(artifact)} from host {host}, through this machine"


def within_upload_limit(plan: ExecutionPlan, summary: Summary) -> bool:
    """The review that asks no one: submit unless the uploads are over the
    host's limit (`confirm_uploads_over`)."""
    return not summary.over_limit


def run_preflight(plan: ExecutionPlan, executor: RemoteExecutor) -> dict:
    """Facts from the environment, compared with the plan's expectations."""
    context = next(node for node in plan.nodes if node.kind == "task_set").context
    result = executor.run(
        [context.interpreter, "-m", task_module(plan.protocol_version),
         "--preflight", f"{plan.batch_dir}/plan.json"],
        context,
    )
    if result.status != 0:
        raise PreflightFailed([
            f"the environment cannot run {task_module(plan.protocol_version)} "
            f"(exit {result.status}): {result.stderr.strip()[-2000:]}"
        ])
    try:
        facts = json.loads(result.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise PreflightFailed([f"preflight printed no facts: {result.stdout[-2000:]}"])
    problems = preflight.compare(
        facts, plan.preflight, f"{plan.batch_dir}/source",
        prepare_keys=(artifact.key for artifact in plan.artifacts if artifact.kind == "prepare"),
    )
    requires = plan.preflight.get("requires_python")
    version = (facts.get("interpreter") or {}).get("version")
    if requires and version and not SpecifierSet(requires).contains(version, prereleases=True):
        problems.append(
            f"the environment's Python {version} does not satisfy requires-python '{requires}'"
        )
    if problems:
        raise PreflightFailed(problems)
    return facts


def _cancel_recorded(receipt: Receipt, submitter: SchedulerSubmitter) -> None:
    for node_id, job_ref in reversed(receipt.submitted_jobs()):
        try:
            result = submitter.cancel(job_ref)
            receipt.node_cancelled(node_id, result.ok, result.detail)
        except Exception as error:  # recorded, never swallowed
            receipt.node_cancelled(node_id, False, f"{type(error).__name__}: {error}")


def _size(value: int) -> str:
    size = float(value)
    for unit in ("B", "KiB", "MiB", "GiB"):
        if size < 1024:
            return f"{int(size)} B" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} TiB"


def submit(
        plan: ExecutionPlan,
        manifest_raw: dict,
        *,
        stager,
        filesystem: RemoteFilesystem,
        executor: RemoteExecutor,
        submitter: SchedulerSubmitter,
        transfer=None,
        probe=None,
        owner: dict | None = None,
        upload_limit: int | None = None,
        receipts_dir: str | None = None,
        confirm: Callable[[ExecutionPlan], bool] = lambda plan: True,
        review: Callable[[ExecutionPlan, Summary], bool] = within_upload_limit,
        progress: Callable[[str], None] = lambda message: None,
        receipt_info: dict | None = None,
        cancellation: Cancellation | None = None,
        after: tuple[str, ...] = (),
        holder: str = "cli",
        created: Callable[[Receipt], None] = lambda receipt: None,
        fetch_first: Callable[[Artifact], None] | None = None,
) -> Receipt:
    """`review` sees the summary (uploads, sizes) and may decline; by default
    it declines an upload above `upload_limit`. `confirm` is a plain yes/no.
    `cancellation` is checked at the review, before each upload, and before
    the nodes are handed over: the receipt records where it stopped
    (OperationCancelled). `after`: job
    references (of missions this one runs after) every job waits for, on
    top of its own (`actions.missions.jobs_to_wait_for`). `holder`: who
    launches it (cli, bridge), as its mission lock says. `created` is called
    once the receipt exists. `fetch_first(copy)` brings a pending checkpoint
    copy to this machine before it is sent (`DataUploader`)."""
    environment = EnvironmentCache(plan, filesystem, executor)
    preparer = DataPreparer(plan, filesystem, executor)
    from naavik.launcher.compile.data import unresolved_places

    if left := unresolved_places(plan):
        # Nothing a launch records may hold a key it has not worked out.
        raise HpcError("the launch's upload sources were not checked before it was submitted: "
                       + ", ".join(left))
    uploader = DataUploader(plan, filesystem, transfer, probe, owner or {}, fetch_first)
    # Each node handed over where it runs: the login node, or the scheduler.
    submitter = NodeSubmitter(submitter, LoginSubmitter(
        plan.batch_dir, plan.scheduler, executor, filesystem, protocol_version=plan.protocol_version,
        progress=progress))
    directory = receipts_dir or receipts.default_receipts_dir()
    receipt = None
    try:
        # Held before the receipt exists: one that says `submitting` while the
        # lock is free is then an interrupted launch's (`mission_lock.launch_state`).
        with MissionLock(receipts.receipt_path(directory, plan), operation="launch", holder=holder) as lock:
            receipt = Receipt.create(directory, plan, receipt_info)
            created(receipt)

            def told(text: str) -> None:
                lock.emit(MissionLaunchProgress(text))
                progress(text)

            try:
                _submit(plan, manifest_raw, receipt, environment, preparer, uploader,
                        stager, filesystem, executor, submitter, transfer, probe,
                        upload_limit, confirm, review, told, cancellation, after)
            except KeyboardInterrupt as interrupt:
                # Recorded while the lock is held: never seen as ended without a record.
                _record_interrupt(receipt, submitter)
                interrupt.receipt = receipt
                raise
            finally:
                # (Not of an unexpected error: that records no end.)
                if receipt.status in receipts.FINAL_STATUSES:
                    lock.emit(MissionLaunchEnded(receipt.status, receipt.data["error"]))
            if receipt.status == receipts.SUBMITTED:
                lock.emit(MissionSubmitted(
                    tuple(task.name for task in plan.tasks),
                    {node_id: node["job_ref"] for node_id, node in receipt.data["nodes"].items()
                     if node.get("job_ref")}))
        return receipt
    except HpcError as error:
        if receipt is not None:
            error.receipt = receipt   # so callers can say where the receipt is
        raise


def _reconcile_hint(receipt: Receipt, job_name: str) -> str:
    """The receipt's scheduler's way of finding a job by name."""
    return scheduler_of(receipt.data).reconcile_hint(job_name)


def _record_interrupt(receipt: Receipt, submitter: SchedulerSubmitter) -> None:
    """Ctrl-C: no partial batch is left running. A submission that was in
    flight may or may not have been accepted, so it needs reconciliation."""
    if receipt.status in receipts.FINAL_STATUSES:
        return
    in_flight = [node_id for node_id, node in receipt.data["nodes"].items()
                 if node["status"] == "submitting"]
    for node_id in in_flight:
        receipt.node_unknown(node_id)
    _cancel_recorded(receipt, submitter)
    if in_flight:
        name = receipt.node(in_flight[0])["job_name"]
        receipt.finish(receipts.NEEDS_RECONCILIATION,
                       f"interrupted while submitting {in_flight[0]}; check with: "
                       f"{_reconcile_hint(receipt, name)}")
    else:
        receipt.finish(receipts.FAILED, "interrupted (Ctrl-C); no jobs left submitted" + "".join(
            f"; {node['cancel']['detail']}" for node in receipt.data["nodes"].values()
            if node.get("log") and node.get("cancel")))


def _submit(plan, manifest_raw, receipt, environment, preparer, uploader, stager,
            filesystem, executor, submitter, transfer, probe, upload_limit, confirm,
            review, progress, cancellation=None, after: tuple[str, ...] = ()) -> Receipt:
    skipped: set[str] = set()       # nodes whose work is already done
    try:
        if environment.managed and plan.preflight["interpreter"].get("identity"):
            progress("checking the host's own Python against python_environment.venv.base_python")
        environment.check_identity()
        env_ready = environment.ready(progress)
        if environment.managed:
            progress(f"environment {plan.environment['key'][:12]}: "
                     f"{'ready' if env_ready else 'will be built'}")
        pending_uploads = uploader.pending(progress)
        if pending_uploads and (transfer is None or probe is None):
            raise HpcError("uploads need a file transfer and an owner probe")
        prepare_nodes = [node for node in plan.nodes if node.kind == "prepare"]
        for node in prepare_nodes:
            if preparer.ready(node, progress):
                skipped.add(node.id)
        if env_ready and environment.managed:
            skipped.add("setup")

        parent = plan.batch_dir.rsplit("/", 1)[0]
        filesystem.makedirs(parent)
        if not filesystem.mkdir_atomic(plan.batch_dir):
            raise HpcError(f"{plan.batch_dir} already exists; launch directories are never reused")
        receipt.mirror_to(filesystem, f"{plan.batch_dir}/receipt.json")
        # Schedulers need not create their log directories (some Slurm versions do not).
        for node in plan.nodes:
            filesystem.makedirs(f"{plan.batch_dir}/logs/{node.group or node.id}")
        progress(f"staging commit {plan.sha[:12]} into {plan.batch_dir}")
        stager.stage(plan.sha, f"{plan.batch_dir}/source")
        for relative, content in sorted(plan_files(plan, manifest_raw).items()):
            filesystem.write(f"{plan.batch_dir}/{relative}", content.encode())
        receipt.mark_staged()
    except HpcError as error:
        receipt.finish(receipts.FAILED, str(error))
        raise

    summary = Summary(
        tasks=len(plan.tasks),
        groups=sum(node.kind == "task_set" for node in plan.nodes),
        uploads=[(_upload_label(a), a.details["local"], a.details.get("size")) for a in pending_uploads],
        upload_bytes=DataUploader.total_size(pending_uploads),
        upload_limit=upload_limit,
        environment_ready=env_ready,
        pending_uploads=tuple(pending_uploads),
    )
    try:
        check(cancellation, "submitting")
        accepted = review(plan, summary) and confirm(plan)
        check(cancellation, "submitting")
    except OperationCancelled as stopped:
        receipt.finish(receipts.STAGED, f"not submitted: {stopped}")
        raise
    except HpcError as error:
        receipt.finish(receipts.STAGED, f"not submitted: {error}")
        raise
    if not accepted:
        reason = ("upload exceeds confirm_uploads_over and was not confirmed"
                  if summary.over_limit else "declined at confirmation")
        receipt.finish(receipts.STAGED, f"not submitted: {reason}")
        return receipt

    try:
        for artifact in pending_uploads:
            check(cancellation, f"uploading {upload_name(artifact)}")
            size = artifact.details.get("size")
            progress(f"uploading {upload_name(artifact)} "
                     f"({'' if size is None else f'{_size(size)}, '}to {artifact.location})")
            uploader.upload(artifact)
        # An environment built now is checked where it is built (the
        # bootstrap's preflight); one that is ready already, here.
        if env_ready:
            progress("preflight: checking the environment against the plan")
            checked_facts.keep(filesystem, plan.as_json(), run_preflight(plan, executor))
        for node_id in skipped:
            if receipt.node(node_id)["status"] == "pending":
                receipt.node_skipped(node_id)
        check(cancellation, "submitting")
    except HpcError as error:
        receipt.finish(receipts.FAILED, str(error))
        raise

    hand_over = hand_over_order(plan, skipped)
    refs: dict[str, str] = {}
    scheduled = {node.id for node in hand_over.nodes if node.location != "login"}
    for node in hand_over.nodes:
        try:
            check(cancellation, f"submitting {node.id}")
        except OperationCancelled as stopped:
            _cancel_recorded(receipt, submitter)
            receipt.finish(receipts.FAILED, str(stopped))
            raise
        script = f"{plan.batch_dir}/{script_path(get_scheduler(plan.scheduler), node)}"
        receipt.node_submitting(node.id)
        try:
            if node.location == "login":
                job_ref = submitter.submit(
                    node, script, [refs[step] for step in hand_over.runs_after(node.id)],
                    releases=[refs[job] for job in hand_over.releases(node.id)],
                    after_jobs={dep: refs[dep] for dep in node.depends_on if dep in scheduled},
                    supervisor_python=plan.environment.get("login_supervisor_python", "python3")
                    if node.kind == "prepare" and not env_ready else None)
            else:
                # Every job waits for those it runs after: a job whose own
                # dependency was done already (setup skipped) would start first.
                job_ref = submitter.submit(
                    node, script, [*after, *(refs[dep] for dep in node.depends_on if dep in refs)],
                    held=node.id in hand_over.releaser)
        except SubmissionUncertain as error:
            receipt.node_unknown(node.id)
            _cancel_recorded(receipt, submitter)
            name = receipt.node(node.id)["job_name"]
            receipt.finish(
                receipts.NEEDS_RECONCILIATION,
                f"submitting {node.id} had an uncertain outcome ({error}); "
                f"check with: {_reconcile_hint(receipt, name)}",
            )
            raise HpcError(receipt.data["error"]) from error
        except SubmissionFailed as error:
            receipt.node(node.id)["status"] = "refused"
            _cancel_recorded(receipt, submitter)
            receipt.finish(receipts.FAILED, f"submitting {node.id} failed: {error}")
            raise HpcError(receipt.data["error"]) from error
        refs[node.id] = job_ref
        if node.location == "login":
            receipt.node_started_on_login(node.id, job_ref, login_log(node.id), submitter.login.owners[node.id],
                                          list(hand_over.releases(node.id)))
            progress(f"started {node.id} on the login node; it goes on there (naavik logs "
                     f"{plan.batch_id} {node.id})")
            continue
        releaser = hand_over.releaser.get(node.id)
        receipt.node_submitted(node.id, job_ref, held_until=releaser)
        tasks = f" ({node.task_count} task(s))" if node.kind == "task_set" else ""
        held = f", held until {releaser} succeeds" if releaser else ""
        progress(f"submitted {node.id} as job {job_ref}{tasks}{held}")
    receipt.finish(receipts.SUBMITTED)
    return receipt


@dataclass(frozen=True)
class HandOver:
    """How a launch hands a plan's nodes to the host (`hand_over_order`)."""

    #: In the order they are handed over: the jobs, then the login-node steps.
    nodes: tuple
    #: The login-node steps in the order they run there, one after another.
    login_chain: tuple[str, ...]
    #: Job node -> the login-node step that releases it (it is submitted held).
    releaser: dict[str, str]

    def runs_after(self, step: str) -> tuple[str, ...]:
        """The login-node step `step` waits for: the one before it."""
        index = self.login_chain.index(step)
        return self.login_chain[index - 1:index] if index else ()

    def releases(self, step: str) -> tuple[str, ...]:
        """The held job nodes that login-node step `step` releases."""
        return tuple(job for job, releaser in self.releaser.items() if releaser == step)


def hand_over_order(plan: ExecutionPlan, skipped: set[str]) -> HandOver:
    """The nodes still to run, jobs first (every job reference exists before
    the steps that release them start), then the login-node steps, which run
    one after another (as they always ran) in plan order. A job that runs
    after a login-node step is held and released by the last of those in
    that order: once it succeeded, every step before it did."""
    todo = [node for node in plan.nodes if node.id not in skipped]
    chain = tuple(node.id for node in todo if node.location == "login")
    releaser = {}
    for node in todo:
        if node.location == "login":
            continue
        steps = [dep for dep in node.depends_on if dep in chain]
        if steps:
            releaser[node.id] = max(steps, key=chain.index)
    jobs = tuple(node for node in todo if node.location != "login")
    return HandOver(jobs + tuple(node for node in todo if node.location == "login"), chain, releaser)
