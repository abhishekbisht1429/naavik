"""The `host` scheduler's runner: what Slurm does, for one job, on a machine
without a scheduler (building block of the `host` scheduler).

Standard library only, Python 3.8 syntax: the launcher bundles it with
`runtime` and `lease` into `host_runner.py` in the batch directory, run by
the target's `python3`. Imports from this package must stay on single lines;
the bundler removes them.

One runner process per job node, started detached by the submitter:

    python3 host_runner.py run SCRIPT [--held] [--after REF ...]

It reads the job's `#TFHOST key=value` lines from SCRIPT; `--held`, waits
until it is released (`release REF`: a file beside its job file, like a
cancel request); waits for the jobs it depends on, then runs the script once per element (a task set's tasks,
or once for setup/prepare), at most `max-parallel` at a time, each with its
share of the GPU pool. An element gets USR1 `signal-lead` seconds before its
walltime (the task wrapper turns that into a cooperative stop) and SIGKILL
at the walltime; without a walltime it runs until it ends. CPUs and memory
are not limited.

The GPU pool (`gpu-pool`) is `all` or a list of indices; `gpu-limit` caps
the GPUs held at once by all of this user's runners on the host (default:
the pool's size). Which GPUs an element gets is decided when it starts:
free ones of the pool, skipping those held by other runners and, with
`busy-gpus=wait`, those someone else is using. While an element waits, the
job file says why (`waiting`); a request the pool can never satisfy fails
the job at once, with the reason in each element's log.
The job's state is a JSON file, rewritten on every change:

    <state dir>/jobs/<ref>.json

where the state directory is per user and per host (like the scheduler's own
queue): `$XDG_STATE_HOME/naavik/host/<hostname>` (or, where only that exists,
`training-framework/host/...`, its earlier name: jobs started before the
rename are read in either). The job's
reference is `h<pid>.<start time>` of the runner, checkable on this host.

`python3 host_runner.py states [REF ...]` prints the live states (JSON),
`python3 host_runner.py release REF` lets a held runner go on, and
`python3 host_runner.py cancel REF [INDEX ...]` asks a runner to stop.
While an element waits, the job file says why in words (`waiting`) and as
one of `naavik.launcher.ports.WAITING_FOR` (`waiting_for`).
"""

import fcntl
import json
import os
import signal
import socket
import subprocess
import sys
import time

from naavik.launcher.remote.runtime import StdlibFilesystem, process_start_time
from naavik.launcher.remote.lease import LOCK_SUFFIX, Lease

POLL = 0.5
DIRECTIVE = "#TFHOST "
#: Element states. Final ones are dropped from the live view, like jobs that
#: left a scheduler's queue.
PENDING, RUNNING = "pending", "running"
COMPLETED, FAILED, TIMEOUT, CANCELLED = "completed", "failed", "timeout", "cancelled"
FINAL = (COMPLETED, FAILED, TIMEOUT, CANCELLED)
#: Beside a held job's file: it may go on (`release`).
RELEASE_SUFFIX = ".release"


#: The state directory's name, then its earlier one (standard library only:
#: this runs on the host, without naavik; `naavik.paths` keeps the same rule).
STATE_NAMES = ("naavik", "training-framework")


def state_dirs():
    """Every place a runner's state may be, current name first."""
    base = os.environ.get("XDG_STATE_HOME") or os.path.join(
        os.path.expanduser("~"), ".local", "state")
    return [os.path.join(base, name, "host", socket.gethostname()) for name in STATE_NAMES]


def state_dir():
    """Where a new runner keeps its state: under `naavik`, or under the
    earlier name when only that one exists on this host."""
    current, earlier = (os.path.dirname(os.path.dirname(path)) for path in state_dirs())
    if os.path.isdir(earlier) and not os.path.exists(current):
        return state_dirs()[1]
    return state_dirs()[0]


def job_dir(ref):
    """The state directory holding runner `ref`'s job file (where its
    runner reads a cancel request), else where a new runner writes."""
    for directory in state_dirs():
        if os.path.exists(_job_file(directory, ref)):
            return directory
    return state_dir()


