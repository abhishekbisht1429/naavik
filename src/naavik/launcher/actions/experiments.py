"""Acting on a launched mission's experiments: resume, cancel, fetch,
follow, and their logs.

What changes anything is split in two: `prepare_*` reads and decides (it
changes nothing, so a client can show the result and ask), and the call
named after the action applies what was prepared. That call prepares it
again first (under the mission lock, when it changes the mission) and
refuses with `PlanChanged` when it would now do something else, so what
was shown is what is done, on the mission as it is then.
"""

from __future__ import annotations

import functools
import json
import os
import re
import socket
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from naavik.launcher.actions.cancellation import Cancellation, check
from naavik.launcher.actions.hosts import HostSelection, require_tools, target_ports
from naavik.launcher.actions.preparing import prepared_again
from naavik.launcher.actions.receipts import (
    load_receipt,
    mission_on_host,
    queued_states,
    receipt_host,
)
from naavik.launcher.actions.reporting import Reporter
from naavik.launcher.errors import HpcError, NotFound, RegistryOff, SessionFileTooLarge


def _prepared_again(plan, report: Reporter):
    return prepared_again(plan, report, subject=plan.receipt["batch_id"])


# -- resume ----------------------------------------------------------------------------


@dataclass
class ResumePlan:
    receipt_path: Path
    receipt: dict
    host: Any
    scheduler: Any
    ports: Any
    #: `services.resume` attempt: its groups (jobs) and scripts.
    attempt: Any
    #: Candidates resumed, and those skipped (each with its `reason`).
    chosen: list
    skipped: list
    #: The launch's other experiments still queued or running, beside which
    #: the attempt would run: experiment -> its job's name.
    others_active: dict[str, str] = field(default_factory=dict)
    #: The prepare call that made this plan, made again (with a reporter).
    again: Callable[[Reporter], "ResumePlan"] = field(kw_only=True, repr=False, compare=False)

    @property
    def batch_dir(self) -> str:
        return self.receipt["batch_dir"]

    @property
    def would_do(self) -> tuple[str, ...]:
        """What resuming would do, as it is told: the attempt, and each
        experiment with where it starts from."""
        from naavik.launcher.services.resume import RESTART

        extension = (f", extending with {' '.join(self.attempt.overrides)}" if self.attempt.overrides else "")
        return (f"attempt {self.attempt.attempt}{extension}", *(
            f"{candidate.task} from "
            f"{'its config (restarted)' if candidate.checkpoint == RESTART else candidate.checkpoint}"
            for candidate in self.chosen))

    @property
    def notes(self) -> tuple[str, ...]:
        """What to know of it that is not what it would do (so a change of
        it, as another experiment ending, is no other plan)."""
        if not self.others_active:
            return ()
        count = len(self.others_active)
        beside = set(self.others_active.values())
        return (f"{count} other experiment{'' if count == 1 else 's'} of this launch {'is' if count == 1 else 'are'} "
                "still queued or running, and not touched", *(
            f"job {group.group}: at most {group.node.max_parallel} of this attempt at once, beside those still "
            "queued or running" for group in self.attempt.groups
            if group.node.max_parallel and group.group in beside))


def prepare_resume(mission: str, *, receipts_dir: Path | None, selection: HostSelection,
                   report: Reporter, changes, experiments: Sequence[str] | None = None,
                   include_failed: bool = False, checkpoints: Sequence[str] = (),
                   restart: bool = False, extension: Sequence[str] = (),
                   checked: dict | None = None) -> ResumePlan:
    """Which experiments of a launched mission can resume, from which
    checkpoint, as which attempt (`changes`: a `services.resume.
    ResourceChanges`; `experiments` None: every one that can; `checkpoints`:
    NAME=PATH choices). With `extension` (PATH=VALUE overrides) it extends
    finished experiments instead (`experiments` None: every finished one),
    each from its newest checkpoint, by the engine's extension rules.
    Experiments named need only their own jobs, and the steps before them,
    to have ended; with none named, every job of the launch. Checks the
    host (`checked`: the preflight facts an earlier prepare of the same
    action went by, `services.resume.check_cluster`); submits nothing."""
    from naavik.launcher.scheduler import get_scheduler
    from naavik.launcher.services import resume as resuming
    from naavik.launcher.services.status import fetch_batches, missing_files, task_rows

    overrides = resuming.parse_extension(extension) if extension else ()
    verb = "extended" if overrides else "resumed"
    if overrides and (restart or include_failed):
        raise HpcError("an extension continues finished experiments from their checkpoints; "
                       "--restart and --include-failed are resume's")
    path, data = load_receipt(mission, receipts_dir)
    if not data.get("staged") or data.get("status") != "submitted":
        raise HpcError(f"{data['batch_id']} was not submitted ({data.get('status')}); "
                       f"only a launched mission can be {verb}")
    for attempt in data.get("attempts", []):
        if attempt.get("status") == "needs reconciliation":
            raise HpcError(f"attempt {attempt['attempt']} needs reconciliation: "
                           f"{attempt.get('error')}; resolve it before a new attempt")
    # The receipt names the host; the plan holds the scheduler settings the
    # mission was rendered with, so the current hosts file does not matter.
    host, scheduler, _ = receipt_host(data, selection, report)
    changes.check()
    require_tools(*host.tools(transfer=False))
    ports = target_ports(host, report)
    executor, filesystem = ports.executor, ports.filesystem
    bundle = get_scheduler(scheduler)
    batch_dir = data["batch_dir"]

    live = bundle.user_job_states(executor) if bundle.user_job_states else {}
    if not experiments and (running := resuming.active_jobs(data, live)):
        raise HpcError(f"{data['batch_id']} still has jobs in the queue ({', '.join(running[:5])}"
                       f"{' ...' if len(running) > 5 else ''}); "
                       f"{'extend' if overrides else 'resume'} after they end, or cancel them; "
                       "an experiment whose own job has ended need not wait: name it with --experiment")
    files = fetch_batches(executor, [batch_dir]).get(batch_dir)
    if problem := missing_files(data, files):
        raise HpcError(f"{problem} on {host}")
    rows = task_rows(data, files, live)
    index = resuming.task_index(files.tables)
    if overrides:
        candidates = resuming.select_finished(data, rows, index, experiments)
        if not candidates:
            raise HpcError(f"{data['batch_id']} has no finished experiment to extend")
    else:
        candidates = resuming.select_tasks(data, rows, index, experiments, include_failed)
        if not candidates:
            raise HpcError(f"{data['batch_id']} has no interrupted experiments, none that ended "
                           "without a record and none cancelled before it ran; name them with "
                           "--experiment (or --include-failed)"
                           + resuming.left_cancelled(data, rows, index))
    explicit = resuming.explicit_checkpoints(filesystem, batch_dir, checkpoints)
    if unknown := sorted(set(explicit) - {c.task for c in candidates}):
        raise HpcError(f"--checkpoint names {', '.join(unknown)}, which this command does not "
                       "resume; name it with --experiment too, or fix the experiment name")
    listed = resuming.find_checkpoints(executor, batch_dir, [c.task for c in candidates], configs=True)
    found, configs = listed.checkpoints, listed.configs
    resuming.choose_checkpoints(candidates, found, configs, explicit, extending=bool(overrides))
    if overrides:
        resuming.check_extensions(candidates, overrides)
    restarted = resuming.restart_without_checkpoint(candidates) if restart else []
    chosen = [c for c in candidates if c.reason is None]
    skipped = [c for c in candidates if c.reason is not None]
    reasons = [f"{c.task} ({c.state}): {c.reason}" for c in skipped]
    if not chosen:
        # Each experiment's reason is the refusal's own (`HpcError.problems`).
        hint = ("" if restart or overrides or not any(c.no_checkpoint for c in skipped) else
                " (--restart runs experiments without a checkpoint again from their config)")
        raise HpcError(f"nothing can be {verb}{hint}", reasons)
    for reason in reasons:
        report.info(f"skip {reason}")
    plan = resuming.read_plan(filesystem, batch_dir)
    attempt = resuming.build_attempt(plan, data, chosen, resuming.plan_dialect(plan), changes, overrides)
    attempt.skipped = skipped
    report.progress("checking the mission's source, environment, and task entry point on the host")
    checked = resuming.check_cluster(plan, filesystem, executor, restart=bool(restarted),
                                     extend=bool(overrides), checked=checked, host=str(host))
    again = functools.partial(prepare_resume, mission, receipts_dir=receipts_dir, selection=selection,
                              changes=changes, experiments=experiments,
                              include_failed=include_failed, checkpoints=checkpoints,
                              restart=restart, extension=extension, checked=checked)
    others_active = {row.name: index[row.name][0] for row in rows if row.name in index and row.in_queue}
    return ResumePlan(path, data, host, bundle, ports, attempt, chosen, skipped, others_active,
                      again=lambda report: again(report=report))


