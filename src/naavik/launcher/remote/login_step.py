"""Runs a step (the environment build, a data preparation) on the login node,
detached from the connection that started it: its output goes to a log file
and how it stands to a directory, both in the mission's directory, so
anyone follows it from any connection, to any login node.

Standard library only, Python 3.8 syntax, like the bootstrap it is bundled
with. `start` returns once the step runs. What is in `directory`:

- `process.json`: the supervising process (host, pid, start_time);
- `beat`: a number that grows while that process lives;
- `cancel`: made by whoever wants the step stopped;
- `waiting`: while it waits for a step it runs after, which;
- `exit.json`: how it ended ({"status": N, "stopped": null or why,
  "dependents": what was done to its held jobs, when it has any}).

A step may be given its dependents (`--dependents FILE`, JSON): the login
steps it runs after (`after`: their directories; it runs only once each
ended with status 0, and not at all when one did not), and the jobs
submitted held that wait for it (`release`: job references of `scheduler`,
in the mission `batch_dir`). Scheduled prerequisites (`after_jobs`: step id
to job reference) must write a successful setup record. It releases held jobs
when it succeeds and cancels
them otherwise, before it writes `exit.json`: an end that is written has
dealt with its jobs. What it did to them is also `step.released` in the
step's store (`step_events`), after the step's own events.
"""

import json
import os
import signal
import subprocess
import sys
import time

from naavik.launcher.remote.runtime import (
    StdlibFilesystem, control_job, current_process_owner, job_is_active, process_start_time,
)
from naavik.launcher.remote.step_events import StepEvents, StepReleased

PROCESS_FILE = "process.json"
BEAT_FILE = "beat"
CANCEL_FILE = "cancel"
EXIT_FILE = "exit.json"
#: While it waits for a step it runs after: for which.
WAITING_FILE = "waiting"
#: Before its process, on the line that says it was started.
STARTED = "naavik: started detached: "
#: Seconds between heartbeats, and between a step's SIGTERM and its SIGKILL.
BEAT_EVERY = 5.0
KILL_AFTER = 10.0
#: A step it runs after whose heartbeat has not changed for this long (seen
#: from another host, where its process cannot be checked) is gone.
BEAT_LOST = 120.0
JOB_CHECK_EVERY = 5.0
#: Allow a shared filesystem to catch up when the job disappears from the queue.
JOB_RECORD_GRACE = 5.0
SETUP_SUCCEEDED = ("built", "already ready", "made ready meanwhile")


class _Beat:
    """The heartbeat, written at most every `BEAT_EVERY` seconds."""

    def __init__(self, directory):
        self.path, self.count, self.at = directory + "/" + BEAT_FILE, 0, None

    def __call__(self):
        now = time.monotonic()
        if self.at is None or now - self.at >= BEAT_EVERY:
            self.count, self.at = self.count + 1, now
            StdlibFilesystem().write(self.path, str(self.count).encode())


def _read_json(path):
    data = StdlibFilesystem().read(path)
    try:
        return json.loads(data.decode()) if data else None
    except ValueError:            # being written
        return None


def _gone(directory, seen):
    """Whether the step in `directory` is gone without an end: its process
    is not running (on this host), or its heartbeat stopped (elsewhere).
    `seen`: {directory: (beat, when it changed)}, kept between looks."""
    owner = _read_json(directory + "/" + PROCESS_FILE) or {}
    if owner.get("host") == os.uname()[1] and owner.get("pid"):
        return process_start_time(owner["pid"]) != owner.get("start_time")
    beat = StdlibFilesystem().read(directory + "/" + BEAT_FILE)
    now = time.monotonic()
    last = seen.get(directory)
    if last is None or last[0] != beat:
        seen[directory] = (beat, now)
        return False
    return now - last[1] >= BEAT_LOST


def _stop_reason(directory, stopped):
    if not stopped and os.path.exists(directory + "/" + CANCEL_FILE):
        stopped.append("cancelled")
    return stopped[0] if stopped else None