def job_ref(pid):
    start = process_start_time(pid)
    return None if start is None else "h{}.{}".format(pid, start)


def parse_ref(ref):
    """(pid, start time) of a reference `h<pid>.<start>`, or None."""
    if not ref.startswith("h") or "." not in ref:
        return None
    pid, _, start = ref[1:].partition(".")
    return (int(pid), start) if pid.isdigit() else None


def ref_alive(ref):
    parsed = parse_ref(ref)
    return parsed is not None and process_start_time(parsed[0]) == parsed[1]


def read_directives(script):
    values = {}
    with open(script) as handle:
        for line in handle:
            if line.startswith(DIRECTIVE):
                key, _, value = line[len(DIRECTIVE):].rstrip("\n").partition("=")
                values[key] = value
    return values


def _job_file(directory, ref):
    return os.path.join(directory, "jobs", ref + ".json")


def read_job(directory, ref):
    data = StdlibFilesystem().read(_job_file(directory, ref))
    return json.loads(data.decode()) if data else None


# GPUs ----------------------------------------------------------------------


def _nvidia_smi(query):
    result = subprocess.run(["nvidia-smi", "--query-" + query, "--format=csv,noheader"],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            universal_newlines=True, check=False)
    if result.returncode != 0:
        raise RuntimeError("nvidia-smi failed: " + result.stderr.strip())
    return [line.strip() for line in result.stdout.splitlines() if line.strip()]


def gpu_indices():
    """{UUID: nvidia-smi index} of every GPU of the machine."""
    found = {}
    for line in _nvidia_smi("gpu=index,uuid"):
        index, _, uuid = line.partition(",")
        found[uuid.strip()] = int(index)
    return found


def gpu_uuids(pool):
    """The UUIDs of the pool's GPUs (nvidia-smi indices), in pool order;
    `pool` None: every GPU of the machine, in index order."""
    by_index = {index: uuid for uuid, index in gpu_indices().items()}
    if pool is None:
        return [by_index[index] for index in sorted(by_index)]
    missing = [index for index in pool if index not in by_index]
    if missing:
        raise RuntimeError("GPU(s) {} of the pool do not exist here (have {})".format(
            missing, sorted(by_index)))
    return [by_index[index] for index in pool]


#: Memory in use (MiB) from which a GPU counts as busy: above what an idle
#: GPU shows, far below what any training process holds.
BUSY_MEMORY_MIB = 256


def busy_uuids():
    """GPUs someone else is using: any compute process `nvidia-smi` lists, or
    memory in use. Inside a container other containers' processes are not
    listed, but the memory they hold is."""
    busy = {line.split(",")[0].strip() for line in _nvidia_smi("compute-apps=gpu_uuid")}
    for line in _nvidia_smi("gpu=uuid,memory.used"):
        uuid, _, used = line.partition(",")
        amount = used.strip().split(" ")[0]
        if amount.isdigit() and int(amount) >= BUSY_MEMORY_MIB:
            busy.add(uuid.strip())
    return busy


SLOT_PREFIX = "gpu-"


