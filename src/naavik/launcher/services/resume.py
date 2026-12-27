"""`resume`: continue a batch's unfinished tasks from their checkpoints, as a
new attempt in the same batch directory.

The engine already resumes a session exactly (`--resume-session`: weights,
optimizer, RNG, data position, and the sampler seed saved in the
checkpoint); this module decides which tasks to resume and from which
checkpoint, checks the cluster can still run them, renders one job array
per group with the same environment and task wrapper (so the early-stop
signal, logs, and records work as in the first attempt), and submits them
under the receipt's transactional rules (building block B11).

Attempt 1 is the original submission; later attempts are recorded in the
receipt's `attempts` list and as nodes `group-<group>.resume-<n>` carrying
`attempt`, `group`, and the array `tasks` they ran.
"""

from __future__ import annotations

import json
import posixpath
from dataclasses import dataclass, field
from datetime import datetime, timezone

from naavik.launcher import task_module
from naavik.launcher.compile.plan import ExecutionContext, JobNode
from naavik.launcher.config.schema import Resources, parse_size, parse_walltime
from naavik.launcher.config.topology import parse_engine_options
from naavik.launcher.errors import HpcError
from naavik.launcher.ports import SubmissionFailed, SubmissionUncertain
from naavik.launcher.remote import preflight
from naavik.launcher.remote.lease import KeyMismatch, check_marker
from naavik.launcher.scheduler import get_scheduler, scheduler_of, script_path
from naavik.launcher.services import checked_facts
from naavik.launcher.services.checkpoints import (
    FoundCheckpoint,
    find_checkpoints,
    newest,
)
from naavik.launcher.services.status import TERMINAL_STATES, Row, cancelled_on_its_own, is_task, steps_before

#: Task states resumed by default; failed tasks only when named or asked for.
DEFAULT_STATES = ("interrupted", "ended without a record")
#: The checkpoint of a task that `--restart` runs again from its config.
RESTART = "-"


class ResumeError(HpcError):
    pass


@dataclass
class Candidate:
    task: str
    group: str
    index: int
    state: str
    checkpoint: str | None = None       # absolute path on the cluster
    iteration: int | None = None
    max_iterations: int | None = None
    reason: str | None = None           # why it cannot be resumed
    #: True when the reason is only that there is no checkpoint to resume
    #: from (`--restart` then runs the task again from its config).
    no_checkpoint: bool = False
    #: What its state says more, as status read it (empty when nothing).
    detail: str = ""

    @property
    def restarts(self) -> bool:
        return self.checkpoint == RESTART


@dataclass
class GroupAttempt:
    group: str
    node: JobNode
    tasks: list[Candidate]
    table_path: str
    table: str
    script_path: str
    script: str = ""
    #: An extension's overrides file (`--extend`) and its text; None for a resume.
    extension_path: str | None = None
    extension: str | None = None


@dataclass
class ResumePlan:
    attempt: int
    chosen: list[Candidate]
    skipped: list[Candidate]
    groups: list[GroupAttempt] = field(default_factory=list)
    #: An extension's overrides (PATH=VALUE); empty for a resume.
    overrides: tuple[str, ...] = ()


# Selection ------------------------------------------------------------------------


def task_index(tables: dict[str, str]) -> dict[str, tuple[str, int]]:
    """Task name -> (group, array index), from the groups' task tables."""
    found = {}
    for group, table in tables.items():
        for line in table.splitlines()[1:]:
            index, task = line.split("\t")[:2]
            found[task] = (group, int(index))
    return found


def active_jobs(receipt: dict, live: dict) -> list[str]:
    """This batch's jobs (any attempt) still in the scheduler's queue."""
    refs = [node["job_ref"] for node in receipt["nodes"].values() if node.get("job_ref")]
    return sorted(element for element, state in live.items() if state not in TERMINAL_STATES
                  and any(element == ref or element.startswith(f"{ref}_") for ref in refs))


