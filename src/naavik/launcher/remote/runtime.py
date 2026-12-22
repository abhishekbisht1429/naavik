"""Standard-library-only pieces shared by the workstation and the bootstrap.

The bootstrap (B10) runs before any environment exists, so it bundles this
module verbatim; the controller imports the same code (`local.py`), so there
is one implementation. Python 3.8 syntax, standard library only, no imports
from this package. Owners are plain dicts here: {"job_ref": ...} or
{"host": ..., "pid": ..., "start_time": ...}.
"""

import collections
import json
import os
import platform
import shutil
import socket
import subprocess
import sys
import tempfile


def interpreter_identity():
    """This interpreter's identity. Inside a venv, `executable` is the base
    interpreter the venv was made from (resolved), so an environment's
    identity equals that of the site interpreter it was built from."""
    executable = sys.executable
    if sys.prefix != sys.base_prefix:
        executable = getattr(sys, "_base_executable", executable)
    return {
        "implementation": sys.implementation.name,
        "version": platform.python_version(),
        "executable": os.path.realpath(executable),
        "platform": "{}-{}".format(sys.platform, platform.machine()),
    }


class StdlibFilesystem:
    """`RemoteFilesystem` on the local filesystem."""

    def mkdir_atomic(self, path):
        try:
            os.mkdir(path)
        except FileExistsError:
            return False
        return True

    def makedirs(self, path):
        os.makedirs(path, exist_ok=True)

    def rename(self, source, target):
        os.replace(source, target)

    def read(self, path):
        try:
            with open(path, "rb") as handle:
                return handle.read()
        except FileNotFoundError:
            return None

    def write(self, path, data):
        directory = os.path.dirname(path) or "."
        os.makedirs(directory, exist_ok=True)
        descriptor, temporary = tempfile.mkstemp(dir=directory, prefix=".tmp-")
        try:
            with os.fdopen(descriptor, "wb") as handle:
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
        except BaseException:
            if os.path.exists(temporary):
                os.unlink(temporary)
            raise

    def delete(self, path):
        if os.path.isdir(path) and not os.path.islink(path):
            shutil.rmtree(path)
        elif os.path.lexists(path):
            os.unlink(path)

    def exists(self, path):
        return os.path.lexists(path)

    def file_count(self, path):
        """How many files (symbolic links too, not folders) `path` holds:
        1 for a file; None when it does not exist."""
        if not os.path.lexists(path):
            return None
        if os.path.islink(path) or not os.path.isdir(path):
            return 1
        count = 0
        for directory, subdirectories, files in os.walk(path):
            count += len(files)
            # A link to a folder is not followed: it counts as one file, as `find` sees it.
            count += sum(1 for name in subdirectories if os.path.islink(os.path.join(directory, name)))
        return count


def process_start_time(pid):
    """The kernel's start time of `pid` (clock ticks since boot), or None."""
    try:
        with open("/proc/{}/stat".format(pid)) as handle:
            fields = handle.read().rsplit(")", 1)[1].split()
        return fields[19]   # field 22 overall; the 20th after "(comm)"
    except (OSError, IndexError):
        return None


def current_process_owner():
    pid = os.getpid()
    return {"host": socket.gethostname(), "pid": pid,
            "start_time": process_start_time(pid)}


def current_owner(scheduler="slurm"):
    """The owner to record for this process: its scheduler job when it runs
    in one (checkable from any host), else the process itself."""
    variable = JOB_SCHEDULERS[scheduler].job_variable
    job = os.environ.get(variable) if variable else None
    if job:
        return {"job_ref": job}
    return current_process_owner()


def owner_probe(scheduler="slurm"):
    """Liveness of either owner kind, for `scheduler`'s jobs."""
    return OwnerProbeRouter(JOB_SCHEDULERS[scheduler].probe(), ProcessProbe())


class ProcessProbe:
    """Liveness of process owners on this host; None for anything else."""

    def __init__(self, host=None):
        self.host = host or socket.gethostname()

    def is_alive(self, owner):
        if owner.get("job_ref") is not None or owner.get("host") != self.host:
            return None
        pid = owner.get("pid")
        if pid is None:
            return None
        start = process_start_time(pid)
        return start is not None and start == owner.get("start_time")