def resume_experiments(plan: ResumePlan, *, report: Reporter,
                       cancellation: Cancellation | None = None) -> dict:
    """Submit a prepared resume (prepared again under the mission lock:
    PlanChanged when it would now do something else); the attempt's
    receipt entry."""
    from naavik.launcher.services import resume as resuming
    from naavik.launcher.services.receipt import Receipt

    from naavik.launcher.services.mission_events import MissionAttemptStarted, MissionExperimentsEnded
    from naavik.launcher.services.mission_lock import MissionLock

    check(cancellation, "resuming")
    operation = "extend" if plan.attempt.overrides else "resume"
    with MissionLock(plan.receipt_path, operation=operation, holder=report.client) as lock:
        plan = _prepared_again(plan, report)
        check(cancellation, "submitting the attempt")
        ended = sorted(plan.chosen, key=lambda candidate: candidate.task)
        ended_in = resuming.last_attempts(plan.receipt, [candidate.task for candidate in ended])
        receipt = Receipt(str(plan.receipt_path), plan.receipt)
        receipt.mirror_to(plan.ports.filesystem, f"{plan.batch_dir}/receipt.json")
        entry = resuming.submit_attempt(receipt, plan.attempt, plan.ports.filesystem,
                                        plan.scheduler.submitter(plan.ports.executor),
                                        submitted_from=socket.gethostname(),
                                        progress=report.progress)
        nodes = receipt.data["nodes"]
        # How they ended first: the host's end of each is no event otherwise.
        lock.emit(MissionExperimentsEnded(
            tuple(candidate.task for candidate in ended),
            {candidate.task: candidate.state for candidate in ended},
            {candidate.task: candidate.detail for candidate in ended},
            ended_in))
        lock.emit(MissionAttemptStarted(
            entry["attempt"], tuple(sorted(entry["tasks"])),
            {node_id: nodes[node_id]["job_ref"] for node_id in entry["nodes"]
             if nodes.get(node_id, {}).get("job_ref")}, tuple(plan.attempt.overrides)))
    return entry


# -- cancel ----------------------------------------------------------------------------


@dataclass
class CancelPlan:
    receipt_path: Path
    receipt: dict
    host: Any
    scheduler: Any
    ports: Any
    #: `services.control` items: what each job is and its reference.
    chosen: list
    #: Why each other named experiment is left alone.
    skipped: list[str] = field(default_factory=list)
    #: The prepare call that made this plan, made again (with a reporter).
    again: Callable[[Reporter], "CancelPlan"] = field(kw_only=True, repr=False, compare=False)

    @property
    def would_do(self) -> tuple[str, ...]:
        """The jobs cancelling would cancel, as they are told."""
        return tuple(f"{item.label} (job {item.job_ref})" for item in self.chosen)


@dataclass(frozen=True)
class Cancelled:
    item: Any
    ok: bool
    detail: str


def prepare_cancel(mission: str, *, receipts_dir: Path | None, selection: HostSelection,
                   report: Reporter, experiments: Sequence[str] = ()) -> CancelPlan:
    """Which jobs of a launched mission would be cancelled (all, or those
    of `experiments`). Cancels nothing."""
    from naavik.launcher.services import control
    from naavik.launcher.services.status import mission_live

    path, data = load_receipt(mission, receipts_dir)
    found = mission_on_host(data, selection, report)
    # Its steps still running on the login node are cancelled too.
    live = mission_live(data, found.files, queued_states(found.scheduler, found.ports.executor, data))
    chosen, notes = control.to_cancel(data, found.files.tables, experiments, live)
    again = functools.partial(prepare_cancel, mission, receipts_dir=receipts_dir,
                              selection=selection, experiments=experiments)
    return CancelPlan(path, data, found.target, found.scheduler, found.ports, chosen, notes,
                      again=lambda report: again(report=report))