def _not_ended(receipt: dict, rows: list[Row], index: dict[str, tuple[str, int]],
               names: list[str]) -> list[str]:
    """Why each of `names` cannot be submitted again yet, whatever else its
    launch still runs: its own job element is in the queue (a second one
    would write into its directory), or a step its job runs after is (an
    attempt's job waits for none, so it would start too early)."""
    tasks = {row.name: row for row in rows if is_task(row, receipt)}
    steps = {row.name: row for row in rows if not is_task(row, receipt)}
    problems = []
    for name in names:
        if name not in tasks or name not in index:
            continue                                 # not of this launch: said where it is selected
        row = tasks[name]
        if row.live:
            problems.append(f"'{name}' is still {row.state} ({row.detail}); cancel it, or wait until it ends")
            continue
        if row.in_queue:
            problems.append(f"'{name}' has stopped ({row.state}) but its job is still ending; try again once it has")
            continue
        job = f"group-{index[name][0]}"
        # A receipt from before they were recorded does not say which: any may be.
        before = steps_before(receipt["nodes"], job) if "depends_on" in receipt["nodes"][job] else list(steps)
        problems += [f"'{name}' runs after {step}, which is still {steps[step].state}; wait until it ends"
                     for step in before if step in steps and steps[step].in_queue]
    return problems


def select_tasks(receipt: dict, rows: list[Row], index: dict[str, tuple[str, int]],
                 names: list[str] | None = None, include_failed: bool = False) -> list[Candidate]:
    """The tasks to resume: the named ones, or every task in DEFAULT_STATES,
    each cancelled with its launch before it ran (`_never_ran`), and failed
    ones with `include_failed`. A finished task is never resumed, and a
    named one only when its own job and the steps before it have ended
    (`_not_ended`); without names, the launch's jobs have (`active_jobs`)."""
    tasks = {row.name: row for row in rows if is_task(row, receipt) and row.name in index}
    states = {name: row.state for name, row in tasks.items()}
    details = {name: row.detail for name, row in tasks.items()}
    if names:
        problems = []
        for name in names:
            if name not in states:
                problems.append(f"'{name}' is not an experiment of this launch")
            elif states[name] == "done":
                problems.append(f"'{name}' finished (done); a finished experiment is not resumed")
        problems += _not_ended(receipt, rows, index, [name for name in dict.fromkeys(names) if states.get(name) != "done"])
        if problems:
            raise ResumeError("cannot resume: " + "; ".join(problems))
        chosen = list(dict.fromkeys(names))
    else:
        chosen = [name for name, row in tasks.items()
                  if row.state in DEFAULT_STATES or _never_ran(receipt, row)
                  or (include_failed and row.state.startswith("failed"))]
    return [Candidate(name, *index[name], states[name], detail=details[name]) for name in chosen]


def _never_ran(receipt: dict, row: Row) -> bool:
    """Cancelled with its launch (or its job) before its session wrote a
    record: nothing it did is lost by running it again, as one that ended
    without a record. One cancelled on its own (`cancel --task`) was meant
    to stop, so it is resumed only when named."""
    return (row.state == "cancelled" and row.record is None
            and not cancelled_on_its_own(receipt, row.name, row.attempt or 1))


def left_cancelled(receipt: dict, rows: list[Row], index: dict[str, tuple[str, int]]) -> str:
    """What a resume that chose nothing says of the cancelled experiments it
    left (`select_tasks` without names): one cancelled by itself, or after it
    started, is resumed when named. Empty when there is none."""
    left = [row.name for row in rows if is_task(row, receipt) and row.name in index
            and row.state == "cancelled" and not _never_ran(receipt, row)]
    return f". Cancelled by itself or after it started, so resumed only when named: {', '.join(left)}" if left else ""


def select_finished(receipt: dict, rows: list[Row], index: dict[str, tuple[str, int]],
                    names: list[str] | None = None) -> list[Candidate]:
    """The tasks to extend: the named ones, each finished (done) and its own
    job ended (`_not_ended`), or every finished task."""
    states = {row.name: row.state for row in rows if is_task(row, receipt) and row.name in index}
    details = {row.name: row.detail for row in rows if row.name in states}
    if names:
        problems = [f"'{name}' is not an experiment of this launch" if name not in states else
                    f"'{name}' has not finished ({states[name]}); only a finished experiment is "
                    "extended (resume one that stopped)"
                    for name in names if states.get(name) != "done"]
        problems += _not_ended(receipt, rows, index, [name for name in dict.fromkeys(names) if states.get(name) == "done"])
        if problems:
            raise ResumeError("cannot extend: " + "; ".join(problems))
        chosen = list(dict.fromkeys(names))
    else:
        chosen = [name for name, state in states.items() if state == "done"]
    return [Candidate(name, *index[name], states[name], detail=details[name]) for name in chosen]


