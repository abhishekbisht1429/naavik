"""Outbound ports: the only ways the HPC layer touches the outside world.

Each is narrow and takes argument vectors and paths, never shell strings, so
none can become a generic shell escape hatch. Every implementation of a port
passes that port's contract suite (`src/tests/hpc/test_contract_*.py`).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from naavik.launcher.errors import HpcError
from naavik.launcher.compile.plan import ExecutionContext, JobNode


@dataclass(frozen=True)
class ExecResult:
    status: int
    stdout: str
    stderr: str


class RemoteExecutor(Protocol):
    def run(self, argv: list[str], context: ExecutionContext | None = None,
            timeout: float | None = None) -> ExecResult: ...

    def stream(self, argv: list[str]) -> int:
        """Run with the output going straight to this process's; the exit status."""


@dataclass(frozen=True)
class Stat:
    size: int
    is_dir: bool


class RemoteFilesystem(Protocol):
    def mkdir_atomic(self, path: str) -> bool:
        """Create `path` (parents must exist); False if it already exists."""

    def makedirs(self, path: str) -> None: ...

    def rename(self, source: str, target: str) -> None:
        """Atomic replace of `target`."""

    def read(self, path: str) -> bytes | None: ...

    def write(self, path: str, data: bytes) -> None:
        """Atomic: a temporary file renamed over `path`."""

    def delete(self, path: str) -> None:
        """Remove a file or directory tree; missing is not an error."""

    def exists(self, path: str) -> bool: ...

    def file_count(self, path: str) -> int | None:
        """How many files (links too, not folders) `path` holds: 1 for a
        file; None when it does not exist."""

    def stat(self, path: str) -> Stat | None: ...

    def byte_source(self, path: str):
        """`path`'s bytes as a `naavik.events.ByteSource`, so the event and
        output stores read it where it is."""

    def byte_source_batch(self):
        """A `naavik.events.ByteSourceBatch` of files here: several files
        read together (one round trip on another machine), so a reader
        following many files polls once, not once per file."""


@dataclass(frozen=True)
class FetchSummary:
    files: int            # files listed
    fetched: int          # files copied this time (the rest were already here)
    bytes: int            # bytes copied this time


@dataclass(frozen=True)
class TransferProgress:
    """How far a copy to the host is (or, `download`, one from the host to
    this machine), as the transfer counts it."""
    destination: str
    bytes_in_place: int           # of the source, at the destination (sent now or there already)
    size: int | None              # the source's size, when the caller knows it
    bytes_per_second: float | None
    elapsed_seconds: float
    finished: bool = False
    #: Nothing counted yet: rsync is still listing the source and checking
    #: which files the host has already (a resumed upload of many files: minutes).
    checking: bool = False
    #: A copy from the host to this machine (`FileTransfer.fetch`): its
    #: `destination` is the folder here.
    download: bool = False


class FileTransfer(Protocol):
    def sync(self, local: str, remote: str, *, size: int | None = None) -> int:
        """Resumable one-way copy of `local` to `remote`; returns the bytes
        transferred. `size` (of `local`, when known) lets a transfer that
        tells its progress say how far it is of the whole."""

    def fetch(self, remote_root: str, paths: list[str], local_root: str, *,
              size: int | None = None) -> FetchSummary:
        """Resumable copy of `paths` (relative to `remote_root`) from the
        cluster into the same relative paths under `local_root`; files
        already here with the same size and modification time are skipped.
        `size` (of all of `paths`, when known) lets a transfer that tells its
        progress say how far it is of the whole."""


class SubmissionFailed(HpcError):
    """The scheduler definitely refused the job (nothing was submitted)."""


class SubmissionUncertain(HpcError):
    """The outcome is unknown (e.g. a lost connection): the job may exist."""


@dataclass(frozen=True)
class CancelResult:
    ok: bool
    detail: str


@dataclass(frozen=True)
class ReleaseResult:
    """How releasing a held job went (`SchedulerSubmitter.release`)."""

    ok: bool
    detail: str