class Slots:
    """Host-wide GPU slots: one lease per GPU, held by the runner using it,
    so jobs of every batch on this host share the pool without overlap; and
    at most `limit` held at once by all of this user's runners, counted
    under one lock so two runners never both take the last ones."""

    def __init__(self, directory, uuids, wait_busy, owner, limit=None, indices=None):
        self.directory = directory
        self.uuids = uuids
        self.wait_busy = wait_busy
        self.owner = owner
        #: The most GPUs held at once (never more than the pool has).
        self.limit = len(uuids) if limit is None else min(limit, len(uuids))
        self.index_of = indices or {}
        self.held = {}
        #: Why the last `take` returned None (for the job file).
        self.reason = None

    def take(self, count, element=None):
        """`count` free GPUs (their leases now held, each saying it is for
        `element`), or None (`reason` says why)."""
        if count == 0:
            return []
        with self._locked():
            busy = busy_uuids() if self.wait_busy else set()
            held = self._held_by_runners() | set(self.held)
            free = [uuid for uuid in self.uuids if uuid not in busy and uuid not in held]
            if len(held) + count > self.limit or len(free) < count:
                self.reason = self._why(count, free, held, busy)
                return None
            taken = []
            for uuid in free:
                if len(taken) == count:
                    break
                owner = self.owner if element is None else dict(self.owner, element=element)
                lease = Lease(StdlibFilesystem(), _ProcessOwners(),
                              os.path.join(self.directory, "slots", SLOT_PREFIX + uuid), owner)
                if lease.try_acquire():
                    self.held[uuid] = lease
                    taken.append(uuid)
            if len(taken) < count:
                self.give_back(taken)
                self.reason = self._why(count, [], held, busy)
                return None
        self.reason = None
        return taken

    def _locked(self):
        """The lock every runner of this user takes to count and take slots."""
        path = os.path.join(self.directory, "slots", "take.lock")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        return _FileLock(path)

    def _held_by_runners(self):
        """UUIDs of the GPUs whose lease a live runner holds (this one too)."""
        held = set()
        try:
            names = os.listdir(os.path.join(self.directory, "slots"))
        except FileNotFoundError:
            return held
        for name in names:
            if not (name.startswith(SLOT_PREFIX) and name.endswith(LOCK_SUFFIX)):
                continue
            data = StdlibFilesystem().read(
                os.path.join(self.directory, "slots", name, "owner.json"))
            if data is None:
                continue            # being created: counted by its own runner's lock
            if _ProcessOwners().is_alive(json.loads(data.decode())):
                held.add(name[len(SLOT_PREFIX):-len(LOCK_SUFFIX)])
        return held

    def _why(self, count, free, held, busy):
        room = max(self.limit - len(held), 0)
        parts = ["limit {}".format(self.limit)]
        if held:
            parts.append("{} held by your experiments".format(len(held)))
        outside = sorted(self.index_of.get(uuid, uuid) for uuid in busy if uuid in self.uuids
                         and uuid not in held)
        if outside:
            parts.append("GPU(s) {} busy outside naavik".format(
                ", ".join(str(index) for index in outside)))
        return "waiting for GPUs: needs {}; {} free now ({})".format(
            count, min(len(free), room), "; ".join(parts))

    def give_back(self, uuids):
        for uuid in uuids:
            lease = self.held.pop(uuid, None)
            if lease is not None:
                lease.release()


class _FileLock:
    """An exclusive `flock` on a file, held for a `with` block."""

    def __init__(self, path):
        self.path = path
        self.handle = None

    def __enter__(self):
        self.handle = open(self.path, "a")
        fcntl.flock(self.handle, fcntl.LOCK_EX)
        return self

    def __exit__(self, *exc):
        fcntl.flock(self.handle, fcntl.LOCK_UN)
        self.handle.close()
        return False


class _ProcessOwners:
    """Slot owners are runners on this host."""

    def is_alive(self, owner):
        start = process_start_time(owner.get("pid"))
        return start is not None and start == owner.get("start_time")


# The runner ------------------------------------------------------------------