class SlurmJobProbe:
    """Liveness of Slurm job owners, via `squeue` (any host)."""

    def __init__(self, run=None):
        self._run = run or (lambda argv: subprocess.run(
            argv, capture_output=True, text=True, check=False))

    def is_alive(self, owner):
        job = owner.get("job_ref")
        if job is None:
            return None
        result = self._run(["squeue", "--noheader", "--jobs", str(job), "--format", "%T"])
        if result.returncode != 0:
            if "Invalid job id" in (result.stderr or ""):
                return False
            raise RuntimeError("squeue failed: {}".format((result.stderr or "").strip()))
        return bool(result.stdout.strip())


class OwnerProbeRouter:
    """Routes an owner to the probe for its kind."""

    def __init__(self, job_probe, process_probe):
        self.job_probe = job_probe
        self.process_probe = process_probe

    def is_alive(self, owner):
        if owner.get("job_ref") is not None:
            return self.job_probe.is_alive(owner)
        return self.process_probe.is_alive(owner)


class NoJobProbe:
    """For a scheduler whose jobs cannot be checked from another host (the
    `host` scheduler's runners): its steps are owned by their processes, so
    no owner is ever a job of it."""

    def is_alive(self, owner):
        return None


#: What the host side knows of a scheduler: the variable holding the current
#: job's ID (None: owners are processes), the job-liveness probe, and the
#: commands that release a held job and cancel a job, run on the host by a
#: step that runs outside the scheduler (`(ref, batch_dir) -> argv`), and
#: whether a scheduled prerequisite is still queued or running.
JobScheduler = collections.namedtuple(
    "JobScheduler", ["job_variable", "probe", "release_argv", "cancel_argv", "active"])


def _host_runner(batch_dir, *arguments):
    """The `host` scheduler's runner command, as its batch staged it."""
    return ["python3", os.path.join(batch_dir, "host_runner.py")] + list(arguments)


def _queue_query(argv):
    return subprocess.run(argv, capture_output=True, text=True, check=False, timeout=3)


def _slurm_job_active(ref, batch_dir):
    return SlurmJobProbe(_queue_query).is_alive({"job_ref": ref})


def _host_job_active(ref, batch_dir):
    result = _queue_query(_host_runner(batch_dir, "states", ref))
    if result.returncode != 0:
        raise RuntimeError("reading host jobs failed: {}".format(result.stderr.strip()))
    return ref in json.loads(result.stdout)["states"]


#: The remote side of the scheduler composition point.
JOB_SCHEDULERS = {
    "slurm": JobScheduler("SLURM_JOB_ID", SlurmJobProbe,
                          lambda ref, batch_dir: ["scontrol", "release", ref],
                          lambda ref, batch_dir: ["scancel", ref], _slurm_job_active),
    "host": JobScheduler(None, NoJobProbe,
                         lambda ref, batch_dir: _host_runner(batch_dir, "release", ref),
                         lambda ref, batch_dir: _host_runner(batch_dir, "cancel", ref), _host_job_active),
}


def job_is_active(scheduler, ref, batch_dir):
    """Whether a scheduled prerequisite is queued or running."""
    return JOB_SCHEDULERS[scheduler].active(ref, batch_dir)


def control_job(scheduler, action, ref, batch_dir):
    """Release (`action` "release") or cancel ("cancel") job `ref` of
    `scheduler` from the host: (ok, what the command said)."""
    entry = JOB_SCHEDULERS[scheduler]
    argv = (entry.release_argv if action == "release" else entry.cancel_argv)(ref, batch_dir)
    try:
        result = subprocess.run(argv, capture_output=True, text=True, check=False)
    except OSError as error:
        return False, "{}: {}".format(argv[0], error)
    said = (result.stdout.strip() or result.stderr.strip())
    # The host runner says "not running" with exit 0 for a job that is gone.
    ok = result.returncode == 0 and said != "not running"
    return ok, said or ("released" if action == "release" else "cancelled")