def cancel_jobs(plan: CancelPlan, *, report: Reporter,
                cancellation: Cancellation | None = None) -> list[Cancelled]:
    """Cancel the prepared jobs (prepared again under the mission lock:
    PlanChanged when it would now cancel others), recording each in the
    receipt. Cancelled itself, it stops before the next job, keeping those
    already cancelled."""
    from naavik.launcher.services import control
    from naavik.launcher.services.login_step import LoginSubmitter, NodeSubmitter
    from naavik.launcher.services.receipt import Receipt

    from naavik.launcher.services.mission_events import MissionCancelRequested
    from naavik.launcher.services.mission_lock import MissionLock

    check(cancellation, "cancelling the jobs")
    outcomes = []
    with MissionLock(plan.receipt_path, operation="cancel", holder=report.client) as lock:
        plan = _prepared_again(plan, report)
        receipt = Receipt(str(plan.receipt_path), plan.receipt)
        receipt.mirror_to(plan.ports.filesystem, f"{plan.receipt['batch_dir']}/receipt.json")
        # A job through the scheduler, a step on the login node through its directory.
        submitter = NodeSubmitter(plan.scheduler.submitter(plan.ports.executor), LoginSubmitter(
            plan.receipt["batch_dir"], plan.receipt.get("scheduler"), plan.ports.executor, plan.ports.filesystem))
        lock.emit(MissionCancelRequested(tuple(item.label for item in plan.chosen),
                                         tuple(item.job_ref for item in plan.chosen)))
        for item in plan.chosen:
            check(cancellation, f"cancelling {item.label}")
            result = submitter.cancel(item.job_ref)
            control.record_cancel(receipt, item, result.ok, result.detail)
            outcomes.append(Cancelled(item, result.ok, result.detail))
    return outcomes


# -- fetch -----------------------------------------------------------------------------


@dataclass
class FetchPlan:
    receipt: dict
    host: Any
    #: Set when the mission ran on this machine and no destination was
    #: given: its results are already here, nothing is fetched.
    results_here: str | None = None
    ports: Any = None
    tasks: list = field(default_factory=list)
    #: Remote path (relative to the mission) -> size, for every file.
    files: dict = field(default_factory=dict)
    local_root: Path | None = None
    present: int = 0
    present_bytes: int = 0
    #: The prepare call that made this plan, made again (with a reporter).
    again: Callable[[Reporter], "FetchPlan"] = field(kw_only=True, repr=False, compare=False)

    @property
    def would_do(self) -> tuple[str, ...]:
        """The experiments and checkpoints fetching would copy, and where
        (not their files' sizes: a running mission's files grow)."""
        if self.results_here is not None:
            return (f"nothing: its results are on this machine ({self.results_here})",)
        return (f"into {self.local_root}", *(
            f"{task.task}{''.join(f', {relative}' for relative, _ in task.checkpoints)}"
            for task in self.tasks))

    @property
    def total_bytes(self) -> int:
        return sum(self.files.values())

    @property
    def bytes_to_fetch(self) -> int:
        return self.total_bytes - self.present_bytes


@dataclass
class FetchResult:
    summary: Any
    #: Checkpoint path -> its problems ([] when it verified).
    verified: dict
    index: str

    @property
    def bad_checkpoints(self) -> int:
        return sum(1 for problems in self.verified.values() if problems)


def fetch_destination(here: Path) -> Path:
    """Where the project holding `here` keeps the launches it fetches from
    other hosts, each in `<it>/<launch id>`: where `naavik fetch` run in
    `here` and the bridge's fetches put them, and where every fetched copy
    is read. The one rule:

    - the directory its project file names (`fetched_directory`,
      `new_files.project_fetched_directory`);
    - else a folder of the project's own in naavik's data directory
      (`fetched/<its repository's path, as version trees name it>`);
    - except while `hpc-results` is in `here` or at the repository's root,
      where they went before, and the project's own folder is not there
      yet: that one is used where it is, with one warning saying how to
      move or keep it (`paths.current_or_earlier`: nothing is moved or
      copied, so nothing fetched stops being found).

    Outside a Git repository `here` is all the project there is, and names
    nothing. Raises what reading the project file raises."""
    from naavik.config_files.new_files import project_fetched_directory
    from naavik.launcher.config.schema import FETCHED_DIRECTORY, PROJECT_FILE
    from naavik.launcher.ports.repository import GitRepository
    from naavik.launcher.services.source_mission import FETCHED
    from naavik.paths import app_dir, current_or_earlier
    from naavik.version_tree import subject_key

    here = Path(here)
    try:
        repository: Path | None = Path(GitRepository(here).root)
    except (HpcError, OSError):
        repository = None
    if repository is not None and (named := project_fetched_directory(repository)) is not None:
        return named
    root = repository or here
    own = app_dir("data") / "fetched" / subject_key(os.path.realpath(root))
    earlier = next((folder for folder in (here / FETCHED, root / FETCHED) if folder.is_dir()), root / FETCHED)
    before = Path(os.path.abspath(earlier))
    kept = ""           # how the project file keeps it where it is; a folder outside a repository has none
    if repository is not None:
        written = before.relative_to(repository) if before.is_relative_to(repository) else before
        kept = f"`{FETCHED_DIRECTORY}: {written}` in {repository / PROJECT_FILE}"
    return current_or_earlier(
        own, earlier,
        using=f"launches fetched here are kept in {before}, where they went before: used where it is. A "
              f"project's now go in naavik's own directory; to move this one there: `mkdir -p {own.parent} && "
              f"mv {before} {own}` (not while an analysis launched on this machine has still to run on "
              "checkpoints fetched there: it reads them by their paths)"
              + (f"; to keep it where it is: {kept}" if kept else "") + ". Nothing is moved for you",
        ignored=f"both {own} and {before} (where fetched launches went before) exist; {own} is used and "
                f"{before} ignored: move what you need" + (f", or keep {before} with {kept}" if kept else ""))