class Runner:
    def __init__(self, script, after, directory=None, held=False):
        self.script = script
        self.after = list(after)
        self.held = held
        self.directory = directory or state_dir()
        self.ref = job_ref(os.getpid())
        self.directives = read_directives(script)
        d = self.directives
        self.elements = [int(item) for item in d["elements"].split(",")]
        self.max_parallel = int(d.get("max-parallel") or 0) or len(self.elements)
        #: GPUs per element; None: the whole pool (`all`), counted when it starts.
        self.gpus = None if d.get("gpus") == "all" else int(d.get("gpus", "0"))
        #: Of the whole pool, the fewest it can do with.
        self.min_gpus = int(d.get("min-gpus") or 0)
        self.walltime = int(d["walltime"]) if d.get("walltime") else None
        self.lead = int(d["signal-lead"]) if d.get("signal-lead") else None
        pool = d.get("gpu-pool", "")
        #: The pool's indices, or None for every GPU of the machine (`all`).
        self.pool = None if pool == "all" else [int(item) for item in pool.split(",") if item]
        #: The most GPUs held at once by this user's runners (None: the pool's size).
        self.gpu_limit = int(d["gpu-limit"]) if d.get("gpu-limit") else None
        self.state = {
            "ref": self.ref, "job_name": d["job-name"], "script": script,
            "after": self.after, "elements": {str(i): PENDING for i in self.elements},
            "exit": {}, "final": False, "error": None, "held": held,
            # element -> why it has not started yet (words; one of WAITING_FOR)
            "waiting": {}, "waiting_for": {},
        }
        self.running = {}        # index -> (process, gpus, started, signalled)
        self.stopping = None     # when a cancel of the whole job arrived
        self.slots = None

    # State --------------------------------------------------------------

    def save(self):
        StdlibFilesystem().write(_job_file(self.directory, self.ref),
                                 json.dumps(self.state, sort_keys=True).encode())

    def set(self, index, value, exit_status=None):
        self.state["elements"][str(index)] = value
        if exit_status is not None:
            self.state["exit"][str(index)] = exit_status
        self.save()

    def set_waiting(self, reasons, waiting_for=None):
        """Why the elements not started yet wait ({index: reason}), and
        what for (one of `WAITING_FOR`, the same for all of them)."""
        reasons = {str(index): reason for index, reason in reasons.items() if reason}
        kinds = {index: waiting_for for index in reasons} if waiting_for else {}
        if reasons != self.state["waiting"] or kinds != self.state["waiting_for"]:
            self.state["waiting"], self.state["waiting_for"] = reasons, kinds
            self.save()

    def finish(self, error=None):
        for index, value in self.state["elements"].items():
            if value not in FINAL:
                self.state["elements"][index] = CANCELLED
        self.state["final"], self.state["error"] = True, error
        self.state["waiting"], self.state["waiting_for"] = {}, {}
        self.save()

    def fail(self, message):
        """Fail every element without running it, the reason in its log
        (where `naavik logs` and `naavik run` show it)."""
        for index in self.elements:
            path = self.directives["log"].format(job=self.ref, index=index)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "a") as log:
                log.write("[host runner] {}\n".format(message))
            self.state["elements"][str(index)] = FAILED
        self.finish(message)

    # Steps ----------------------------------------------------------------

    def released(self):
        """A held job: wait until it is released; False when it is
        cancelled first."""
        if not self.held:
            return True
        self.set_waiting({index: "held until released" for index in self.elements}, "held")
        while not os.path.exists(_job_file(self.directory, self.ref) + RELEASE_SUFFIX):
            if self.stopping is not None:
                return False
            time.sleep(POLL)
        self.state["held"] = False
        self.save()
        return True

    def dependencies_ok(self):
        """Wait for every job this one runs after; False when one did not
        complete entirely (this job is then cancelled, like Slurm's
        `--kill-on-invalid-dep`)."""
        for ref in self.after:
            self.set_waiting({index: "waiting for job {} to finish first".format(ref)
                              for index in self.elements}, "dependency")
            while True:
                if self.stopping is not None:
                    return False
                data = read_job(self.directory, ref)
                if data and data.get("final"):
                    if any(value != COMPLETED for value in data["elements"].values()):
                        return False
                    break
                if not ref_alive(ref):
                    return False              # died without finishing
                time.sleep(POLL)
        return True

    def cancel_requests(self):
        path = _job_file(self.directory, self.ref) + ".cancel"
        data = StdlibFilesystem().read(path)
        return {int(item) for item in data.decode().split()} if data else set()

    def start(self, index, uuids):
        directory = os.path.dirname(self.directives["log"].format(job=self.ref, index=index))
        os.makedirs(directory, exist_ok=True)
        log = open(self.directives["log"].format(job=self.ref, index=index), "ab")
        env = dict(os.environ, TF_HOST_TASK_INDEX=str(index), TF_HOST_JOB=self.ref)
        # Only its own GPUs: none at all for an element that asked for none.
        env["CUDA_VISIBLE_DEVICES"] = ",".join(uuids or [])
        process = subprocess.Popen(["bash", self.script], stdin=subprocess.DEVNULL,
                                   stdout=log, stderr=subprocess.STDOUT, env=env,
                                   cwd=self.directives.get("chdir") or None,
                                   start_new_session=True)
        log.close()
        self.running[index] = (process, uuids or [], time.time(), False)
        self.set(index, RUNNING)

    def stop(self, index, kill=False):
        process = self.running[index][0]
        try:
            if kill:
                os.killpg(process.pid, signal.SIGKILL)
            else:
                process.send_signal(signal.SIGUSR1)   # the wrapper's advance signal
        except (ProcessLookupError, PermissionError):
            pass

    def cancel(self):
        """SIGTERM: stop the whole job, cooperatively first (USR1), killing
        what is still running after the signal lead."""
        if self.stopping is None:
            self.stopping = time.time()
            for index in list(self.running):
                self.stop(index)

    def run(self):
        self.save()
        if not self.released():
            self.finish("cancelled while held")
            return 1
        if not self.dependencies_ok():
            self.finish("a job it runs after did not complete")
            return 1
        self.set_waiting({})
        try:
            wanted = self.gpus is None or self.gpus > 0
            uuids = gpu_uuids(self.pool) if wanted and self.pool != [] else []
            indices = gpu_indices() if wanted and self.pool != [] else {}
        except (OSError, RuntimeError) as error:
            # No nvidia-smi: the whole pool of a machine without GPUs is none
            # (one that is listed must exist).
            if self.gpus is not None or self.pool:
                self.finish("cannot use the GPU pool: {}".format(error))
                return 1
            uuids, indices = [], {}
        self.slots = Slots(self.directory, uuids,
                           self.directives.get("busy-gpus", "wait") == "wait",
                           {"host": socket.gethostname(), "pid": os.getpid(),
                            "start_time": process_start_time(os.getpid())},
                           limit=self.gpu_limit, indices=indices)
        if self.gpus is None:
            self.gpus = max(self.slots.limit, self.min_gpus)
        if self.gpus > self.slots.limit:
            if self.pool is not None:
                written = "[{}]".format(", ".join(str(index) for index in self.pool))
            else:
                written = "all" if self.gpu_limit is None else str(self.gpu_limit)
            self.fail("requests {} GPU(s) per experiment, but at most {} may be in use at "
                      "once on this host (scheduler.builtin.gpus: {}; the machine has {})".format(
                          self.gpus, self.slots.limit, written, len(indices)))
            return 1
        waiting = list(self.elements)
        try:
            while waiting or self.running:
                cancelled = self.cancel_requests()
                for index in [i for i in waiting if i in cancelled]:
                    waiting.remove(index)
                    self.set(index, CANCELLED)
                for index in [i for i in self.running if i in cancelled]:
                    self.stop(index)
                if self.stopping is not None:
                    for index in waiting:
                        self.set(index, CANCELLED)
                    waiting = []
                    if time.time() - self.stopping >= (self.lead or 0):
                        for index in list(self.running):
                            self.stop(index, kill=True)
                reason = kind = None
                while waiting and len(self.running) < self.max_parallel:
                    uuids = self.slots.take(self.gpus, waiting[0]) if self.gpus else None
                    if self.gpus and uuids is None:
                        reason, kind = self.slots.reason, "gpus"    # no free GPU yet
                        break
                    self.start(waiting.pop(0), uuids)
                if waiting and reason is None:
                    reason, kind = ("waiting: at most {} experiment(s) of this job run at "
                                    "once".format(self.max_parallel)), "limit"
                self.set_waiting({index: reason for index in waiting}, kind)
                self.watch()
                time.sleep(POLL)
        finally:
            for index in list(self.running):
                self.stop(index, kill=True)
            self.slots.give_back(list(self.slots.held))
        self.finish()
        return 0

    def watch(self):
        now = time.time()
        for index, (process, uuids, started, signalled) in list(self.running.items()):
            status = process.poll()
            if status is not None:
                del self.running[index]
                self.slots.give_back(uuids)
                timed_out = self.walltime is not None and now - started >= self.walltime
                if status == 0:
                    value = COMPLETED
                elif timed_out:
                    value = TIMEOUT
                elif self.stopping is not None or index in self.cancel_requests():
                    value = CANCELLED
                else:
                    value = FAILED
                self.set(index, value, status)
                continue
            if self.walltime is None:
                continue
            if now - started >= self.walltime:
                self.stop(index, kill=True)
            elif (not signalled and self.lead is not None
                  and now - started >= self.walltime - self.lead):
                self.stop(index)
                self.running[index] = (process, uuids, started, True)


