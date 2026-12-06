"""Following a step that runs detached on the login node
(`remote.login_step`): its output as it comes, how it ends, and stopping it.
A dropped connection does not end it; nothing here ends it for being silent."""

from __future__ import annotations

import base64
import json
import subprocess
import time
from dataclasses import dataclass
from typing import Callable

from naavik.launcher.actions.cancellation import Cancellation, OperationCancelled
from naavik.launcher.errors import HpcError
from naavik.launcher.ports import (
    CancelResult,
    ReleaseResult,
    RemoteExecutor,
    RemoteFilesystem,
    SubmissionFailed,
    SubmissionUncertain,
)
from naavik.launcher.ports.ssh import TransportError
from naavik.launcher.ports.shell import exec_script
from naavik.launcher.remote.login_step import CANCEL_FILE, STARTED

#: Seconds between two looks at a step.
POLL = 2.0
#: One look that takes longer is a connection that hangs.
LOOK_TIMEOUT = 60.0
#: A heartbeat that does not change for this long: its process is gone
#: (it beats every `remote.login_step.BEAT_EVERY`; shared filesystems lag).
BEAT_LOST = 120.0
#: Said after this long without output or contact, then each time it doubles.
SILENCE = 300.0
#: How long a step asked to stop is waited for.
STOP_WAIT = 30.0
#: How often a start whose connection failed is asked for.
STARTS = 3
_TAIL = 3000

# One look: whether its process is gone (known on its own host only), how it
# ended, its heartbeat, and its log from a byte on. Asked in that order, so
# that a process seen gone has written its end, and an end its whole log.
_LOOK = r'''
if [ -n "$4" ] && [ "$(uname -n)" = "$4" ] && ! kill -0 "$5" 2>/dev/null; then echo gone; fi
printf 'exit\t%s\n' "$(cat "$1/exit.json" 2>/dev/null)"
printf 'beat\t%s\n' "$(cat "$1/beat" 2>/dev/null)"
printf 'log\t'; { tail -c "+$3" "$2" 2>/dev/null | head -c 262144 | base64 | tr -d '\n'; }; echo
'''


@dataclass(frozen=True)
class LoginStep:
    """A step as it is started: what it is, where, and its files there."""

    name: str
    #: Where it says how it stands (`remote.login_step`), and its output goes.
    directory: str
    log: str

    @classmethod
    def of(cls, batch_dir: str, node_id: str) -> "LoginStep":
        return cls(node_id, login_directory(batch_dir, node_id), f"{batch_dir}/{login_log(node_id)}")


def login_log(node_id: str) -> str:
    """The log of a step that runs on the login node, relative to the
    mission's directory."""
    return f"logs/{node_id}/login.out"


def login_directory(batch_dir: str, node_id: str) -> str:
    return f"{batch_dir}/nodes/{node_id}/login"


@dataclass(frozen=True)
class StepEnd:
    status: int
    #: The end of its output.
    output: str


class StepStopped(OperationCancelled):
    """The launch was cancelled while the step ran; `stopped`: it ended."""

    def __init__(self, message: str, stopped: bool):
        super().__init__(message)
        self.stopped = stopped