def prepare_fetch(mission: str, *, receipts_dir: Path | None, selection: HostSelection,
                  report: Reporter, experiments: Sequence[str] | None = None,
                  state: str = "done", checkpoints: str = "latest",
                  include: Sequence[str] = (), logs: bool = True,
                  destination: Path | None = None) -> FetchPlan:
    """What fetching a launched mission's results would copy here (into
    `destination`/<mission>, by default `fetch_destination(Path("."))`; a
    mission that ran on this machine is copied only into a given
    `destination`): `experiments` (None:
    those in `state`, done | finished | all), `checkpoints` latest | all |
    none, files matching `include`, and the logs. Copies nothing."""
    from naavik.launcher.scheduler import get_scheduler
    from naavik.launcher.services import fetch as fetching
    from naavik.launcher.services.launch_place import launch_place
    from naavik.launcher.services.resume import task_index
    from naavik.launcher.services.status import fetch_batches, missing_files, task_rows

    _, receipt = load_receipt(mission, receipts_dir)
    prepare = functools.partial(prepare_fetch, mission, receipts_dir=receipts_dir,
                                selection=selection, experiments=experiments, state=state,
                                checkpoints=checkpoints, include=include, logs=logs,
                                destination=destination)
    again = lambda report: prepare(report=report)  # noqa: E731
    if not receipt.get("staged"):
        raise HpcError(f"{receipt['batch_id']} never reached the cluster ({receipt.get('status')}); "
                       "there is nothing to fetch")
    host, scheduler, _ = receipt_host(receipt, selection, report)
    if host.is_local and destination is None:
        if (place := launch_place(receipt)).problem:
            raise HpcError(f"{receipt['batch_id']} {place.refusal}; there is nothing to fetch from here")
        # Its results are already on this machine; copying needs a reason.
        return FetchPlan(receipt, host, results_here=receipt["batch_dir"], again=again)
    require_tools(*host.tools(transfer=True))
    ports = target_ports(host, report)
    executor = ports.executor
    bundle = get_scheduler(scheduler)
    batch_dir = receipt["batch_dir"]
    live = bundle.user_job_states(executor) if bundle.user_job_states else {}
    files = fetch_batches(executor, [batch_dir]).get(batch_dir)
    if problem := missing_files(receipt, files):
        raise HpcError(f"{problem} on {host}")
    rows = task_rows(receipt, files, live)
    tasks, skipped = fetching.select(receipt, rows, task_index(files.tables),
                                     experiments, state)
    if not tasks:
        # Each experiment's reason is the refusal's own (`HpcError.problems`).
        raise HpcError("no experiment to fetch", [f"{name}: {reason}" for name, reason in skipped])
    for name, reason in skipped:
        report.info(f"skip {name}: {reason}")
    listing = fetching.plan_files(executor, batch_dir, tasks, checkpoints, include)
    if logs:
        fetching.add_logs(executor, batch_dir, receipt, tasks, listing)
    local_root = (destination or fetch_destination(Path("."))) / receipt["batch_id"]
    present, present_bytes = fetching.already_here(listing, str(local_root))
    return FetchPlan(receipt, host, None, ports, tasks, listing, local_root, present, present_bytes,
                     again=again)


def fetch_sessions(plan: FetchPlan, *, report: Reporter,
                   cancellation: Cancellation | None = None) -> FetchResult:
    """Copy the prepared files here, verify each checkpoint, write the
    index. Prepared again first (PlanChanged when it would now copy other
    experiments or checkpoints), without the mission lock: fetching
    changes nothing of the mission, and a long copy would hold up a resume
    or a cancel."""
    from naavik.launcher.services import fetch as fetching

    if plan.results_here is not None:
        raise HpcError(f"{plan.receipt['batch_id']} ran on this machine; nothing to fetch")
    check(cancellation, "fetching")
    plan = _prepared_again(plan, report)
    check(cancellation, "copying the files")
    batch_dir = plan.receipt["batch_dir"]
    summary = plan.ports.transfer.fetch(batch_dir, sorted(plan.files), str(plan.local_root))
    verified = {}
    for task in plan.tasks:
        for relative, _ in task.checkpoints:
            check(cancellation, f"verifying checkpoint {relative}")
            problems = fetching.verify_checkpoint(str(plan.local_root / relative))
            verified[relative] = problems
            for problem in problems:
                report.warning(f"checkpoint {relative}: {problem}")
    index = fetching.write_index(str(plan.local_root), plan.receipt, str(plan.host), plan.tasks,
                                 verified, summary)
    return FetchResult(summary, verified, index)


# -- follow and logs -------------------------------------------------------------------


def follow_experiment(receipt_path: Path, receipt: dict, experiment: str, *,
                      write: Callable[[bytes], None], say: Callable[[str], None],
                      cancel: Callable[[], None], report: Reporter):
    """Follow one experiment of a launched mission to its end: its log, as
    it grows, to `write`; what happens to it to `say`; `cancel` is called
    when following is interrupted (see `services.follow`). Its outcome."""
    from naavik.launcher.ports.targets import target_of_receipt
    from naavik.launcher.scheduler import get_scheduler
    from naavik.launcher.services import control
    from naavik.launcher.services.follow import Follower
    from naavik.launcher.services.status import fetch_batches, task_rows

    executor = target_ports(target_of_receipt(receipt), report).executor
    bundle = get_scheduler(receipt["scheduler"])
    batch_dir = receipt["batch_dir"]
    tables = {}

    def rows():
        # The queue first, then the files: a task gone from the queue has
        # already written its record.
        live = queued_states(bundle, executor, receipt)
        files = fetch_batches(executor, [batch_dir]).get(batch_dir)
        if files is not None:
            tables.update(files.tables)
        # Re-read: a cancel is recorded in the receipt.
        return task_rows(json.loads(Path(receipt_path).read_text()), files, live)

    def log():
        if not tables:
            return None
        return f"{batch_dir}/{control.log_path(receipt, tables, experiment)}"

    def read(path, offset):
        result = executor.run(["sh", "-c", 'test -f "$1" && tail -c "+$2" "$1" || true',
                               "sh", path, str(offset + 1)])
        return result.stdout.encode()

    return Follower(task=experiment, rows=rows, log=log, read=read, cancel=cancel,
                    write=write, say=say).run()


@dataclass(frozen=True)
class ExperimentLog:
    host: Any
    executor: Any
    path: str
    #: The log's text, read where it is (`naavik.events.TextOutputStore`):
    #: `output.text` events a reader can follow like a session's events.
    output: Any


def experiment_log(mission: str, experiment: str, *, receipts_dir: Path | None,
                   selection: HostSelection, report: Reporter,
                   attempt: int | None = None) -> ExperimentLog:
    """Where an experiment's log is on its host (the latest attempt's, or
    `attempt`'s), the executor that reads it, and its text as a store."""
    from naavik import events
    from naavik.launcher.services import control

    _, data = load_receipt(mission, receipts_dir)
    found = mission_on_host(data, selection, report)
    relative = control.log_path(data, found.files.tables, experiment, attempt)
    path = f"{data['batch_dir']}/{relative}"
    return ExperimentLog(found.target, found.ports.executor, path,
                         events.TextOutputStore(found.ports.filesystem.byte_source(path)))