# Commands ------------------------------------------------------------------------


def live_states(refs=None):
    """{ref: state, ref_index: state} of the non-final elements of live
    runners (all of them, or `refs`): what is still queued or running."""
    found = {}
    for state in reversed(state_dirs()):         # the current name wins a clash
        try:
            for name in os.listdir(os.path.join(state, "jobs")):
                if name.endswith(".json"):
                    found[name[:-len(".json")]] = state
        except FileNotFoundError:
            continue
    wanted = None if refs is None else set(refs)
    states = {}
    # A runner just started writes its job file only once it has started up;
    # until then a job asked for by ref whose runner is alive is starting,
    # not gone (one that died before writing it stays absent).
    for ref in sorted((wanted or set()) - set(found)):
        if ref_alive(ref):
            states[ref] = PENDING
    for ref in sorted(found):
        if wanted is not None and ref not in wanted:
            continue
        data = read_job(found[ref], ref)
        if not data or data.get("final") or not ref_alive(ref):
            continue
        values = [value for value in data["elements"].values() if value not in FINAL]
        if not values:
            continue
        states[ref] = RUNNING if RUNNING in values else PENDING
        for index, value in data["elements"].items():
            if value not in FINAL:
                states["{}_{}".format(ref, index)] = value
    return states


def ended_reasons(refs):
    """{ref: why it ran nothing} of the finished jobs among `refs` that say."""
    found = {}
    for ref in refs:
        data = read_job(job_dir(ref), ref) or {}
        if data.get("final") and data.get("error"):
            found[ref] = data["error"]
    return found