def last_attempts(receipt: dict, tasks) -> dict[str, int]:
    """Each of `tasks`'s last attempt in the receipt: the latest that
    submitted it again, else 1 (the launch)."""
    last = {task: 1 for task in tasks}
    for attempt in receipt.get("attempts", []):
        for task in attempt.get("tasks", {}):
            if task in last:
                last[task] = max(last[task], int(attempt["attempt"]))
    return last


def parse_extension(overrides) -> tuple[str, ...]:
    """An extension's overrides, checked as the engine reads them
    (`PATH=VALUE`, an OmegaConf dot-list, no interpolation); ResumeError
    naming each that does not read."""
    from omegaconf import OmegaConf

    from naavik.config_files import check_no_interpolation

    given = tuple(overrides)
    if not given:
        raise ResumeError("an extension needs at least one override (PATH=VALUE), such as "
                          "session_config.max_iterations=5000")
    problems = []
    for item in given:
        path, equals, _ = item.partition("=")
        if not equals or not path.strip():
            problems.append(f"'{item}' is not PATH=VALUE")
            continue
        try:
            OmegaConf.from_dotlist([item])
            check_no_interpolation([item], "an override")
        except Exception as error:      # OmegaConf's grammar errors, and interpolation, vary in type
            problems.append(f"'{item}': {error}")
    if problems:
        raise ResumeError("cannot extend: " + "; ".join(problems))
    return given


def extended_max_iterations(overrides) -> int | None:
    """The `session_config.max_iterations` an extension sets, or None."""
    for item in reversed(tuple(overrides)):
        path, _, value = item.partition("=")
        if path.strip() == "session_config.max_iterations":
            try:
                return int(value)
            except ValueError:
                raise ResumeError(f"'{item}': max_iterations is a whole number") from None
    return None


def check_extensions(candidates: list[Candidate], overrides) -> None:
    """Give each candidate (its checkpoint chosen) the reason it cannot be
    extended: a new `max_iterations` not above its checkpoint's iteration,
    or no new run length while its checkpoint is at its end. A new
    `epochs` is counted by the restored data manager, so it is not checked
    here."""
    target = extended_max_iterations(overrides)
    new_epochs = any(item.partition("=")[0].strip() == "session_config.epochs" for item in overrides)
    for candidate in candidates:
        if candidate.reason is not None or candidate.iteration is None:
            continue
        if target is not None and target <= candidate.iteration:
            candidate.reason = (f"its checkpoint is at iteration {candidate.iteration}; "
                                f"max_iterations={target} would not extend it")
        elif (target is None and not new_epochs and candidate.max_iterations is not None
              and candidate.iteration >= candidate.max_iterations):
            candidate.reason = (f"its checkpoint is at iteration {candidate.iteration}, the run's end; "
                                "raise session_config.max_iterations (or epochs) to extend it")


# Checkpoints ----------------------------------------------------------------------

def _has_key(value, key: str) -> bool:
    if isinstance(value, dict):
        return key in value or any(_has_key(item, key) for item in value.values())
    if isinstance(value, list):
        return any(_has_key(item, key) for item in value)
    return False


def _max_iterations(config: dict | None) -> int | None:
    """The configured iterations, for a checkpoint whose manifest does not
    record the run's total; None when unknown, which includes a length given
    in epochs: those resolve against the dataset, on the cluster."""
    try:
        session_config = config["sessions"][0]["session_config"]
    except (KeyError, IndexError, TypeError):
        return None
    if not isinstance(session_config, dict) or "epochs" in session_config:
        return None
    try:
        return int(session_config["max_iterations"])
    except (KeyError, TypeError, ValueError):
        return None