class _Follower:
    def __init__(self, step, executor, filesystem, progress, output, clock):
        self.step, self.executor, self.filesystem = step, executor, filesystem
        self.progress, self.told, self.clock = progress, output or progress, clock
        self.owner: dict = {}
        self.offset, self.pending, self.tail = 0, b"", b""
        self.beat, self.beat_at = None, clock()
        self.contact = self.heard = clock()
        self.lost = False
        self.next_silence, self.next_lost = SILENCE, 0.0
        #: Its end was read, and its log not yet to its end.
        self.ending = False
        #: Set by a look that found its process gone without an end.
        self.died: str | None = None

    def where(self) -> str:
        return f"process {self.owner.get('pid')} on {self.owner.get('host')}" if self.owner else "its process"

    def look(self) -> dict | None:
        """Its end (`exit.json`), or None while it runs; `died` when it is
        gone without one. A host that cannot be reached is said, and asked
        again at the next look."""
        argv = ["sh", "-c", _LOOK, "sh", self.step.directory, self.step.log, str(self.offset + 1),
                str(self.owner.get("host") or ""), str(self.owner.get("pid") or "")]
        try:
            result = self.executor.run(argv, timeout=LOOK_TIMEOUT)
        except (TransportError, subprocess.TimeoutExpired) as error:
            self._unreachable(error)
            return None
        now = self.clock()
        if self.lost:
            self.progress(f"{self.step.name}: the host answers again")
            # Its heartbeat may have gone on unseen: watched anew.
            self.lost, self.next_lost, self.beat_at = False, 0.0, now
        self.contact = now
        lines = result.stdout.splitlines()
        found = dict(line.split("\t", 1) for line in lines if "\t" in line)
        if result.status != 0 or "log" not in found:
            raise HpcError(f"{self.step.name}: how it stands could not be read (it may still run, {self.where()}): "
                           f"{(result.stderr or result.stdout).strip()[-500:]}")
        chunk = base64.b64decode(found["log"])
        self._heard(chunk, now)
        end = json.loads(found["exit"]) if found.get("exit") else None
        if end is not None:
            self.ending = bool(chunk)          # its log first, to its end
            return None if chunk else end
        if found.get("beat") != self.beat:
            self.beat, self.beat_at = found.get("beat"), now
        if "gone" in lines:
            self.died = f"{self.where()} is gone"
        elif now - self.beat_at >= BEAT_LOST:
            self.died = f"{self.where()} gave no sign of life for {int(now - self.beat_at)} s"
        return None

    def _unreachable(self, error) -> None:
        self.lost, now = True, self.clock()
        if isinstance(error, subprocess.TimeoutExpired):
            reason = f"no answer in {int(LOOK_TIMEOUT)} s"
        else:
            reason = getattr(error, "reason", str(error))
        if now - self.contact >= self.next_lost:
            self.progress(f"{self.step.name}: the host cannot be reached ({reason}); last contact "
                          f"{int(now - self.contact)} s ago. The step goes on there; trying again")
            self.next_lost = max(SILENCE, 2 * (now - self.contact))

    def _heard(self, chunk: bytes, now: float) -> None:
        if chunk:
            self.offset += len(chunk)
            self.heard, self.next_silence = now, SILENCE
            self.tail = (self.tail + chunk)[-_TAIL:]
            *lines, self.pending = (self.pending + chunk).split(b"\n")
            for line in lines:
                self._line(line)
        elif now - self.heard >= self.next_silence:
            self.progress(f"{self.step.name}: no output for {int((now - self.heard) // 60)} min; "
                          f"it is still running ({self.where()})")
            self.next_silence *= 2

    def _line(self, line: bytes) -> None:
        # What a terminal would show of a line that was drawn over.
        text = line.decode(errors="replace").rstrip("\r").rsplit("\r", 1)[-1].rstrip()
        if text:
            self.told(f"{self.step.name}: {text}")

    def flush(self) -> None:
        self._line(self.pending)
        self.pending = b""

    @property
    def output(self) -> str:
        return self.tail.decode(errors="replace").strip()

    def stop(self, sleep, poll) -> tuple[bool, str]:
        """Ask it to stop; whether it ended, and a phrase that says so."""
        try:
            self.filesystem.write(f"{self.step.directory}/{CANCEL_FILE}", b"")
        except (HpcError, OSError, subprocess.TimeoutExpired) as error:
            return False, f"{self.step.name} could not be asked to stop ({error}); it may still run ({self.where()})"
        deadline = self.clock() + STOP_WAIT
        while self.clock() < deadline:
            if self.look() is not None or self.died:
                return True, f"{self.step.name} was stopped"
            sleep(min(poll, 0.5))
        return False, (f"{self.step.name} was asked to stop but has not ended after {int(STOP_WAIT)} s; "
                       f"it may still run ({self.where()})")


