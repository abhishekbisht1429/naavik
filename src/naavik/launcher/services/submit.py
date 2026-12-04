"""The submit service: stage a compiled plan, make its artifacts ready, check
it remotely, and submit its job graph, recording everything in the
submission receipt (B11).

Each check runs before the irreversible action that depends on it (B8):
interpreter identity before any environment cache lookup, artifact markers
before uploads or builds, uploads before any job is queued, preflight before
any training task is queued.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from functools import partial
from typing import Callable

from packaging.specifiers import SpecifierSet

from naavik.launcher import task_module
from naavik.launcher.compile.plan import ExecutionPlan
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
from naavik.launcher.remote import preflight
from naavik.launcher.scheduler import get_scheduler, scheduler_of, script_path
from naavik.launcher.actions.cancellation import Cancellation, OperationCancelled, check
from naavik.launcher.services import receipt as receipts
from naavik.launcher.services.artifacts import DataPreparer, DataUploader, EnvironmentCache
from naavik.launcher.services.login_step import StepStopped, login_log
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

    @property
    def over_limit(self) -> bool:
        return self.upload_limit is not None and self.upload_bytes > self.upload_limit

    def lines(self, mission: str) -> list[str]:
        """The summary as it is told before submitting."""
        told = [f"mission {mission}: {self.tasks} experiment(s) in {self.groups} job(s)",
                f"environment: {'ready' if self.environment_ready else 'will be built'}"]
        told += [f"upload {source}: {local} ({_size(size or 0)})" for source, local, size in self.uploads]
        if self.uploads:
            limit = f" (limit {_size(self.upload_limit)})" if self.upload_limit else ""
            told.append(f"total upload: {_size(self.upload_bytes)}{limit}")
        return told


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
    problems = preflight.compare(facts, plan.preflight, f"{plan.batch_dir}/source")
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
) -> Receipt:
    """`review` sees the summary (uploads, sizes) and may decline; by default
    it declines an upload above `upload_limit`. `confirm` is a plain yes/no.
    `cancellation` is checked at the review, before each upload, and while a
    step runs on the login node (which is stopped): the receipt records where
    it stopped (OperationCancelled). `after`: job
    references (of missions this one runs after) every job waits for, on
    top of its own (`actions.missions.jobs_to_wait_for`). `holder`: who
    launches it (cli, bridge), as its mission lock says. `created` is called
    once the receipt exists."""
    environment = EnvironmentCache(plan, filesystem, executor)
    preparer = DataPreparer(plan, filesystem, executor)
    uploader = DataUploader(plan, filesystem, transfer, probe, owner or {})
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
                        upload_limit, confirm, review, told, progress, cancellation, after)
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


def _on_login(receipt: Receipt, node_id: str, run, progress, output, cancellation) -> None:
    """Run a step on the login node to its end, recording how it stands; its
    lines go to `output`, what is said of it to `progress`."""
    receipt.node_submitting(node_id)
    try:
        run(progress=progress, output=output, cancellation=cancellation,
            started=lambda owner: receipt.node_on_login(node_id, login_log(node_id), owner),
            interrupted=partial(receipt.node_cancelled, node_id))
    except StepStopped as stopped:
        receipt.node_cancelled(node_id, stopped.stopped, str(stopped))
        raise
    except HpcError:
        receipt.node_failed(node_id)
        raise
    receipt.node_ran(node_id)


def _submit(plan, manifest_raw, receipt, environment, preparer, uploader, stager,
            filesystem, executor, submitter, transfer, probe, upload_limit, confirm,
            review, progress, output, cancellation=None, after: tuple[str, ...] = ()) -> Receipt:
    skipped: set[str] = set()       # nodes whose work is already done
    try:
        if environment.managed and plan.preflight["interpreter"].get("identity"):
            progress("checking the host's own Python against python_environment.venv.base_python")
        environment.check_identity()
        env_ready = environment.ready()
        if environment.managed:
            progress(f"environment {plan.environment['key'][:12]}: "
                     f"{'ready' if env_ready else 'will be built'}")
        pending_uploads = uploader.pending()
        if pending_uploads and (transfer is None or probe is None):
            raise HpcError("uploads need a file transfer and an owner probe")
        prepare_nodes = [node for node in plan.nodes if node.kind == "prepare"]
        for node in prepare_nodes:
            if preparer.ready(node):
                skipped.add(node.id)
            elif node.location == "login" and not env_ready and \
                    plan.node("setup").location != "login":
                raise HpcError(
                    f"data preparation step {node.id} runs on the login node but the "
                    "environment is built by a job; set build_on: login_node in the host's "
                    "python_environment as well"
                )
        if env_ready and environment.managed:
            skipped.add("setup")

        parent = plan.batch_dir.rsplit("/", 1)[0]
        filesystem.makedirs(parent)
        if not filesystem.mkdir_atomic(plan.batch_dir):
            raise HpcError(f"{plan.batch_dir} already exists; mission directories are never reused")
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
        uploads=[(a.source, a.details["local"], a.details.get("size")) for a in pending_uploads],
        upload_bytes=DataUploader.total_size(pending_uploads),
        upload_limit=upload_limit,
        environment_ready=env_ready,
    )
    try:
        check(cancellation, "submitting")
        accepted = review(plan, summary) and confirm(plan)
        check(cancellation, "submitting")
    except OperationCancelled as stopped:
        receipt.finish(receipts.STAGED, f"not submitted: {stopped}")
        raise
    if not accepted:
        reason = ("upload exceeds confirm_uploads_over and was not confirmed"
                  if summary.over_limit else "declined at confirmation")
        receipt.finish(receipts.STAGED, f"not submitted: {reason}")
        return receipt

    try:
        for artifact in pending_uploads:
            check(cancellation, f"uploading data source '{artifact.source}'")
            size = artifact.details.get("size")
            progress(f"uploading data source '{artifact.source}' "
                     f"({'' if size is None else f'{_size(size)}, '}to {artifact.location})")
            uploader.upload(artifact)
        if environment.managed and not env_ready and plan.node("setup").location == "login":
            progress("building the environment on the login node (this can take several minutes)")
            _on_login(receipt, "setup", environment.build_on_login, progress, output, cancellation)
            skipped.add("setup")
            env_ready = True
        if env_ready:
            progress("preflight: checking the environment against the plan")
            run_preflight(plan, executor)
        for node in prepare_nodes:
            if node.id not in skipped and node.location == "login":
                progress(f"running prepare step {node.id} on the login node")
                _on_login(receipt, node.id, partial(preparer.run_on_login, node), progress, output, cancellation)
                skipped.add(node.id)
        for node_id in skipped:
            if receipt.node(node_id)["status"] == "pending":
                receipt.node_skipped(node_id)
    except HpcError as error:
        receipt.finish(receipts.FAILED, str(error))
        raise

    refs: dict[str, str] = {}
    for node in plan.nodes:
        if node.id in skipped:
            continue
        script = f"{plan.batch_dir}/{script_path(get_scheduler(plan.scheduler), node)}"
        receipt.node_submitting(node.id)
        try:
            # Every job waits for those it runs after: a job whose own
            # dependency was done already (setup skipped) would start first.
            job_ref = submitter.submit(
                node, script, [*after, *(refs[dep] for dep in node.depends_on if dep in refs)])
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
        receipt.node_submitted(node.id, job_ref)
        tasks = f" ({node.task_count} task(s))" if node.kind == "task_set" else ""
        progress(f"submitted {node.id} as job {job_ref}{tasks}")
    receipt.finish(receipts.SUBMITTED)
    return receipt