def live_waiting(refs=None):
    """({ref_index: why it waits}, {ref_index: one of WAITING_FOR}) of the
    pending elements of live runners that say. Jobs written before runners
    recorded it say nothing; those written before `waiting_for` say `other`."""
    states = live_states(refs)
    details, kinds = {}, {}
    for ref in {key.split("_", 1)[0] for key in states}:
        data = read_job(job_dir(ref), ref) or {}
        recorded = data.get("waiting_for") or {}
        for index, reason in (data.get("waiting") or {}).items():
            key = "{}_{}".format(ref, index)
            if reason and states.get(key) == PENDING:
                details[key] = reason
                kinds[key] = recorded.get(index) or "other"
    return details, kinds


def _memory_mib(text):
    """The MiB of an `nvidia-smi` memory field (`1234 MiB`), or None."""
    amount = text.strip().split(" ")[0]
    return int(amount) if amount.isdigit() else None


def gpu_holders():
    """{UUID: {"ref", "element"}} of the GPUs a live runner of this user
    holds; `element` is None in a lease taken before runners recorded it."""
    holders = {}
    for state in reversed(state_dirs()):         # the current name wins a clash
        slots = os.path.join(state, "slots")
        try:
            names = os.listdir(slots)
        except FileNotFoundError:
            continue
        for name in names:
            if not (name.startswith(SLOT_PREFIX) and name.endswith(LOCK_SUFFIX)):
                continue
            data = StdlibFilesystem().read(os.path.join(slots, name, "owner.json"))
            owner = json.loads(data.decode()) if data else None
            if owner is None or not _ProcessOwners().is_alive(owner):
                continue
            holders[name[len(SLOT_PREFIX):-len(LOCK_SUFFIX)]] = {
                "ref": "h{}.{}".format(owner["pid"], owner["start_time"]),
                "element": owner.get("element")}
    return holders