def run_login_step(step: LoginStep, start: list[str], context, *, executor: RemoteExecutor,
                   filesystem: RemoteFilesystem, progress: Callable[[str], None],
                   output: Callable[[str], None] | None = None,
                   cancellation: Cancellation | None = None, started: Callable[[dict], None] = lambda owner: None,
                   interrupted: Callable[[bool, str], None] = lambda stopped, detail: None,
                   poll: float = POLL, sleep=time.sleep, clock=time.monotonic) -> StepEnd:
    """Start `step` (`start`, which detaches it) and follow it to its end,
    each line of its output told as `output` (None: as `progress`, which has
    what is said of it); `started` is called with its
    process. Cancelled (StepStopped) or interrupted with Ctrl-C
    (KeyboardInterrupt, `interrupted` called first), it is stopped. A start
    that does not detach ran it to its end."""
    for attempt in range(1, STARTS + 1):
        try:
            result = executor.run(start, context)
            break
        except TransportError:
            # It may have started: asked again, it is not started twice.
            if attempt == STARTS:
                raise
            progress(f"{step.name}: the connection failed while it was started; trying again")
            sleep(poll)
    if result.status != 0:
        return StepEnd(result.status, (result.stdout + result.stderr).strip()[-_TAIL:])
    process = [line for line in result.stdout.splitlines() if line.startswith(STARTED)]
    if not process:
        return StepEnd(0, (result.stdout + result.stderr).strip()[-_TAIL:])
    follower = _Follower(step, executor, filesystem, progress, output, clock)
    follower.owner = json.loads(process[-1][len(STARTED):])
    started(follower.owner)
    try:
        while True:
            end = follower.look()
            if end is not None:
                break
            if follower.died:
                raise HpcError(f"{step.name} died without a record: {follower.died}. Its output: {step.log}\n"
                               f"{follower.output}".rstrip())
            if cancellation is not None and cancellation.cancelled:
                stopped, detail = follower.stop(sleep, poll)
                raise StepStopped(f"cancelled while {step.name} ran on the login node; {detail}", stopped)
            if not follower.ending:
                sleep(poll)
    except KeyboardInterrupt:
        interrupted(*follower.stop(sleep, poll))
        raise
    follower.flush()
    if end.get("stopped"):
        why = f"{step.name} was stopped: {end['stopped']}"
        return StepEnd(end["status"] or 1, f"{follower.output}\n{why}".strip())
    return StepEnd(end["status"], follower.output)


#: A login-node step's job reference: this, then its node's id. Never a
#: Slurm or builtin reference (`<digits>`, `h<pid>.<start>`).
LOGIN_REF_PREFIX = "login:"


def login_ref(node_id: str) -> str:
    return LOGIN_REF_PREFIX + node_id


def is_login_ref(ref: str) -> bool:
    return ref.startswith(LOGIN_REF_PREFIX)


def dependents_path(node_id: str) -> str:
    """A login step's dependents (`remote.login_step`), relative to the
    mission's directory."""
    return f"nodes/{node_id}/dependents.json"


def login_start_command(batch_dir: str, protocol_version: int, node, dependents: str,
                        supervisor_python: str | None = None) -> list[str]:
    """The command that starts `node` (setup or prepare) of the mission in
    `batch_dir` detached on the login node, with its dependents file."""
    from naavik.launcher import task_module

    context = node.context
    step = LoginStep.of(batch_dir, node.id)
    if node.kind == "setup":
        return [context.interpreter, f"{batch_dir}/bootstrap.py", "--plan", f"{batch_dir}/plan.json",
                "--detach", step.directory, step.log, "--dependents", dependents]
    if node.kind == "prepare":
        command = [context.interpreter, "-m", task_module(protocol_version),
                   "--prepare", node.id, "--plan", f"{batch_dir}/plan.json"]
        if supervisor_python is not None:
            # Launchers such as conda run and the preparation hooks need the built environment.
            command = ["bash", "-c", exec_script(context), "bash", *command]
        return [supervisor_python or context.interpreter, f"{batch_dir}/login_step.py",
                "--dependents", dependents, step.directory, step.log, *command]
    raise HpcError(f"{node.id}: only setup and prepare steps run on the login node, not a {node.kind}")