@dataclass(frozen=True)
class ExperimentEvents:
    host: Any
    #: The experiment's session directory on its host.
    session_dir: str
    #: The session's events, read where they are (`naavik.events.FileStore`).
    store: Any


def experiment_events(mission: str, experiment: str, *, receipts_dir: Path | None,
                      selection: HostSelection, report: Reporter) -> ExperimentEvents:
    """The events of an experiment's session on its host, read there: its
    latest session (a resumed attempt continues the same one)."""
    from naavik import events
    from naavik.session.session_events import SESSION_EVENTS_FILE

    found, session_dir = _experiment_session(mission, experiment, receipts_dir, selection, report)
    source = found.ports.filesystem.byte_source(f"{session_dir}/{SESSION_EVENTS_FILE}")
    return ExperimentEvents(found.target, session_dir, events.FileStore(source))


@dataclass(frozen=True)
class AnalysisOf:
    """Which analysis an experiment of a launch is, known from the launch
    itself: from the moment it exists, not once the experiment has ended."""

    #: The analysis session file it runs, as its mission file names it; None: not known.
    session_file: str | None
    #: The checkpoint it analyses (`services.receipt.analysed_checkpoints`): {mission, experiment, iteration}; None: not known.
    source: dict | None


def analysis_of(mission: str, experiment: str, *, receipts_dir: Path | None,
                selection: HostSelection, report: Reporter) -> AnalysisOf:
    """Which analysis `experiment` of `mission` is. Its session file is the
    one its record names when it ends: its launch's plan's."""
    import json

    from naavik.launcher.services.mission_file_versions import one_session_file
    from naavik.launcher.services.receipt import analysed_checkpoints

    _, data = load_receipt(mission, receipts_dir)
    file = one_session_file(data)
    if file is None:                                    # its recipes name their own: each task of the plan has its own
        found = mission_on_host(data, selection, report)
        try:
            plan = json.loads(found.ports.filesystem.read(f"{data['batch_dir']}/plan.json"))
            file = next((task.get("config_file") for task in plan["tasks"] if task["name"] == experiment), None)
        except (HpcError, OSError, ValueError, KeyError, TypeError, AttributeError):
            file = None
    return AnalysisOf(file, analysed_checkpoints(data).get(experiment))


def _experiment_session(mission: str, experiment: str, receipts_dir: Path | None,
                        selection: HostSelection, report: Reporter) -> tuple[Any, str]:
    """(the mission on its host, the experiment's latest session directory there)."""
    from naavik.launcher.services import control

    _, data = load_receipt(mission, receipts_dir)
    found = mission_on_host(data, selection, report)
    jobs = control.task_jobs(data, found.files.tables)
    if experiment not in jobs:
        raise NotFound(f"'{experiment}' is not an experiment of this launch "
                       f"(have: {', '.join(sorted(jobs))})")
    started = latest_sessions(found.ports.executor, data["batch_dir"], [experiment])
    if experiment not in started:          # not yet: its job is still waiting
        raise NotFound(f"{experiment} has not started a session on {found.target} yet "
                       f"({data['batch_dir']}/tasks/{experiment}/sessions)")
    return found, started[experiment]


#: Per experiment (after the launch's directory): its latest session directory's name, if it has one.
_LATEST_SESSIONS = r'''
d=$1; shift
for t in "$@"; do
  last=""
  for s in "$d/tasks/$t/sessions"/session_*; do [ -d "$s" ] && last=${s##*/}; done
  [ -n "$last" ] && printf '%s\t%s\n' "$t" "$last"
done
true
'''


def latest_sessions(executor, batch_dir: str, experiments: Sequence[str]) -> dict[str, str]:
    """Each of `experiments`' latest session directory in the launch's
    directory `batch_dir`, read in one command (`executor`'s); an experiment
    without a session yet (its job still waiting) is left out. Latest: the
    last by name (`session_*` names sort as they were made; a resumed attempt
    continues the same one)."""
    if not experiments:
        return {}
    result = executor.run(["env", "LC_ALL=C", "sh", "-c", _LATEST_SESSIONS, "sh", batch_dir, *experiments])
    if result.status != 0:
        raise HpcError(f"listing the sessions of {batch_dir} failed: {result.stderr.strip()}")
    found = dict(line.split("\t", 1) for line in result.stdout.splitlines() if "\t" in line)
    return {name: f"{batch_dir}/tasks/{name}/sessions/{session}" for name, session in found.items()}


def launch_progress(mission: str, *, receipts_dir: Path | None, selection: HostSelection,
                    report: Reporter):
    """How far each run of the launch is, as a stream
    (`services.launch_progress.LaunchProgressObserver`): every run's session
    events read where they run, all of them in one read a round, while the
    stream is read."""
    from naavik.launcher.services import control
    from naavik.launcher.services.launch_progress import LaunchProgressObserver
    from naavik.session.session_events import SESSION_EVENTS_FILE

    _, data = load_receipt(mission, receipts_dir)
    found = mission_on_host(data, selection, report)
    names = sorted(control.task_jobs(data, found.files.tables))
    executor, batch_dir = found.ports.executor, data["batch_dir"]

    def runs() -> dict[str, str]:
        return {name: f"{session}/{SESSION_EVENTS_FILE}"
                for name, session in latest_sessions(executor, batch_dir, names).items()}

    observer = LaunchProgressObserver(found.ports.filesystem.byte_source_batch(), runs, len(names))
    observer.observe()          # its first round now: a reader starts with every run's state
    return observer


# -- an experiment's session files -------------------------------------------------------

#: The most bytes of one session file the bridge reads (`experiment_file`).
MAX_SESSION_FILE_BYTES = 50 * 1024 * 1024
#: Unfinished data files (`data_recorder` renames each once written).
_UNFINISHED_SUFFIX = ".partial"


@dataclass(frozen=True)
class SessionFile:
    """A file of a session directory."""

    #: Relative to the session directory, `/`-separated.
    path: str
    size: int
    #: When it last changed (seconds since the epoch, on its host's clock).
    modified: float