def _wait_for_steps_before(dependents, directory, stopped, beat, log):
    """None once every step it runs after succeeded; else why it must not
    run. While it waits, `WAITING_FILE` says for what."""
    try:
        reason = _wait_for_each(dependents, directory, stopped, beat)
        if reason is not None:
            return reason
        for name, ref in (dependents.get("after_jobs") or {}).items():
            reason = _wait_for_job(dependents, name, ref, directory, stopped, beat, log)
            if reason is not None:
                return reason
        return None
    finally:
        try:
            os.remove(directory + "/" + WAITING_FILE)
        except FileNotFoundError:
            pass


def _wait_for_each(dependents, directory, stopped, beat):
    seen = {}
    for before in dependents.get("after") or []:
        name = os.path.basename(os.path.dirname(before))
        StdlibFilesystem().write(directory + "/" + WAITING_FILE,
                                 "waiting for {} to finish first".format(name).encode())
        while True:
            beat()
            reason = _stop_reason(directory, stopped)
            if reason is not None:
                return reason
            end = _read_json(before + "/" + EXIT_FILE)
            if end is not None:
                if end.get("status") != 0 or end.get("stopped"):
                    return "not run: {}, which it runs after, did not succeed".format(name)
                break
            if os.path.isdir(before) and _gone(before, seen):
                return "not run: {}, which it runs after, ended without a record".format(name)
            time.sleep(0.5)
    return None


def _wait_for_job(dependents, name, ref, directory, stopped, beat, log):
    batch_dir, scheduler = dependents["batch_dir"], dependents["scheduler"]
    record_path = os.path.join(batch_dir, "nodes", name, "record.json")
    label = "{} (job {})".format(name, ref)
    StdlibFilesystem().write(directory + "/" + WAITING_FILE,
                             "waiting for {} to finish first".format(label).encode())
    next_check, missing_since, query_failed = 0.0, None, False
    while True:
        beat()
        reason = _stop_reason(directory, stopped)
        if reason is not None:
            return reason
        record = _read_json(record_path)
        if record is not None:
            if record.get("status") in SETUP_SUCCEEDED:
                return None
            error = record.get("error")
            return "not run: {} did not succeed{}".format(label, ": " + error if error else "")
        now = time.monotonic()
        if now >= next_check:
            next_check = now + JOB_CHECK_EVERY
            try:
                active = job_is_active(scheduler, ref, batch_dir)
            except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as error:
                if not query_failed:
                    log.write("[login step] could not check {}: {}\n".format(label, error).encode())
                query_failed, missing_since = True, None
            else:
                query_failed = False
                if active:
                    missing_since = None
                elif missing_since is None:
                    missing_since = now
                elif now - missing_since >= JOB_RECORD_GRACE:
                    # The queue check can race a write from the job.
                    if _read_json(record_path) is None:
                        return "not run: {} ended without a setup record".format(label)
        time.sleep(0.5)


def _deal_with_dependents(dependents, succeeded, log, directory):
    """Release the held jobs waiting for it, or cancel them; what was done
    (also `step.released` in the step's store)."""
    action = "release" if succeeded else "cancel"
    results = {}
    for ref in dependents.get("release") or []:
        ok, said = control_job(dependents["scheduler"], action, ref, dependents["batch_dir"])
        results[ref] = {"ok": ok, "said": said}
        log.write("[login step] {} job {}: {}\n".format(action, ref, said if ok else "FAILED: " + said).encode())
    node_id = os.path.basename(os.path.dirname(directory))
    events = StepEvents(dependents["batch_dir"], node_id,
                        say=lambda message: log.write("[login step] {}\n".format(message).encode()))
    events.emit(StepReleased(action, results))
    events.close()
    return {"action": action, "results": results}