#: Why a queued job or element has not started, in the same terms for every
#: scheduler (`LiveStates.waiting_for`, `QueuedJob.waiting_for`); the
#: scheduler's own words stay in the detail. Its turn has not come
#: (`priority`); not enough is free (`resources`); a job it runs after has
#: not finished (`dependency`); submitted held until released (`held`); no
#: free GPU of the pool (`gpus`); a limit on how many run at once (`limit`);
#: anything else (`other`).
WAITING_FOR = ("priority", "resources", "dependency", "held", "gpus", "limit", "other")


def check_waiting_for(value: str | None) -> str | None:
    """`value`, refused unless one of `WAITING_FOR` (None stays None)."""
    if value is not None and value not in WAITING_FOR:
        raise ValueError(f"waiting_for is one of {WAITING_FOR}; got {value!r}")
    return value


@dataclass(frozen=True)
class GpuState:
    """One GPU of a host as its scheduler sees it now."""

    #: `nvidia-smi`'s index.
    index: int
    uuid: str
    memory_used_mib: int | None
    memory_total_mib: int | None
    #: In use by any process (`nvidia-smi` lists one, or its memory is).
    busy: bool
    #: Experiments may use it (the host's GPU pool).
    in_pool: bool
    #: The job element holding it (`<job>_<index>`), the job alone when its
    #: lease does not say the element, or None.
    held_by: str | None


@dataclass(frozen=True)
class QueuedJob:
    """One of this user's jobs or job elements still queued or running."""

    job: str
    #: The scheduler's job name (`<mission>.<node>`), when known.
    name: str | None
    state: str
    #: Why it has not started, when the scheduler says.
    waiting: str | None = None
    #: GPUs it asked for, when known.
    gpus: int | None = None
    #: Why it waits, one of `WAITING_FOR` (None: it does not wait, or the
    #: scheduler does not say).
    waiting_for: str | None = None

    def __post_init__(self):
        check_waiting_for(self.waiting_for)


@dataclass(frozen=True)
class SchedulerUsage:
    """What a host's scheduler is doing now: its GPUs (None: it does not
    list them; `gpu_problem` says why when it could not), and this user's
    queued and running jobs; the GPUs experiments may use (`gpu_pool`, None:
    any) and how many at once (`gpu_limit`, None: as many as there are)."""

    gpus: tuple[GpuState, ...] | None
    jobs: tuple[QueuedJob, ...]
    gpu_problem: str | None = None
    gpu_pool: tuple[int, ...] | None = None
    gpu_limit: int | None = None


class LiveStates(dict):
    """A scheduler's live states, `{job or element id: state}`, and why
    some pending ones wait (`details`: `{id: reason}`; empty when the
    scheduler does not say). A plain mapping to everything that reads only
    the states. `ended`: why finished jobs ran nothing (`{job: reason}`),
    when the scheduler keeps that. `waiting_for`: `{id: one of WAITING_FOR}`
    of the pending ones whose reason is known."""

    def __init__(self, states=(), details=None, ended=None, waiting_for=None):
        super().__init__(states)
        self.ended: dict[str, str] = dict(ended or {})
        self.details: dict[str, str] = dict(details or {})
        self.waiting_for: dict[str, str] = {
            key: check_waiting_for(value) for key, value in (waiting_for or {}).items()}


class SchedulerSubmitter(Protocol):
    def submit(self, node: JobNode, script_path: str,
               dependencies: list[str], *, held: bool = False) -> str:
        """Submit one staged node script after `dependencies` (job
        references); return its job reference, or raise SubmissionFailed /
        SubmissionUncertain. `held`: it does not start, even once its
        dependencies are done, until it is `release`d (a job after a step
        that runs outside the scheduler, which releases or cancels it)."""

    def release(self, job_ref: str) -> ReleaseResult:
        """Let a job submitted `held` start once its dependencies are done."""

    def cancel(self, job_ref: str) -> CancelResult: ...


@dataclass(frozen=True)
class Owner:
    """Who holds a lease: a scheduler job, or a process on a host."""

    job_ref: str | None = None
    host: str | None = None
    pid: int | None = None
    start_time: str | None = None

    def as_json(self) -> dict:
        return {key: value for key, value in self.__dict__.items() if value is not None}


class LeaseOwnerProbe(Protocol):
    def is_alive(self, owner: Owner) -> bool | None:
        """True or False, or None when this probe cannot tell (e.g. a process
        owner on another host)."""