@dataclass(frozen=True)
class ExperimentFiles:
    """An experiment's session files, as listed on its host."""

    host: Any
    session_dir: str
    #: By path; checkpoints (their own view) and unfinished data files left out.
    files: list[SessionFile]


@dataclass(frozen=True)
class ExperimentFile:
    """One session file and its bytes."""

    host: Any
    session_dir: str
    path: str
    content: bytes


def _listed(path: str) -> bool:
    """Whether a session directory's `path` is one of its files as listed:
    not in a checkpoints folder (as fetching leaves them out), not unfinished."""
    return (not any(part.startswith("checkpoints") for part in path.split("/")[:-1])
            and not path.endswith(_UNFINISHED_SUFFIX))


def experiment_files(mission: str, experiment: str, *, receipts_dir: Path | None,
                     selection: HostSelection, report: Reporter) -> ExperimentFiles:
    """The files of an experiment's latest session, listed on its host:
    regular files only (a link is not followed), by path."""
    found, session_dir = _experiment_session(mission, experiment, receipts_dir, selection, report)
    listing = found.ports.executor.run(["find", session_dir, "-type", "f", "-printf", "%P\\t%s\\t%T@\\n"])
    if listing.status != 0:
        raise HpcError(f"cannot list {session_dir} on {found.target}: {listing.stderr.strip()}")
    files = []
    for line in listing.stdout.splitlines():
        path, size, modified = line.rsplit("\t", 2)
        if _listed(path):
            files.append(SessionFile(path=path, size=int(size), modified=float(modified)))
    return ExperimentFiles(found.target, session_dir, sorted(files, key=lambda file: file.path))


def experiment_file(mission: str, experiment: str, path: str, *, receipts_dir: Path | None,
                    selection: HostSelection, report: Reporter,
                    max_bytes: int | None = None) -> ExperimentFile:
    """One file of an experiment's latest session, read on its host. Only a
    file `experiment_files` lists is read: `path` is relative, inside the
    session directory once links are resolved, and at most `max_bytes`
    (`MAX_SESSION_FILE_BYTES` when None)."""
    max_bytes = MAX_SESSION_FILE_BYTES if max_bytes is None else max_bytes
    parts = path.split("/")
    if not path or path.startswith("/") or any(part in ("", ".", "..") for part in parts):
        raise HpcError(f"a session file is a path inside its session directory; got {path!r}")
    if not _listed(path):
        raise NotFound(f"{path} is not a session file shown here (checkpoints and unfinished files are not)")
    found, session_dir = _experiment_session(mission, experiment, receipts_dir, selection, report)
    full = f"{session_dir}/{path}"
    resolved = found.ports.executor.run(["realpath", "-e", "--", session_dir, full])
    lines = resolved.stdout.splitlines()
    if resolved.status != 0 or len(lines) != 2:
        raise NotFound(f"{experiment} has no session file {path} on {found.target}")
    root, target = lines
    if not target.startswith(root.rstrip("/") + "/"):
        raise HpcError(f"{path} leads outside {experiment}'s session directory; it is not read")
    source = found.ports.filesystem.byte_source(target)
    stat = source.stat()
    if stat is None:
        raise NotFound(f"{experiment} has no session file {path} on {found.target}")
    content = source.read(0, max_bytes + 1) if stat[1] <= max_bytes else None
    if content is None or len(content) > max_bytes:      # (or it grew since)
        raise SessionFileTooLarge(f"{path} is more than the {max_bytes} bytes read at once; "
                                  f"fetch the mission to open it")
    return ExperimentFile(found.target, session_dir, path, content)


# -- one experiment ----------------------------------------------------------------------


@dataclass(frozen=True)
class ExperimentStep:
    """A step (setup, prepare-...) an experiment runs after."""

    #: Its state (`services.status.Row`), with its record.
    row: Any
    #: Its log, relative to the mission's directory; None when it has
    #: none (`services.control.step_log`).
    log: str | None

    @property
    def record(self) -> dict | None:
        """The record it wrote, when there is one."""
        return self.row.record


@dataclass(frozen=True)
class ExperimentDetail:
    """One experiment of a launched mission, as its host has it."""

    host: Any
    #: Its state (`services.status.Row`): values, overrides, attempt, record.
    row: Any
    #: The session config it ran (`tasks/<name>/config.yaml`), parsed; None
    #: when the host does not have it.
    config: dict | None
    #: That file's text, exactly as it is on the host (as the launcher
    #: compiled it for this experiment); None when the host does not have it.
    config_text: str | None
    #: The jobs that ran it, first attempt to latest (`services.control.TaskJob`).
    attempts: list
    #: Its complete checkpoints (`services.checkpoints.FoundCheckpoint`).
    checkpoints: list
    #: The steps it runs after, the first to run first.
    steps: list[ExperimentStep]
    #: What it runs: `analysis` or `training` (`services.receipt.experiment_kinds`); None: not known.
    kind: str | None = None
    #: What an analysis analyses: `{mission, experiment, iteration}`
    #: (`services.receipt.analysed_checkpoints`); None for a training, or when not known.
    analysed: dict | None = None

    @property
    def record(self) -> dict | None:
        """The record its state was read from, when there is one."""
        return self.row.record


def experiment_detail(mission: str, experiment: str, *, receipts_dir: Path | None,
                      selection: HostSelection, report: Reporter) -> ExperimentDetail:
    """An experiment's state, config, attempts and checkpoints, read on
    its host (and its queue); `NotFound` when the mission has no such
    experiment."""
    from naavik.launcher.services import control
    from naavik.launcher.services.checkpoints import find_checkpoints
    from naavik.launcher.services.status import steps_before, task_rows

    _, data = load_receipt(mission, receipts_dir)
    found = mission_on_host(data, selection, report)
    jobs = control.task_jobs(data, found.files.tables)
    if experiment not in jobs:
        raise NotFound(f"'{experiment}' is not an experiment of this launch "
                       f"(have: {', '.join(sorted(jobs))})")
    live = queued_states(found.scheduler, found.ports.executor, data)
    rows = {row.name: row for row in task_rows(data, found.files, live)}
    # An experiment is named <job>/<recipe>/<NNN>.
    before = steps_before(data["nodes"], f"group-{experiment.split('/', 1)[0]}")
    steps = [ExperimentStep(rows[name], control.step_log(data, name)) for name in before]
    listed = find_checkpoints(found.ports.executor, data["batch_dir"], [experiment], configs=True)
    checkpoints, configs = listed.checkpoints, listed.configs
    from naavik.launcher.services.receipt import analysed_checkpoints, experiment_kinds

    return ExperimentDetail(found.target, rows[experiment], configs.get(experiment),
                            configs.texts.get(experiment), jobs[experiment],
                            checkpoints[experiment], steps,
                            kind=(experiment_kinds(data) or {}).get(experiment),
                            analysed=analysed_checkpoints(data).get(experiment))


