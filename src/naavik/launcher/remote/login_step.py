"""Runs a step (the environment build, a data preparation) on the login node,
detached from the connection that started it: its output goes to a log file
and how it stands to a directory, both in the mission's directory, so the
launch follows it from any connection, to any login node.

Standard library only, Python 3.8 syntax, like the bootstrap it is bundled
with. `start` returns once the step runs. What is in `directory`:

- `process.json`: the supervising process (host, pid, start_time);
- `beat`: a number that grows while that process lives;
- `cancel`: made by whoever wants the step stopped;
- `exit.json`: how it ended ({"status": N, "stopped": null or why}).
"""

import json
import os
import signal
import subprocess
import sys
import time

from naavik.launcher.remote.runtime import StdlibFilesystem, current_process_owner

PROCESS_FILE = "process.json"
BEAT_FILE = "beat"
CANCEL_FILE = "cancel"
EXIT_FILE = "exit.json"
#: Before its process, on the line that says it was started.
STARTED = "naavik: started detached: "
#: Seconds between heartbeats, and between a step's SIGTERM and its SIGKILL.
BEAT_EVERY = 5.0
KILL_AFTER = 10.0


def _supervise(command, directory, log_path, ready):
    """Run `command` to its end, as the session leader of its own processes."""
    filesystem = StdlibFilesystem()
    stopped = []

    def on_terminate(signum, frame):      # the host ends this process (at logout, at shutdown)
        stopped.append("the host stopped it ({})".format(signal.Signals(signum).name))

    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    signal.signal(signal.SIGTERM, on_terminate)
    log = open(log_path, "ab", buffering=0)
    try:
        # (Ignored signals are inherited, and Python would not handle SIGINT.)
        process = subprocess.Popen(
            command, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
            preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))
    except OSError as error:
        log.write("{} cannot be run: {}\n".format(command[0], error.strerror).encode())
        process = None
    owner = json.dumps(current_process_owner()).encode()
    filesystem.write(directory + "/" + PROCESS_FILE, owner)
    os.write(ready, owner)
    os.close(ready)
    status, asked, beat, beaten = 127, None, 0, None
    while process is not None:
        status = process.poll()
        if status is not None:
            break
        now = time.monotonic()
        if beaten is None or now - beaten >= BEAT_EVERY:
            beat, beaten = beat + 1, now
            filesystem.write(directory + "/" + BEAT_FILE, str(beat).encode())
        if not stopped and os.path.exists(directory + "/" + CANCEL_FILE):
            stopped.append("cancelled")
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
    filesystem.write(directory + "/" + EXIT_FILE, json.dumps(
        {"status": status, "stopped": stopped[0] if stopped else None}).encode())


def start(command, directory, log_path):
    """Start `command` detached, print its process (`STARTED`) and return 0
    once it runs; also when it was started before (`directory` is there): a
    start whose answer was lost can be asked for again. The log's and
    `directory`'s parents are made."""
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
                _supervise(command, directory, log_path, ready)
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
    """`login_step.py DIRECTORY LOG COMMAND...`"""
    arguments = sys.argv[1:] if argv is None else list(argv)
    return start(arguments[2:], arguments[0], arguments[1])