def choose_checkpoints(candidates: list[Candidate], checkpoints, configs,
                       overrides: dict[str, FoundCheckpoint] | None = None, *,
                       extending: bool = False) -> None:
    """Fill each candidate's checkpoint (the newest complete one, by
    iteration) and the run's total iterations, or the reason it cannot be
    resumed. The total is the one the checkpoint's manifest records -- what
    the run actually resolved to, epochs and extensions included -- and the
    task config's `max_iterations` only for a manifest without one."""
    overrides = overrides or {}
    for candidate in candidates:
        config = configs.get(candidate.task)
        candidate.max_iterations = _max_iterations(config)
        if candidate.task in overrides:
            found = overrides[candidate.task]
        else:
            found = newest(checkpoints.get(candidate.task, []))
            if found is None:
                candidate.no_checkpoint = True
                session = (config or {}).get("sessions", [{}])[0] if config else {}
                if not _has_key(session, "checkpointer"):
                    candidate.reason = "no checkpoint: the experiment's config has no checkpointer"
                elif _has_key(session, "checkpoints_dir"):
                    candidate.reason = ("no checkpoint under the experiment's sessions directory (an "
                                        "explicit checkpoints_dir is not searched; pass "
                                        "--checkpoint NAME=PATH)")
                else:
                    candidate.reason = "no complete checkpoint was written yet"
                continue
        candidate.checkpoint, candidate.iteration = found.path, found.iteration
        if found.total_iterations is not None:
            candidate.max_iterations = found.total_iterations
        # An extension sets the run's length anew (`check_extensions`).
        if (not extending and candidate.max_iterations is not None and candidate.iteration is not None
                and candidate.iteration >= candidate.max_iterations):
            candidate.reason = (f"its checkpoint is at iteration {candidate.iteration}, the "
                                "run's total iterations: nothing is left to run")


def _manifest_count(manifest, key: str) -> int | None:
    value = manifest.get(key) if isinstance(manifest, dict) else None
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def explicit_checkpoints(filesystem, batch_dir: str, given: list[str]) -> dict[str, FoundCheckpoint]:
    """`NAME=PATH` arguments: each a complete checkpoint inside the batch."""
    chosen = {}
    for item in given:
        name, separator, path = item.partition("=")
        if not separator or not name or not path:
            raise ResumeError(f"--checkpoint {item!r} must be NAME=PATH")
        path = path if posixpath.isabs(path) else f"{batch_dir}/{path}"
        path = posixpath.normpath(path)
        if not path.startswith(batch_dir.rstrip("/") + "/"):
            raise ResumeError(f"--checkpoint {item!r}: {path} is outside the mission directory")
        if path.endswith(".tmp"):
            raise ResumeError(f"--checkpoint {item!r}: {path} is an incomplete checkpoint")
        manifest = filesystem.read(f"{path}/manifest.json")
        if manifest is None:
            raise ResumeError(f"--checkpoint {item!r}: {path} is not a complete checkpoint "
                              "(no manifest.json)")
        try:
            described = json.loads(manifest)
        except ValueError:
            raise ResumeError(f"--checkpoint {item!r}: {path}/manifest.json is not valid JSON") from None
        chosen[name] = FoundCheckpoint(
            path, _manifest_count(described, "iteration"),
            _manifest_count(described, "total_iterations"),
        )
    return chosen


# The cluster side --------------------------------------------------------------------


def context_from_json(data: dict) -> ExecutionContext:
    return ExecutionContext(
        phase=data["phase"], interpreter=data["interpreter"], environment=data["environment"],
        working_directory=data["working_directory"], pythonpath=tuple(data["pythonpath"]),
        set_variables=tuple(tuple(item) for item in data["set_variables"]),
        unset_variables=tuple(data["unset_variables"]), hooks=tuple(data["hooks"]),
        path_prepend=tuple(data.get("path_prepend", ())), launcher=tuple(data.get("launcher", ())),
    )


def read_plan(filesystem, batch_dir: str) -> dict:
    data = filesystem.read(f"{batch_dir}/plan.json")
    if data is None:
        raise ResumeError(f"{batch_dir}/plan.json is missing on the cluster")
    return json.loads(data)


def plan_dialect(plan: dict):
    """The scheduler dialect with the settings the batch was rendered with
    (account, QoS, partitions...), not the profile's current ones."""
    from naavik.launcher.config.schema import _Reader
    from naavik.launcher.errors import Problems

    raw = plan.get("scheduler_settings")
    if not raw:
        raise ResumeError(f"{plan['batch_id']} was launched before missions recorded what resume "
                          "needs (its scheduler settings in plan.json); launch a new mission")
    bundle = get_scheduler(plan["scheduler"])
    problems = Problems()
    settings = bundle.parse_settings(raw, "plan.json scheduler_settings", problems, _Reader,
                                     names="plan")
    if problems:
        raise ResumeError(f"plan.json scheduler settings are not valid: {problems}")
    return bundle.dialect(settings)


