"""Slurm's effectful adapters: the submitter (`sbatch`, `scancel`) and the
cluster-side owner probe (`squeue` for jobs; processes only on their own
host). Together with the dialect, the only code that knows Slurm."""

from __future__ import annotations

import re
import subprocess

from naavik.launcher.compile.plan import JobNode
from naavik.launcher.ports import (
    CancelResult,
    ExecResult,
    LiveStates,
    Owner,
    QueuedJob,
    SchedulerUsage,
    SubmissionFailed,
    SubmissionUncertain,
)
from naavik.launcher.ports.remote_probe import RemoteProcessProbe
from naavik.launcher.ports.ssh import TransportError

_JOB_REF = re.compile(r"\A(\d+)(?:;\S+)?\Z")


def reconcile_hint(job_name: str) -> str:
    """How to find a job whose `sbatch` had an uncertain outcome: job names
    are deterministic (`<batch-id>.<node-id>`) for exactly this."""
    return f"squeue --name={job_name}  (or sacct --name={job_name})"


class SlurmSubmitter:
    def __init__(self, executor):
        self.executor = executor

    def submit(self, node: JobNode, script_path: str, dependencies: list[str]) -> str:
        argv = ["sbatch", "--parsable", "--kill-on-invalid-dep=yes"]
        if dependencies:
            argv.append(f"--dependency=afterok:{':'.join(dependencies)}")
        argv.append(script_path)
        try:
            result = self.executor.run(argv)
        except (TransportError, subprocess.TimeoutExpired) as error:
            raise SubmissionUncertain(str(error)) from error
        if result.status != 0:
            raise SubmissionFailed(result.stderr.strip() or f"sbatch exited {result.status}")
        lines = result.stdout.strip().splitlines()
        match = _JOB_REF.match(lines[-1].strip()) if lines else None
        if match is None:
            raise SubmissionUncertain(f"unparseable sbatch output: {result.stdout!r}")
        return match.group(1)

    def cancel(self, job_ref: str) -> CancelResult:
        result = self.executor.run(["scancel", job_ref])
        return CancelResult(result.status == 0, result.stderr.strip() or "cancelled")


class _Completed:
    def __init__(self, result: ExecResult):
        self.returncode, self.stdout, self.stderr = result.status, result.stdout, result.stderr


class RemoteOwnerProbe:
    """`LeaseOwnerProbe` on the cluster: Slurm jobs via `squeue` (any host);
    processes through `RemoteProcessProbe`."""

    def __init__(self, executor):
        self.executor = executor

    def is_alive(self, owner: Owner) -> bool | None:
        from naavik.launcher.remote.runtime import SlurmJobProbe

        if owner.job_ref is not None:
            return SlurmJobProbe(lambda argv: _Completed(self.executor.run(argv))).is_alive(
                owner.as_json())
        return RemoteProcessProbe(self.executor).is_alive(owner)


#: `squeue` fields read: id, state, why it is pending, job name.
QUEUE_FORMAT = "%i|%T|%r|%j"
#: The pending reasons that say nothing about why.
_NO_REASON = {"", "none"}


def _queued(output: str) -> list[QueuedJob]:
    """`squeue --format QUEUE_FORMAT` lines; a field a line lacks is empty."""
    jobs = []
    for line in output.splitlines():
        element, state, reason, name = (line.strip().split("|", 3) + ["", "", ""])[:4]
        if not element:
            continue
        state = state.lower()
        waiting = (f"waiting in the queue: {reason}"
                   if state == "pending" and reason.lower() not in _NO_REASON else None)
        jobs.append(QueuedJob(element, name or None, state, waiting))
    return jobs


def _live(jobs: list[QueuedJob]) -> LiveStates:
    return LiveStates({job.job: job.state for job in jobs},
                      {job.job: job.waiting for job in jobs if job.waiting})


def job_states(executor):
    """Live states of jobs and array elements (`squeue --array`), with why
    pending ones wait; finished jobs are simply absent."""
    def query(job_refs: list[str]) -> LiveStates:
        jobs = []
        for job in job_refs:
            result = executor.run(["squeue", "--noheader", "--array", "--jobs", job,
                                   "--format", QUEUE_FORMAT])
            if result.status != 0:
                if "Invalid job id" in result.stderr:
                    continue
                raise RuntimeError(f"squeue failed: {result.stderr.strip()}")
            jobs += _queued(result.stdout)
        return _live(jobs)
    return query


def _user_queue(executor) -> list[QueuedJob]:
    result = executor.run(["sh", "-c", 'squeue --noheader --array --user "$(id -un)" '
                                       f'--format "{QUEUE_FORMAT}"'])
    if result.status != 0:
        raise RuntimeError(f"squeue failed: {result.stderr.strip()}")
    return _queued(result.stdout)


def user_job_states(executor) -> LiveStates:
    """Live states of all the user's jobs and array elements, in one call,
    with why pending ones wait."""
    return _live(_user_queue(executor))


def usage(executor, settings) -> SchedulerUsage:
    """This user's queued and running jobs, with why pending ones wait; a
    cluster's GPUs are not this user's to list (`gpus` None)."""
    return SchedulerUsage(None, tuple(_user_queue(executor)))