class LoginSubmitter:
    """The login node as a `SchedulerSubmitter` for the mission in
    `batch_dir`: a step "submitted" here is started detached on the login
    node (`remote.login_step`) and runs on without anyone following it. Its
    reference is `login_ref(node.id)`; its dependencies are the login steps
    it runs after (their references) and scheduled steps (`after_jobs`).
    `releases`: the held jobs of the
    mission's `scheduler` that wait for it, which it releases when it
    succeeds and cancels otherwise. It is never held itself. `owners` keeps
    each started step's process. Starting a step needs the mission's
    `protocol_version`; cancelling one does not."""

    def __init__(self, batch_dir: str, scheduler: str, executor: RemoteExecutor, filesystem: RemoteFilesystem,
                 *, protocol_version: int | None = None, progress: Callable[[str], None] = lambda text: None,
                 poll: float = POLL, sleep=time.sleep):
        self.batch_dir, self.scheduler, self.protocol_version = batch_dir, scheduler, protocol_version
        self.executor, self.filesystem = executor, filesystem
        self.progress, self.poll, self.sleep = progress, poll, sleep
        self.owners: dict[str, dict] = {}

    def submit(self, node, script_path, dependencies, *, held: bool = False, releases=(),
               after_jobs=None, supervisor_python: str | None = None) -> str:
        if held:
            raise HpcError(f"{node.id}: a step on the login node is never held")
        foreign = [ref for ref in dependencies if not is_login_ref(ref)]
        if foreign:
            raise HpcError(f"{node.id} runs on the login node and cannot wait for job(s) {', '.join(foreign)}")
        if self.protocol_version is None:
            raise HpcError(f"{node.id}: starting a login-node step needs the mission's protocol version")
        batch = self.batch_dir
        dependents = f"{batch}/{dependents_path(node.id)}"
        try:
            self.filesystem.write(dependents, json.dumps({
                "scheduler": self.scheduler, "batch_dir": batch,
                "after": [login_directory(batch, ref[len(LOGIN_REF_PREFIX):]) for ref in dependencies],
                **({"after_jobs": after_jobs} if after_jobs else {}),
                "release": list(releases)}, indent=2, sort_keys=True).encode())
        except (HpcError, OSError) as error:
            raise SubmissionFailed(f"{node.id} could not record its dependencies: {error}") from error
        start = login_start_command(batch, self.protocol_version, node, dependents, supervisor_python)
        for attempt in range(1, STARTS + 1):
            try:
                result = self.executor.run(start, None if supervisor_python else node.context)
                break
            except TransportError as error:
                # It may have started: asked again, it is not started twice.
                if attempt == STARTS:
                    raise SubmissionUncertain(f"{node.id}: {error}") from error
                self.progress(f"{node.id}: the connection failed while it was started; trying again")
                self.sleep(self.poll)
            except OSError as error:
                raise SubmissionFailed(f"{node.id} could not be started on the login node: {error}") from error
        process = [line for line in result.stdout.splitlines() if line.startswith(STARTED)]
        if result.status != 0 or not process:
            raise SubmissionFailed(f"{node.id} could not be started on the login node: "
                                   f"{(result.stderr or result.stdout).strip()[-_TAIL:]}")
        self.owners[node.id] = json.loads(process[-1][len(STARTED):])
        return login_ref(node.id)

    def release(self, job_ref: str) -> ReleaseResult:
        return ReleaseResult(False, f"{job_ref} runs on the login node and is never held")

    def cancel(self, job_ref: str) -> CancelResult:
        """Ask the step to stop (it then cancels the jobs it holds)."""
        node_id = job_ref[len(LOGIN_REF_PREFIX):]
        try:
            self.filesystem.write(f"{login_directory(self.batch_dir, node_id)}/{CANCEL_FILE}", b"")
        except (HpcError, OSError, subprocess.TimeoutExpired) as error:
            return CancelResult(False, f"{node_id} could not be asked to stop: {error}")
        return CancelResult(True, "asked to stop")


class NodeSubmitter:
    """A mission's `SchedulerSubmitter`: each node submitted where it runs
    (its `location`: a login-node step through `login`, any other node
    through the mission's `scheduler` submitter), and each reference
    cancelled or released by whichever made it."""

    def __init__(self, scheduler, login: LoginSubmitter):
        self.scheduler, self.login = scheduler, login

    def submit(self, node, script_path, dependencies, *, held: bool = False, releases=(),
               after_jobs=None, supervisor_python: str | None = None) -> str:
        if node.location == "login":
            return self.login.submit(node, script_path, dependencies, held=held, releases=releases,
                                     after_jobs=after_jobs, supervisor_python=supervisor_python)
        if releases:
            raise HpcError(f"{node.id}: only a login-node step releases held jobs")
        if held:
            return self.scheduler.submit(node, script_path, dependencies, held=True)
        # Asked as before holding existed: a submitter that predates it still works.
        return self.scheduler.submit(node, script_path, dependencies)

    def _of(self, job_ref: str):
        return self.login if is_login_ref(job_ref) else self.scheduler

    def release(self, job_ref: str) -> ReleaseResult:
        return self._of(job_ref).release(job_ref)

    def cancel(self, job_ref: str) -> CancelResult:
        return self._of(job_ref).cancel(job_ref)


__all__ = ["LOGIN_REF_PREFIX", "LoginStep", "LoginSubmitter", "NodeSubmitter", "StepEnd", "StepStopped",
           "dependents_path", "is_login_ref", "login_directory", "login_log", "login_ref", "login_start_command",
           "run_login_step"]