def restart_without_checkpoint(candidates: list[Candidate]) -> list[Candidate]:
    """`--restart`: the candidates with no checkpoint run again from their
    config (a fresh session, as attempt N). Returns them."""
    restarted = [candidate for candidate in candidates if candidate.no_checkpoint]
    for candidate in restarted:
        candidate.checkpoint, candidate.iteration, candidate.reason = RESTART, 0, None
    return restarted


#: Full preflights running now, by host and launch: they are slow, and each
#: click of Retry would start another beside the first.
_PREFLIGHTS = checked_facts.SharedCalls()


def _preflight_problems(plan: dict, facts: dict, *, restart: bool, extend: bool) -> list[str]:
    problems = preflight.compare(facts, plan["preflight"], f"{plan['batch_dir']}/source")
    capabilities = facts.get("capabilities") or []
    if "resume" not in capabilities:
        problems.append("the mission's naavik.hpc predates resume (its task entry "
                        "point has no --resume); launch a new mission with a newer framework")
    elif extend and "extend" not in capabilities:
        problems.append("the mission's framework predates extending a finished experiment "
                        "(--extend); launch a new mission with a newer framework to extend it")
    elif restart and "restart" not in capabilities:
        problems.append("the mission's framework predates restarting an experiment without a "
                        "checkpoint (--restart); resume only experiments with checkpoints, or "
                        "launch a new mission with a newer framework")
    return problems