@dataclass(frozen=True)
class ExperimentCheckpoints:
    """One experiment of a mission, what it varied, and its complete
    checkpoints (`services.checkpoints.FoundCheckpoint`), by iteration."""

    experiment: str
    #: Its varied values, as its plan has them ([{address, value}]).
    variant: tuple
    checkpoints: tuple
    #: Its values of the settings other experiments of the mission vary and
    #: it does not ([{address, value}], `Task.fixed_settings`); empty in a plan
    #: compiled before plans said them.
    fixed_settings: tuple = ()

    @property
    def settings(self) -> list[dict]:
        """Its value of every setting the mission's experiments vary (what it
        varied, then what it fixed), as reports name them ([{label, value}])."""
        from naavik.launcher.services.status import labelled_settings

        return labelled_settings(self.variant, self.fixed_settings)


@dataclass(frozen=True)
class MissionCheckpoints:
    """A mission's experiments with their complete checkpoints, and where
    they were read."""

    mission: str
    where: str
    experiments: tuple[ExperimentCheckpoints, ...]


def mission_checkpoints(mission: str, *, receipts_dir: Path | None, selection: HostSelection,
                        report: Reporter, experiments: Sequence[str] = (),
                        fetched: str | os.PathLike | None = None) -> MissionCheckpoints:
    """Every complete checkpoint of a mission's experiments (those matching
    the globs `experiments`; none given: all), each with its iteration, the
    run's iterations and when it was written, from its manifest (no tensor is
    read). Read where the mission ran, read-only; `fetched`: from its copy
    brought back by `naavik fetch` into that folder instead, the host not
    asked."""
    import fnmatch

    from naavik.launcher.services.resume import task_index
    from naavik.launcher.services.source_mission import fetched_copy, read_checkpoints

    if fetched is not None:
        executor, mission_dir, names = fetched_copy(mission, fetched)
        where = f"from its fetched copy {mission_dir}"
    else:
        _, data = load_receipt(mission, receipts_dir)
        found = mission_on_host(data, selection, report)
        executor, mission_dir = found.ports.executor, data["batch_dir"]
        names = list(task_index(found.files.tables))
        where = f"on {found.target} (read-only)"
    if experiments:
        names = [name for name in names if any(fnmatch.fnmatchcase(name, glob) for glob in experiments)]
    found_checkpoints, variants, fixed = read_checkpoints(executor, mission_dir, names, mission)
    return MissionCheckpoints(mission, where, tuple(
        ExperimentCheckpoints(name, tuple(variants.get(name, ())), tuple(sorted(
            found_checkpoints.get(name, []), key=lambda item: (item.iteration is None, item.iteration or 0, item.path))),
            fixed.get(name, ()))
        for name in names))


# Failure triage ---------------------------------------------------------------------------------


_PATH = re.compile(r"""(?:~|\.{1,2})?/[^\s'"(),:]+""")
_HEX = re.compile(r"\b(?:0x)?(?=[0-9a-f]*\d)[0-9a-f]{8,}\b", re.IGNORECASE)
_NUMBER = re.compile(r"\b\d+(?:\.\d+)?\b")


def error_signature(error: str) -> str:
    """What an experiment's recorded `error` (a formatted exception) says,
    with what differs between experiments failing the same way masked: its
    last line (`Type: message`), with paths as `<path>`, hex ids as `<hex>`
    and numbers as `<n>`."""
    lines = [line.strip() for line in error.strip().splitlines() if line.strip()]
    last = lines[-1] if lines else ""
    return _NUMBER.sub("<n>", _HEX.sub("<hex>", _PATH.sub("<path>", last)))


@dataclass(frozen=True)
class FailedExperiment:
    experiment: str
    #: The attempt its state is about (None when its row does not say).
    attempt: int | None
    #: Its status row's state and detail (such as where its log is).
    state: str
    detail: str
    #: Its recorded error, whole; None when it has none.
    error: str | None


@dataclass(frozen=True)
class FailureGroup:
    """Experiments that failed the same way: the same error signature, or,
    without a recorded error, the same state."""

    signature: str
    experiments: list[FailedExperiment]


@dataclass(frozen=True)
class MissionFailures:
    mission: str
    #: The groups, the largest first (then in the order of their first experiment).
    groups: list[FailureGroup]
    #: Why the mission's experiments could not be read; then no group.
    problem: str | None = None


def _failed(state: str) -> bool:
    from naavik.launcher.services.status import TERMINAL_STATES

    return (state.startswith("failed") or state in ("ended without a record", "not started")
            or state in TERMINAL_STATES - {"completed", "cancelled"})


def mission_failures(mission: str, *, receipts_dir: Path | None, selection: HostSelection,
                     report: Reporter) -> MissionFailures:
    """A mission's failed experiments grouped by how they failed, from the
    same status `mission_status` reads (each one's record and state; no log
    is read)."""
    from naavik.launcher.actions.listing import mission_status
    from naavik.launcher.services.status import is_task

    status = mission_status(mission, receipts_dir=receipts_dir, selection=selection, report=report)
    if status.rows is None:
        return MissionFailures(status.receipt.get("batch_id", mission), [], status.problem)
    groups: dict[str, list[FailedExperiment]] = {}
    for row in status.rows:
        if not is_task(row, status.receipt) or not _failed(row.state):
            continue
        error = (row.record or {}).get("error") or None
        # Without an error (killed, or no record), the state says how: its exit
        # status, or the scheduler's ("timeout", "ended without a record").
        signature = (error_signature(error) if error else "") or row.state
        groups.setdefault(signature, []).append(
            FailedExperiment(row.name, row.attempt, row.state, row.detail, error))
    ordered = sorted(groups.items(), key=lambda item: -len(item[1]))      # stable: first seen first
    return MissionFailures(status.receipt.get("batch_id", mission),
                           [FailureGroup(signature, items) for signature, items in ordered])


# GPU-hours ------------------------------------------------------------------------------------