def usage():
    """What this host's GPUs and this user's runners are doing now: each GPU
    (`nvidia-smi` index, UUID, memory used and total in MiB, busy as a
    runner sees it, the live runner and element holding it), and each live
    runner (its job name, element states, why elements wait, and the GPUs
    each element asked for). Without `nvidia-smi`: no GPUs and `gpu_problem`
    saying why."""
    gpus, problem = [], None
    try:
        busy = busy_uuids()
        memory = {}
        for line in _nvidia_smi("gpu=index,uuid,memory.used,memory.total"):
            index, uuid, used, total = (part.strip() for part in line.split(","))
            memory[uuid] = (int(index), _memory_mib(used), _memory_mib(total))
        holders = gpu_holders()
        for uuid, (index, used, total) in sorted(memory.items(), key=lambda item: item[1][0]):
            gpus.append({"index": index, "uuid": uuid, "memory_used_mib": used,
                         "memory_total_mib": total, "busy": uuid in busy,
                         "held_by": holders.get(uuid)})
    except (OSError, RuntimeError, ValueError) as error:
        problem = str(error)
    runners = []
    states = live_states()
    details, kinds = live_waiting()
    for ref in sorted(key for key in states if "_" not in key):
        data = read_job(job_dir(ref), ref) or {}
        try:
            directives = read_directives(data["script"]) if data.get("script") else {}
        except OSError:            # its script removed with its batch: GPUs unknown
            directives = {}
        elements = {key.split("_", 1)[1]: value for key, value in states.items()
                    if key.startswith(ref + "_")}
        runners.append({
            "ref": ref, "job_name": data.get("job_name"), "elements": elements,
            "waiting": {key.split("_", 1)[1]: reason for key, reason in details.items()
                        if key.startswith(ref + "_")},
            "waiting_for": {key.split("_", 1)[1]: kind for key, kind in kinds.items()
                            if key.startswith(ref + "_")},
            # None: not said, or the whole pool.
            "gpus": int(directives["gpus"]) if (directives.get("gpus") or "").isdigit() else None,
        })
    return {"host": socket.gethostname(), "gpus": gpus, "gpu_problem": problem,
            "runners": runners}


def request_release(ref):
    """Let a held runner go on (its dependencies are still waited for)."""
    if not ref_alive(ref):
        return "not running"
    StdlibFilesystem().write(_job_file(job_dir(ref), ref) + RELEASE_SUFFIX, b"")
    return "released"


def request_cancel(ref, indices):
    """Ask a runner to stop: everything (SIGTERM), or only `indices`."""
    if not ref_alive(ref):
        return "not running"
    if indices:
        path = _job_file(job_dir(ref), ref) + ".cancel"
        existing = StdlibFilesystem().read(path)
        known = existing.decode().split() if existing else []
        StdlibFilesystem().write(path, " ".join(known + [str(i) for i in indices]).encode())
        return "cancelling {} element(s)".format(len(indices))
    os.kill(parse_ref(ref)[0], signal.SIGTERM)
    return "cancelling"


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    command = argv.pop(0) if argv else ""
    if command == "run":
        script, options, after = argv[0], argv[1:], []
        if "--after" in options:
            after = options[options.index("--after") + 1:]
            options = options[:options.index("--after")]
        runner = Runner(script, after, held="--held" in options)
        signal.signal(signal.SIGTERM, lambda signum, frame: runner.cancel())
        return runner.run()
    if command == "states":
        # The launcher passes this program itself (`python3 -c`), so it reads
        # the shape it prints, whatever runner wrote the job files.
        details, kinds = live_waiting(argv or None)
        print(json.dumps({"states": live_states(argv or None), "details": details,
                          "waiting_for": kinds, "ended": ended_reasons(argv)}, sort_keys=True))
        return 0
    if command == "release":
        print(request_release(argv[0]))
        return 0
    if command == "cancel":
        print(request_cancel(argv[0], [int(i) for i in argv[1:]]))
        return 0
    if command == "usage":
        # Read as `states` is: the launcher passes this program itself.
        print(json.dumps(usage(), sort_keys=True))
        return 0
    sys.stderr.write("usage: host_runner.py run SCRIPT [--held] [--after REF ...] | states [REF ...] | "
                     "release REF | cancel REF [INDEX ...] | usage\n")
    return 2