def _full_preflight(plan: dict, executor) -> dict:
    """The facts, asked of the mission's environment itself."""
    group = next(node for node in plan["nodes"] if node["kind"] == "task_set")
    context = context_from_json(group["context"])
    result = executor.run([context.interpreter, "-m", task_module(plan["protocol_version"]),
                           "--preflight", f"{plan['batch_dir']}/plan.json"], context)
    try:
        return json.loads(result.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise ResumeError(f"the environment cannot run {task_module(plan['protocol_version'])} "
                          f"(exit {result.status}): {result.stderr.strip()[-2000:]}") from None


def check_cluster(plan: dict, filesystem, executor, *, restart: bool = False,
                  extend: bool = False, checked: dict | None = None, host: str | None = None) -> dict:
    """The source, the environment, and a remote side that can resume; the
    facts it went by. Facts found before are enough while the source is as
    it was staged: `checked` (this action's own, when it is prepared again)
    or those kept with the launch. A full preflight is run when there are
    none, or they would refuse."""
    batch_dir = plan["batch_dir"]
    if not filesystem.exists(f"{batch_dir}/source"):
        raise ResumeError(f"the mission's source checkout {batch_dir}/source is gone; launch a new mission")
    environment = plan["environment"]
    if environment.get("managed"):
        try:
            ready = check_marker(filesystem, environment["location"], environment["key"])
        except KeyMismatch as error:
            raise ResumeError(str(error)) from None
        if not ready:
            raise ResumeError(f"the mission's environment {environment['location']} is no longer "
                              "ready (deleted or purged); launch a new mission")
    known = checked or checked_facts.kept(filesystem, plan)
    known = checked_facts.still_true(known, plan, executor) if known else None
    if known and not _preflight_problems(plan, known, restart=restart, extend=extend):
        return known
    facts = _PREFLIGHTS.call((host, batch_dir), lambda: _full_preflight(plan, executor))
    if problems := _preflight_problems(plan, facts, restart=restart, extend=extend):
        raise ResumeError("the host cannot resume this launch:\n"
                          + "\n".join(f"- {problem}" for problem in problems))
    checked_facts.keep(filesystem, plan, facts)
    return facts


# Rendering ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ResourceChanges:
    walltime: str | None = None
    cpus: int | None = None
    memory: str | None = None
    max_parallel: int | None = None

    def check(self) -> None:
        if self.walltime is not None and parse_walltime(self.walltime) is None:
            raise ResumeError(f"--walltime must be [D-]HH:MM:SS; got {self.walltime!r}")
        if self.memory is not None and parse_size(self.memory) is None:
            raise ResumeError(f"--memory must be a size such as 64G; got {self.memory!r}")
        for name in ("cpus", "max_parallel"):
            value = getattr(self, name)
            if value is not None and value < 1:
                raise ResumeError(f"--{name.replace('_', '-')} must be at least 1")


def build_attempt(plan: dict, receipt: dict, chosen: list[Candidate], dialect,
                  changes: ResourceChanges, overrides: tuple[str, ...] = ()) -> ResumePlan:
    """One array per group with chosen tasks, rendered like the first
    attempt; with `overrides`, an extension (each task's session extended
    from its checkpoint with them)."""
    changes.check()
    attempt = 1 + max([item.get("attempt", 1) for item in receipt.get("attempts", [])] or [1])
    timeout, _ = parse_engine_options(tuple(plan["engine_options"]))
    batch_id, batch_dir = plan["batch_id"], plan["batch_dir"]
    result = ResumePlan(attempt, chosen, [], overrides=tuple(overrides))
    by_group: dict[str, list[Candidate]] = {}
    for candidate in chosen:
        by_group.setdefault(candidate.group, []).append(candidate)
    for group, tasks in sorted(by_group.items()):
        node_json = next((n for n in plan["nodes"] if n["id"] == f"group-{group}"), None)
        if node_json is None or not node_json.get("resources"):
            raise ResumeError(f"{batch_id} was launched before missions recorded what resume "
                              "needs (job resources in plan.json); launch a new mission")
        raw = node_json["resources"]
        walltime = changes.walltime or raw["walltime"]     # None: no limit
        resources = Resources(
            walltime=walltime,
            walltime_seconds=parse_walltime(walltime) if walltime else None,
            gpus=raw["gpus"], cpus=changes.cpus or raw["cpus"],
            memory=changes.memory or raw["memory"],
            scheduler_options=raw.get("scheduler_options") or {},
            min_gpus=raw.get("min_gpus") or 0,
        )
        problems = dialect.check_resources(resources, f"job '{group}'")
        if problems:
            raise ResumeError("; ".join(problems))
        stop_grace = node_json.get("stop_grace_seconds", 0)
        lead = dialect.signal_lead(timeout, stop_grace)
        if resources.walltime_seconds is not None and lead >= resources.walltime_seconds:
            raise ResumeError(f"job '{group}': the shutdown signal lead ({lead}s) is not "
                              f"shorter than the walltime ({walltime})")
        node = JobNode(
            id=f"group-{group}.resume-{attempt}", kind="task_set", location="job",
            depends_on=(), context=context_from_json(node_json["context"]),
            resources=resources, group=group, task_count=len(tasks),
            max_parallel=changes.max_parallel or node_json.get("max_parallel"),
            stop_grace_seconds=stop_grace,
        )
        table_path = f"{batch_dir}/groups/{group}/resume-{attempt}.tsv"
        extension_path = f"{batch_dir}/groups/{group}/extend-{attempt}.json" if overrides else None
        table = "\n".join(["index\ttask\tcheckpoint\titeration"] + [
            f"{task.index}\t{task.task}\t{task.checkpoint}\t{task.iteration}" for task in tasks
        ]) + "\n"
        command = [
            node.context.interpreter, "-m", task_module(plan["protocol_version"]),
            "--config", "{config}", "--record", "{record}", "--plan", f"{batch_dir}/plan.json",
            "--resume", "{checkpoint}", "--attempt", str(attempt),
            *(["--extend", extension_path] if extension_path else []), *plan["engine_options"],
        ]
        script = dialect.render(node, batch_id, batch_dir, command, lead,
                                array_indices=[task.index for task in tasks],
                                resume_table=table_path)
        result.groups.append(GroupAttempt(
            group, node, tasks, table_path, table,
            f"{batch_dir}/{script_path(scheduler_of(plan), node)}", script,
            extension_path, json.dumps(list(overrides)) if overrides else None,
        ))
    return result


# Submission ---------------------------------------------------------------------------


def submit_attempt(receipt, plan: ResumePlan, filesystem, submitter, *,
                   submitted_from: str | None = None, progress=lambda message: None) -> dict:
    """Stage and submit the attempt; record it in `receipt` (a `Receipt`
    mirrored to the cluster). Returns the attempt's entry. Follows B11: the
    receipt is written before and after each submission; a definite failure
    cancels this attempt's earlier jobs; an uncertain outcome needs
    reconciliation; Ctrl-C cancels what this attempt submitted."""
    entry = {
        "attempt": plan.attempt,
        "created": datetime.now(timezone.utc).isoformat(),
        "submitted_from": submitted_from,
        "resources": {g.group: {"walltime": g.node.resources.walltime, "cpus": g.node.resources.cpus,
                                "memory": g.node.resources.memory, "max_parallel": g.node.max_parallel}
                      for g in plan.groups},
        "kind": "extend" if plan.overrides else "resume",
        **({"overrides": list(plan.overrides)} if plan.overrides else {}),
        "tasks": {task.task: {"group": task.group, "index": task.index,
                              "checkpoint": task.checkpoint, "iteration": task.iteration}
                  for task in plan.chosen},
        "nodes": [g.node.id for g in plan.groups],
        "status": "submitting",
        "error": None,
    }
    # The table and script go to the cluster first: if writing them fails,
    # nothing is recorded and nothing was submitted (a later resume reuses
    # this attempt number and overwrites them).
    try:
        for g in plan.groups:
            filesystem.write(g.table_path, g.table.encode())
            if g.extension_path is not None:
                filesystem.write(g.extension_path, g.extension.encode())
            filesystem.write(g.script_path, g.script.encode())
    except Exception as error:
        raise ResumeError(f"could not write attempt {plan.attempt}'s job scripts to the cluster: "
                          f"{type(error).__name__}: {error}; nothing was submitted") from error
    data = receipt.data
    hint = scheduler_of(data).reconcile_hint
    data.setdefault("attempts", []).append(entry)
    for g in plan.groups:
        data["nodes"][g.node.id] = {
            "status": "pending", "job_name": f"{data['batch_id']}.{g.node.id}", "job_ref": None,
            "depends_on": [], "cancel": None,
            "attempt": plan.attempt, "group": g.group, "tasks": [task.index for task in g.tasks],
        }
    receipt.save()

    submitted: list[tuple[str, str]] = []

    def cancel_submitted():
        for node_id, job_ref in reversed(submitted):
            try:
                outcome = submitter.cancel(job_ref)
                receipt.node_cancelled(node_id, outcome.ok, outcome.detail)
            except Exception as error:  # recorded, never swallowed
                receipt.node_cancelled(node_id, False, f"{type(error).__name__}: {error}")

    def finish(status: str, error: str | None = None):
        entry["status"], entry["error"] = status, error
        receipt.save()

    current = None
    try:
        for g in plan.groups:
            current = g.node.id
            receipt.node_submitting(current)
            job_ref = submitter.submit(g.node, g.script_path, [])
            receipt.node_submitted(current, job_ref)
            submitted.append((current, job_ref))
            progress(f"submitted {current} as job {job_ref} ({len(g.tasks)} experiment(s))")
            current = None
    except SubmissionUncertain as error:
        receipt.node_unknown(current)
        cancel_submitted()
        name = data["nodes"][current]["job_name"]
        finish("needs reconciliation", f"submitting {current} had an uncertain outcome ({error}); "
                                       f"check with: {hint(name)}")
        raise ResumeError(entry["error"]) from error
    except SubmissionFailed as error:
        data["nodes"][current]["status"] = "refused"
        cancel_submitted()
        finish("failed", f"submitting {current} failed: {error}")
        raise ResumeError(entry["error"]) from error
    except Exception as error:
        # Anything else (a transport error, a bug): the submission in flight may
        # or may not have been accepted.
        if current is not None:
            receipt.node_unknown(current)
        cancel_submitted()
        where = f"submitting {current}" if current else "the attempt"
        name = data["nodes"][current]["job_name"] if current else None
        finish("needs reconciliation" if current else "failed",
               f"{where} failed unexpectedly ({type(error).__name__}: {error})"
               + (f"; check with: {hint(name)}" if name else ""))
        raise ResumeError(entry["error"]) from error
    except KeyboardInterrupt:
        if current is not None:
            receipt.node_unknown(current)
        cancel_submitted()
        if current is not None:
            finish("needs reconciliation", f"interrupted while submitting {current}; check with: "
                                           f"{hint(data['nodes'][current]['job_name'])}")
        else:
            finish("failed", "interrupted (Ctrl-C); no jobs of this attempt left submitted")
        raise
    finish("submitted")
    return entry