def _supervise(command, directory, log_path, ready, dependents=None):
    """Run `command` to its end, as the session leader of its own processes;
    first wait for the steps it runs after, and at its end release or cancel
    its held jobs (`dependents`)."""
    filesystem = StdlibFilesystem()
    stopped = []

    def on_terminate(signum, frame):      # the host ends this process (at logout, at shutdown)
        stopped.append("the host stopped it ({})".format(signal.Signals(signum).name))

    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    signal.signal(signal.SIGTERM, on_terminate)
    log = open(log_path, "ab", buffering=0)
    owner = json.dumps(current_process_owner()).encode()
    filesystem.write(directory + "/" + PROCESS_FILE, owner)
    os.write(ready, owner)
    os.close(ready)
    beat = _Beat(directory)
    status, process, why_not = 127, None, None
    if dependents:
        why_not = _wait_for_steps_before(dependents, directory, stopped, beat, log)
    why_not = why_not or _stop_reason(directory, stopped)
    if why_not:
        log.write("[login step] {}\n".format(why_not).encode())
    if why_not is None:
        try:
            # (Ignored signals are inherited, and Python would not handle SIGINT.)
            process = subprocess.Popen(
                command, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
                preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))
        except OSError as error:
            log.write("{} cannot be run: {}\n".format(command[0], error.strerror).encode())
    asked = None
    while process is not None:
        status = process.poll()
        if status is not None:
            break
        beat()
        now = time.monotonic()
        _stop_reason(directory, stopped)
        if stopped and asked is None:
            asked = now
            os.killpg(process.pid, signal.SIGTERM)
        elif asked is not None and now - asked >= KILL_AFTER:
            os.killpg(process.pid, signal.SIGKILL)
        time.sleep(0.5)
    if stopped and process is not None:
        try:      # what the command left behind when it was stopped
            os.killpg(process.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass
    if why_not is not None:
        status = 1
    end = {"status": status, "stopped": stopped[0] if stopped else (why_not or None)}
    if dependents and dependents.get("release"):
        end["dependents"] = _deal_with_dependents(dependents, status == 0 and not end["stopped"], log, directory)
    filesystem.write(directory + "/" + EXIT_FILE, json.dumps(end).encode())


def start(command, directory, log_path, dependents_path=None):
    """Start `command` detached, print its process (`STARTED`) and return 0
    once it runs; also when it was started before (`directory` is there): a
    start whose answer was lost can be asked for again. The log's and
    `directory`'s parents are made. `dependents_path`: its dependents (JSON,
    see the module), read before it starts."""
    dependents = None
    if dependents_path:
        dependents = _read_json(dependents_path)
        if dependents is None:
            print("its dependents cannot be read: {}".format(dependents_path), file=sys.stderr)
            return 1
    os.makedirs(os.path.dirname(directory), exist_ok=True)
    os.makedirs(os.path.dirname(log_path), exist_ok=True)
    try:
        os.mkdir(directory)
    except FileExistsError:
        owner = None
        for _ in range(60):      # started this moment, or seen late on a shared filesystem
            owner = StdlibFilesystem().read(directory + "/" + PROCESS_FILE)
            if owner:
                break
            time.sleep(0.5)
        return _told(owner, log_path)
    sys.stdout.flush()
    sys.stderr.flush()
    reader, ready = os.pipe()
    if os.fork() == 0:
        status = 1
        try:
            os.close(reader)
            os.setsid()
            if os.fork() == 0:
                # Nothing of the connection stays open, or it would not end.
                null = os.open(os.devnull, os.O_RDONLY)
                errors = os.open(log_path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o644)
                os.dup2(null, 0)
                os.dup2(errors, 1)
                os.dup2(errors, 2)
                _supervise(command, directory, log_path, ready, dependents)
            status = 0
        except BaseException:
            import traceback

            traceback.print_exc()
        finally:
            os._exit(status)
    os.close(ready)
    os.wait()
    owner = os.read(reader, 4096)
    os.close(reader)
    return _told(owner, log_path)


def _told(owner, log_path):
    if owner:
        print(STARTED + owner.decode(), flush=True)
        return 0
    print("the step could not be started; see {}".format(log_path), file=sys.stderr)
    return 1


def main(argv=None):
    """`login_step.py [--dependents FILE] DIRECTORY LOG COMMAND...`"""
    arguments = sys.argv[1:] if argv is None else list(argv)
    dependents = None
    if arguments[:1] == ["--dependents"]:
        dependents, arguments = arguments[1], arguments[2:]
    return start(arguments[2:], arguments[0], arguments[1], dependents)