@dataclass(frozen=True)
class RunGpuHours:
    """One run (an attempt of an experiment) of a mission and its GPU time."""

    run_id: str
    experiment: str | None
    attempt: int
    #: The distinct GPUs its workers used (0: it ran on CPUs).
    gpus: int
    #: Its run state (`naavik.runs`): finished, failed, running, ended
    #: without a record...
    state: str
    #: GPUs x hours from its start to its end: its `finished` event; while
    #: running, now; ended without one, its last event. None when its
    #: record has no time to end it at.
    gpu_hours: float | None
    #: Whether `gpu_hours` ends somewhere other than its `finished` event.
    open_ended: bool


@dataclass(frozen=True)
class MissionGpuHours:
    mission: str
    #: The sum of its runs' known GPU-hours.
    gpu_hours: float
    runs: list[RunGpuHours]
    #: Its experiments with at least one recorded run.
    experiments_with_runs: int
    #: How many experiments it has (its receipt here); None without one.
    experiment_count: int | None
    #: Where its runs were read: the mission's records, else this machine's registry.
    registry: str


def gpus_used(run) -> int:
    """How many distinct GPUs a run's workers used (`runs.registry.Run`)."""
    used = set()
    for rank, facts in run.ranks.items():
        if str(facts.get("device") or "").startswith("cuda"):
            used.add(facts.get("uuid") or (facts.get("host"), facts.get("cuda_visible_devices"), facts.get("index"), rank))
    return len(used)


def run_hours(run) -> tuple[float | None, bool]:
    """(how long a run took, in hours: None when nothing of it says; whether it is open-ended: still running, or
    ended without saying when, counted to the last it recorded)."""
    from datetime import datetime, timezone

    from naavik.runs.registry import RUNNING

    def parsed(text):
        try:
            return datetime.fromisoformat(text)
        except (TypeError, ValueError):
            return None

    start = run.started
    finished = run.finished
    if finished is not None and parsed(finished.get("at")) is not None:
        return (parsed(finished["at"]) - start).total_seconds() / 3600, False
    if run.state == RUNNING:
        return (datetime.now(timezone.utc) - start).total_seconds() / 3600, True
    times = [time for time in (parsed(item.get("at")) for item in [*run.events, *run.ranks.values()]) if time]
    return ((max(times) - start).total_seconds() / 3600, True) if times else (None, True)


def mission_gpu_hours(mission: str, *, receipts_dir: Path | None, registry: Path | None = None,
                      selection: HostSelection | None = None, report: Reporter | None = None) -> MissionGpuHours:
    """The GPU time of every run of `mission` (every attempt: those recorded
    with it on its host, and those in this machine's run registry,
    `mission_runs`): per run, the distinct GPUs its workers used x its
    hours. It says how many of the mission's experiments have a run, so one
    that could not be read is never counted as none."""
    from naavik.launcher.actions.mission_runs import mission_runs
    from naavik.launcher.actions.reporting import OperationReporter
    from naavik.launcher.names import check_mission_id

    if problem := check_mission_id(mission, "the mission"):
        raise HpcError(problem)
    report = report if report is not None else OperationReporter()
    count = None
    try:
        count = load_receipt(mission, receipts_dir)[1].get("task_count")
    except (NotFound, HpcError):
        from naavik.runs.registry import registry_dir

        if registry is None and registry_dir() is None:
            raise RegistryOff("the run registry is turned off on this machine, so no run's GPU time is recorded") from None
    found = []
    with mission_runs(mission, receipts_dir=receipts_dir, selection=selection or HostSelection(), report=report,
                      registry=registry) as recorded:
        for problem in recorded.problems:
            report.warning(problem)
        for run in recorded.runs:
            launch = run.launch
            hours, open_ended = run_hours(run)
            gpus = gpus_used(run)
            found.append(RunGpuHours(run.run_id, launch.get("task"), int(launch.get("attempt") or 1), gpus, run.state,
                                     None if hours is None else gpus * hours, open_ended))
        where = recorded.where
    found.sort(key=lambda item: (item.experiment or "", item.attempt, item.run_id))
    return MissionGpuHours(mission, sum(item.gpu_hours or 0.0 for item in found), found,
                           len({item.experiment for item in found}), count if isinstance(count, int) else None, where)


# Disk use -------------------------------------------------------------------------------------

#: Sizes in KiB, one `du -sk` line each: the mission's directory, then each
#: experiment's (`tasks/<job>/<recipe>/<n>`). Exit 3: no such directory.
_DISK_USE = r'''cd "$1" 2>/dev/null || exit 3
du -sk . 2>/dev/null
for d in tasks/*/*/*; do [ -d "$d" ] && du -sk "$d" 2>/dev/null; done
exit 0'''


@dataclass(frozen=True)
class ExperimentDiskUse:
    experiment: str
    kib: int


@dataclass(frozen=True)
class MissionDiskUse:
    mission: str
    host: str
    batch_dir: str
    #: The whole mission directory (its experiments, setup and logs).
    kib: int | None
    experiments: list[ExperimentDiskUse]
    #: Why it could not be read (its directory gone); None when it was.
    problem: str | None = None


def mission_disk_use(mission: str, *, receipts_dir: Path | None, selection: HostSelection,
                     report: Reporter) -> MissionDiskUse:
    """How much disk a mission takes on its host, read there in one
    read-only command (`du -sk`): its directory and each experiment's,
    the largest first."""
    _, receipt = load_receipt(mission, receipts_dir)
    host, _, _ = receipt_host(receipt, selection, report)
    require_tools(*host.tools(transfer=False))
    batch_dir = receipt["batch_dir"]
    result = target_ports(host, report).executor.run(["sh", "-c", _DISK_USE, "sh", batch_dir])
    if result.status == 3:
        return MissionDiskUse(mission, str(host), batch_dir, None, [], f"{batch_dir} is not on {host}")
    if result.status != 0:
        raise HpcError(f"reading the disk use of {batch_dir} on {host} failed: {result.stderr.strip()}")
    total, experiments = None, []
    for line in result.stdout.splitlines():
        size, _, path = line.partition("\t")
        if not size.isdigit():
            continue
        if path == ".":
            total = int(size)
        elif path.startswith("tasks/"):
            experiments.append(ExperimentDiskUse(path.removeprefix("tasks/"), int(size)))
    experiments.sort(key=lambda item: (-item.kib, item.experiment))
    return MissionDiskUse(mission, str(host), batch_dir, total, experiments)
