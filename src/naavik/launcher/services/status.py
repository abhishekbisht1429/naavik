"""The state of submitted batches: one row per step and task, from the
receipt, the plan tables and records on the cluster, and the live queue.

`status BATCH` shows one batch; `batches` lists many, summarizing each with
`summarize` and optionally showing the same rows. Both read the cluster with
`fetch_batches`, one remote command for any number of batches.
"""

from __future__ import annotations

import json
from datetime import datetime
import re
from collections import Counter
import dataclasses
from dataclasses import dataclass

from naavik.launcher.ports import LiveStates
from naavik.launcher.services.login_step import is_login_ref


def labelled_settings(*items) -> list[dict]:
    """Settings ([{address, value}] each) as reports name them:
    [{label, value}], `label` as `reporting.sessions.variant_label` writes it
    (`optimizer:optimizer.kwargs.lr`), the one name of a setting everywhere."""
    from naavik.reporting.sessions import variant_label

    return [{"label": variant_label(item["address"]), "value": item["value"]} for each in items for item in each or ()]


@dataclass(frozen=True)
class Row:
    name: str
    values: str
    state: str
    detail: str
    #: The state is the scheduler's (the job is in its queue), not a record's.
    live: bool = False
    #: The session config file an experiment was made from, when its
    #: mission used more than one (the experiment table's 6th column).
    config_file: str | None = None
    #: Why a queued job or element has not started, when its scheduler says.
    waiting: str | None = None
    #: What it waits for, one of `ports.WAITING_FOR`, when that is known.
    waiting_for: str | None = None
    #: The scheduler's state of its job (element) when it was read; None
    #: when the scheduler no longer has it. A live row's is its `state`; an
    #: experiment's is set also after its record is written, while its
    #: wrapper is still running (and still writing its log).
    queue_state: str | None = None
    #: An experiment's overrides as its table records them (each
    #: `{"address": ..., "value": ...}`; `values` is their text). None for a step.
    variant: list | None = None
    #: The attempt the state is about: 1, or the latest `resume` that
    #: reached the scheduler. None for a step.
    attempt: int | None = None
    #: The record the state was read from, when there is one.
    record: dict | None = None
    #: The step (setup, prepare-...) that did not complete, so that this
    #: never started; its log says why.
    blocked_by: str | None = None
    #: A step's log, relative to the mission's directory, when it has one.
    log: str | None = None
    #: Where a step runs: `job` (the scheduler) or `login` (the login node).
    #: None for an experiment.
    location: str | None = None

    @property
    def in_queue(self) -> bool:
        """Its job (element) is still in the scheduler's queue."""
        return self.queue_state is not None and self.queue_state not in TERMINAL_STATES

    @property
    def settings(self) -> list[dict]:
        """Its overrides as reports name them ([{label, value}]); none for a step."""
        return labelled_settings(self.variant)


#: Slurm job states after which a job holds nothing and will not run again.
#: Every other state the queue reports (including ones not listed in this
#: version, or flags shown in place of the base state) counts as active.
TERMINAL_STATES = frozenset({"completed", "cancelled", "failed", "timeout", "node_fail",
                             "preempted", "boot_fail", "deadline", "out_of_memory", "revoked"})
#: Active states in which nothing has started yet (a step's included).
WAITING_STATES = frozenset({"pending", "requeued", "requeue_hold", "requeue_fed",
                            "resv_del_hold", "special_exit", "waiting", "held"})
#: A step's states (setup, prepare-...), the same wherever it runs (a job,
#: or the login node): `failed` also as `failed (...)`. Besides these, a
#: step has those of every row: `NO_RECORD`, `NOT_SUBMITTED`, not started.
STEP_STATES = ("waiting", "held", "running", "done", "reused", "failed", "cancelled")
#: What a step's record or receipt node says it did, as a step state.
#: Records say how the step went (built, prepared); receipts of missions
#: launched before steps were handed over say `ran on login`.
STEP_STATE_OF = {
    "built": "done",
    "prepared": "done",
    "ran on login": "done",
    "already ready": "reused",
    "made ready meanwhile": "reused",
}


def step_state(status: str) -> str:
    """The step state of what a step's record or receipt node says."""
    return STEP_STATE_OF.get(status, status)


def _live_step_state(queue_state: str, waiting_for: str | None) -> str:
    """A step's state while its job (or its process on the login node) lives."""
    if queue_state in WAITING_STATES:
        return "held" if waiting_for == "held" else "waiting"
    return queue_state
#: The state of what left the queue and wrote nothing.
NO_RECORD = "ended without a record"
#: What ended by being stopped (by someone, or the scheduler taking it back): what it did is kept, it may go on.
STOPPED_STATES = frozenset({"cancelled", "interrupted", "preempted"})
#: What ended failing: every other end but done (one that wrote nothing too: most likely it died); a state
#: starting `failed` (`failed (exit 1)`) is one as well (`ended_failing`).
FAILED_STATES = frozenset((TERMINAL_STATES - STOPPED_STATES - {"completed"}) | {NO_RECORD})


#: What will not run, having never started: a step it runs after did not complete, or its job's submission was
#: refused. Not waiting: an end by failing, for whoever tells how a run stands (`comparison.outcome.run_state`).
NEVER_RAN_STATES = frozenset({"not started", "refused"})
#: What says nothing of how a task stands: its job's submission had an outcome that is not known, or a cancel of
#: it failed (it may run still, or not).
NOT_KNOWN_STATES = frozenset({"unknown", "cancel failed"})


#: Ends told by what is missing (its job is not in the queue, and no record says how it went): a record seen
#: only later says more (`launch_states`, which asks once more before it takes one for the end).
ENDS_WITHOUT_RECORD = frozenset({NO_RECORD, "cancelled"}) | NOT_KNOWN_STATES


def ended_failing(state: str) -> bool:
    """Whether `state` (a task's, a step's or a run row's) is an end by failing (`FAILED_STATES`)."""
    return state.startswith("failed") or state in FAILED_STATES
#: What a launch that has not recorded its end did not submit (yet).
NOT_SUBMITTED = "not submitted yet"
#: Task states counted together in summaries ("failed (exit 1)" -> "failed").
_SUMMARY_ORDER = ("running", "pending", "done", "interrupted", "failed",
                  "not started", "ended without a record", NOT_SUBMITTED, "cancelled")


def _variant_text(variant: list) -> str:
    return " ".join(f"{'.'.join(item['address']['path'])}={json.dumps(item['value'])}"
                    for item in variant)


# Reading the cluster -----------------------------------------------------------

# For each batch directory given: every task and node record, every
# group's task table, and how each step started on the login node stands.
# Lines: `R <dir> <relative path> <json>`, `T <dir> <group> <base64 of
# tasks.tsv>`, and `L <dir> <step> <seconds since its heartbeat, or empty>
# <exit.json, or empty> <what it waits for, or empty>`, tab-separated.
_FETCH = r'''
for dir in "$@"; do
  cd "$dir" 2>/dev/null || continue
  for f in tasks/*/*/*/record.json nodes/*/record.json; do
    [ -f "$f" ] && { printf 'R\t%s\t%s\t' "$dir" "$f"; tr -d '\n' < "$f"; echo; }
  done
  for t in groups/*/tasks.tsv; do
    [ -f "$t" ] && { g=${t#groups/}; printf 'T\t%s\t%s\t' "$dir" "${g%/tasks.tsv}"; base64 < "$t" | tr -d '\n'; echo; }
  done
  for d in nodes/*/login; do
    [ -d "$d" ] || continue
    s=${d#nodes/}; age=""
    if [ -f "$d/beat" ]; then b=$(stat -c %Y "$d/beat" 2>/dev/null) && age=$(( $(date +%s) - b )); fi
    printf 'L\t%s\t%s\t%s\t' "$dir" "${s%/login}" "$age"
    [ -f "$d/exit.json" ] && tr -d '\n\t' < "$d/exit.json"
    printf '\t'
    [ -f "$d/waiting" ] && tr -d '\n\t' < "$d/waiting"
    echo
  done
done
true
'''


@dataclass(frozen=True)
class LoginStepState:
    """How a step started on the login node stands, as its directory says."""

    #: Seconds since its heartbeat last changed (None: none yet, or unknown).
    beat_age: int | None
    #: Its `exit.json` (None: it has not ended).
    end: dict | None
    #: What it waits for before it runs (None: it does not wait).
    waiting: str | None


@dataclass
class BatchFiles:
    """What a batch directory holds: records by relative path, task tables
    by group, and the steps started on the login node by node id."""
    records: dict
    tables: dict
    login_steps: dict = dataclasses.field(default_factory=dict)


def fetch_batches(executor, batch_dirs: list[str]) -> dict[str, BatchFiles]:
    """Records and task tables of every batch directory, in one remote command.
    A directory that does not exist is simply absent from the result."""
    import base64

    found: dict[str, BatchFiles] = {}
    if not batch_dirs:
        return found
    result = executor.run(["sh", "-c", _FETCH, "sh", *batch_dirs])
    for line in result.stdout.splitlines():
        kind, _, rest = line.partition("\t")
        batch_dir, _, rest = rest.partition("\t")
        key, _, payload = rest.partition("\t")
        files = found.setdefault(batch_dir, BatchFiles({}, {}))
        try:
            if kind == "R":
                files.records[key] = json.loads(payload)
            elif kind == "T":
                files.tables[key] = base64.b64decode(payload).decode()
            elif kind == "L":
                age, end, waiting = (payload.split("\t") + ["", ""])[:3]
                files.login_steps[key] = LoginStepState(
                    int(age) if age.lstrip("-").isdigit() else None,
                    json.loads(end) if end else None, waiting or None)
        except ValueError:      # a record being written, or a damaged file
            continue
    return found


#: A login-node step whose heartbeat has not changed for this long is gone
#: (`remote.login_step.BEAT_LOST`).
LOGIN_BEAT_LOST = 120


def mission_live(receipt: dict, files: BatchFiles | None, live: dict) -> LiveStates:
    """The scheduler's live states of a mission's jobs (`live`), with those
    of its steps started on the login node, read from their directories
    (`files`): running or waiting while they run, and why one ended without
    a record when it says (`ended`)."""
    merged = LiveStates(live, getattr(live, "details", None), getattr(live, "ended", None),
                        getattr(live, "waiting_for", None))
    steps = (files.login_steps if files else {}) or {}
    for node_id, node in receipt["nodes"].items():
        ref = node.get("job_ref") or ""
        state = steps.get(node_id)
        if not is_login_ref(ref) or state is None:
            continue
        if state.end is not None:
            if state.end.get("stopped"):
                merged.ended[ref] = state.end["stopped"]
            continue
        if state.beat_age is not None and state.beat_age >= LOGIN_BEAT_LOST:
            merged.ended[ref] = (f"its process on the login node is gone (no heartbeat for "
                                 f"{state.beat_age} s)")
            continue
        if state.waiting:
            merged[ref] = "pending"
            merged.details[ref], merged.waiting_for[ref] = state.waiting, "dependency"
        else:
            merged[ref] = "running"
    return merged


# Rows ---------------------------------------------------------------------------


def _record_state(record: dict) -> tuple[str, str]:
    if "exit_status" in record:
        status = record["exit_status"]
        if record.get("interrupted"):
            return "interrupted", "stopped by the scheduler's advance signal"
        if status == 0:
            runs = record.get("run_directories") or []
            return "done", runs[0] if runs else ""
        error = (record.get("error") or "").strip().splitlines()
        return f"failed (exit {status})", error[-1] if error else ""
    state = record.get("status") or "unknown"
    return ("failed" if state == "failed" else state), record.get("error") or record.get("location", "")


_RANGE = re.compile(r"\A(\d+)_\[([^\]]+)\]\Z")


def expand_ranges(live: dict) -> dict:
    """Also key pending array elements shown as one range (`123_[4-9,12%2]`)
    by each element id (`123_4` ...)."""
    expanded = dict(live)
    for element, state in live.items():
        match = _RANGE.match(element)
        if match is None:
            continue
        job, spec = match.group(1), match.group(2).split("%")[0]
        for part in spec.split(","):
            first, _, last = part.partition("-")
            if first.isdigit() and (not last or last.isdigit()):
                for index in range(int(first), int(last or first) + 1):
                    expanded.setdefault(f"{job}_{index}", state)
    waiting_for = dict(getattr(live, "waiting_for", None) or {})
    for element, kind in list(waiting_for.items()):
        match = _RANGE.match(element)
        if match is not None:     # a pending range waits as a whole
            waiting_for.update({key: kind for key in expanded
                                if key.startswith(f"{match.group(1)}_") and key not in live})
    return LiveStates(expanded, getattr(live, "details", None), getattr(live, "ended", None), waiting_for)


def _live_row(name: str, values: str, live: dict, key: str, suffix: str = "") -> Row:
    """The row of a job or element in the scheduler's queue: its state, the
    id as the detail, and why it waits when the scheduler says (a step's
    single element is `<job>_0`)."""
    details = getattr(live, "details", None) or {}
    kinds = getattr(live, "waiting_for", None) or {}
    reason = details.get(key) or details.get(f"{key}_0")
    detail = f"job {key}: {reason}" if reason else f"job {key}"
    return Row(name, values, live[key], detail + suffix, True, waiting=reason, queue_state=live[key],
               waiting_for=kinds.get(key) or kinds.get(f"{key}_0"))


def _is_group(node_id: str, node: dict) -> bool:
    """An original group node (attempts of a group carry `attempt`)."""
    return node_id.startswith("group-") and not node.get("attempt")


#: Attempt node states in which its job reached (or may have reached) the
#: scheduler. A failed submission's other nodes (pending, refused, cancelled
#: before running) never ran, so the tasks keep their earlier state.
_EFFECTIVE_ATTEMPT_STATES = ("submitted", "unknown", "cancel failed")


def latest_attempts(receipt: dict) -> dict[tuple[str, int], tuple[int, dict]]:
    """(group, array index) -> (attempt, node) of the latest later attempt
    (from `resume`) that included the task and reached the scheduler."""
    latest: dict[tuple[str, int], tuple[int, dict]] = {}
    for node in receipt["nodes"].values():
        attempt = node.get("attempt")
        if not attempt or node.get("status") not in _EFFECTIVE_ATTEMPT_STATES:
            continue
        for index in node.get("tasks", []):
            key = (node["group"], int(index))
            if key not in latest or latest[key][0] < attempt:
                latest[key] = (attempt, node)
    return latest


def cancelled_on_its_own(receipt: dict, task: str, attempt: int) -> bool:
    """`cancel --task` stopped this task's job element in this attempt (not
    its whole launch or job)."""
    entry = (receipt.get("cancelled_tasks") or {}).get(task)
    return bool(entry and entry.get("ok") and (entry.get("attempt") or 1) == attempt)


def _attempt_row(task, values, group, index, attempt, node, record, live,
                 cancelled: bool = False) -> Row:
    suffix = f" (attempt {attempt})"
    element = f"{node.get('job_ref')}_{index}"
    if record and record.get("attempt", 1) >= attempt:
        state, detail = _record_state(record)
        return Row(task, values, state, detail + suffix if detail else suffix.strip(" ()"))
    if element in live:
        return _live_row(task, values, live, element, suffix)
    if cancelled:      # its element left the queue; the job may run on for others
        return Row(task, values, "cancelled", suffix.strip(" ()"))
    if node.get("job_ref") in live:
        return _live_row(task, values, live, node["job_ref"], suffix)
    if node["status"] == "submitted":
        return Row(task, values, NO_RECORD, _no_record_detail(node, group, index, live) + suffix)
    return Row(task, values, node["status"], suffix.strip(" ()"))


def task_rows(receipt: dict, files: BatchFiles | None, live: dict) -> list[Row]:
    """One row per step (setup, prepare) and task of a batch. `files` is what
    `fetch_batches` found for it (None: nothing on the cluster); `live` maps
    job and array element ids to scheduler states."""
    files = files or BatchFiles({}, {})
    live = expand_ranges(mission_live(receipt, files, live))
    nodes = receipt["nodes"]
    rows = []
    attempts = latest_attempts(receipt)
    for node_id, node in nodes.items():
        if node_id.startswith("group-"):
            continue
        record = files.records.get(f"nodes/{node_id}/record.json")
        ref = node.get("job_ref")
        location = node.get("location") or "job"
        if ref in live:
            if is_login_ref(ref):
                reason = live.details.get(ref)
                row = Row(node_id, "", live[ref], "on the login node" + (f": {reason}" if reason else ""),
                          True, waiting=reason, queue_state=live[ref], waiting_for=live.waiting_for.get(ref))
            else:
                row = _live_row(node_id, "", live, ref)
            rows.append(dataclasses.replace(row, state=_live_step_state(row.state, row.waiting_for),
                                            location=location))
            continue
        login = files.login_steps.get(node_id) if is_login_ref(ref or "") else None
        end = login.end if login and login.end else {}
        reason = end.get("stopped")
        if reason == "cancelled":
            state, detail = "cancelled", reason
        elif record:
            state, detail = _record_state(record)
        elif end.get("status"):
            state, detail = "failed", reason or f"exit {end['status']}"
        elif node["status"] == "submitted":
            where = node.get("log") if is_login_ref(ref or "") else f"logs/{node_id}/{ref}.out"
            state, detail = NO_RECORD, live.ended.get(ref) or f"see {where}"
        else:
            state, detail = _node_told(node, receipt)
        rows.append(Row(node_id, "", step_state(state), detail, record=record, location=location))
    rows = [dataclasses.replace(row, log=step_log(receipt, row.name)) for row in rows]
    steps = {row.name: row for row in rows}
    rows = [_blocked(row, nodes, steps, receipt) if row.state == NO_RECORD else row for row in rows]
    rows = [_held_alone(row, nodes[row.name], steps, receipt) for row in rows]
    for node_id, node in nodes.items():
        if not _is_group(node_id, node):
            continue
        group = node_id[len("group-"):]
        table = files.tables.get(group)
        if table is None:
            rows.append(Row(node_id, "", _node_state(node, receipt), "no experiment table"))
            continue
        for line in table.splitlines()[1:]:
            start = len(rows)
            _task_row(line, group, files, receipt, attempts, live, node, rows)
            if rows[start].state == NO_RECORD and (rows[start].attempt or 1) == 1:
                rows[start] = _blocked(rows[start], nodes, steps, receipt, node_id)
            rows[start] = _held_alone(rows[start], node, steps, receipt)
            # A table of 6 columns names each experiment's config file.
            config_file = (line.split("\t")[5:6] or [""])[0] or None
            if config_file:
                rows[start:] = [dataclasses.replace(row, config_file=config_file) for row in rows[start:]]
    return rows


#: A receipt's states of a launch that ended before it had submitted every node.
_ENDED_SHORT = ("failed", "needs reconciliation")
#: Why a node of such a launch never started.
_LAUNCH_ENDED = "its launch ended before submitting it"


def _node_state(node: dict, receipt: dict) -> str:
    """The receipt's state of a node; one its launch has not come to is not
    `pending`, which is a queued job's: not submitted yet while the launch
    goes on, not started once it ended without coming to it."""
    if node["status"] == "pending" and receipt.get("status") == "submitting":
        return NOT_SUBMITTED
    if node["status"] == "pending" and receipt.get("status") in _ENDED_SHORT:
        return "not started"
    return node["status"]


def _node_told(node: dict, receipt: dict) -> tuple[str, str]:
    """A node's state (`_node_state`) and what there is to say of it."""
    state = _node_state(node, receipt)
    return state, _LAUNCH_ENDED if state == "not started" else ""


def _no_record_detail(node, group, index, live) -> str:
    """Why its job ran nothing, when its scheduler says; else where its log is."""
    return live.ended.get(node["job_ref"]) or f"see logs/{group}/{node['job_ref']}_{index}.out"


def steps_before(nodes: dict, node_id: str) -> list[str]:
    """The steps (receipt nodes) `node_id` runs after, directly or not, each
    after the ones it runs after itself. None in a receipt from before
    receipts recorded them."""
    found: list[str] = []
    visited = {node_id}

    def visit(current):
        for step in nodes[current].get("depends_on") or ():
            if step in nodes and step not in visited:
                visited.add(step)
                visit(step)
                found.append(step)

    visit(node_id)
    return found


def step_log(receipt: dict, name: str) -> str | None:
    """The log of step `name`, relative to the batch directory: its job's, or
    the one it wrote on the login node; None when it has none (it did not
    run, or ran on the login node before those kept their output)."""
    node = receipt["nodes"][name]
    ref = node.get("job_ref")
    return f"logs/{name}/{ref}.out" if ref and not is_login_ref(ref) else node.get("log")


def _blocked(row: Row, nodes: dict, steps: dict[str, Row], receipt: dict, node_id: str | None = None) -> Row:
    """`row`, which left no record, as one that never started when a step it
    runs after (directly or not) did not complete; else as it is."""
    # The earliest one that did not complete is the cause.
    blocking = next((steps[step] for step in steps_before(nodes, node_id or row.name) if step in steps
                     and _short(steps[step].state) in ("failed", NO_RECORD, "not started", "cancelled")), None)
    if blocking is None:
        return row
    error = ((blocking.record or {}).get("error") or "").strip().splitlines()
    reason = f" ({error[-1]})" if error else ""
    return dataclasses.replace(
        row, state="not started", blocked_by=blocking.name,
        detail=f"{blocking.name} {'failed' if _short(blocking.state) == 'failed' else blocking.state}{reason}; "
               f"see: naavik logs {receipt['batch_id']} {blocking.name}")


def _held_alone(row: Row, node: dict, steps: dict[str, Row], receipt: dict) -> Row:
    """`row`, a job still held for a login-node step that ended without
    releasing it (its process died, or the release failed), saying so and
    how to end it; else as it is. Nothing else releases it."""
    step = steps.get(node.get("held_until") or "")
    if not (row.live and row.waiting_for == "held") or step is None or step.live:
        return row
    return dataclasses.replace(
        row, detail=f"held until {step.name} succeeds, but {step.name} ended ({step.state}) without "
                    f"releasing it; naavik cancel {receipt['batch_id']} cancels it")


def _task_row(line, group, files, receipt, attempts, live, node, rows) -> None:
    """The row of one experiment-table line (5 columns, or 6 with the
    experiment's config file, shown first in its values)."""
    fields = line.split("\t")
    index, task, variant, config, _hash = fields[:5]
    overrides = json.loads(variant)
    values = _variant_text(overrides)
    if len(fields) > 5 and fields[5]:
        values = " ".join(item for item in (f"config={fields[5]}", values) if item)
    record = files.records.get(f"{config.rsplit('/', 1)[0]}/record.json")
    attempt, attempt_node = attempts.get((group, int(index)), (1, None))
    start = len(rows)
    _task_state_row(task, values, index, group, record, receipt, attempts, live, node, rows)
    row = rows[start]
    # Where its job element is now, whatever its state was read from (its
    # record is written before its wrapper ends); a live row's is its own.
    element = f"{(attempt_node or node).get('job_ref')}_{index}"
    rows[start] = dataclasses.replace(row, variant=overrides, attempt=attempt, record=record,
                                      queue_state=row.queue_state if row.live else live.get(element))


def _task_state_row(task, values, index, group, record, receipt, attempts, live, node, rows) -> None:
    if (group, int(index)) in attempts:
        attempt, attempt_node = attempts[(group, int(index))]
        rows.append(_attempt_row(task, values, group, index, attempt, attempt_node,
                                 record, live, cancelled_on_its_own(receipt, task, attempt)))
        return
    element = f"{node.get('job_ref')}_{index}"
    if record:
        state, detail = _record_state(record)
    elif element in live:
        rows.append(_live_row(task, values, live, element))
        return
    elif cancelled_on_its_own(receipt, task, 1):
        # Its element left the queue; the job may run on for others.
        state, detail = "cancelled", ""
    elif node.get("job_ref") in live:
        rows.append(_live_row(task, values, live, node["job_ref"]))
        return
    elif node["status"] in ("cancelled", "unknown", "refused", "cancel failed"):
        state, detail = node["status"], ""
    elif node["status"] == "submitted":
        state, detail = NO_RECORD, _no_record_detail(node, group, index, live)
    else:
        state, detail = _node_told(node, receipt)
    rows.append(Row(task, values, state, detail))


#: Fields a listing shows, with the types they must have when present (None
#: allowed): a receipt with any other is unreadable, so it cannot break the
#: listing of the others.
_OPTIONAL_FIELDS = (
    ("sha", str), ("profile", str), ("scheduler", str), ("target", dict),
    ("ssh_host", str), ("submitted_from", str), ("description", str),
    ("manifest", str), ("error", str), ("finished", str), ("staged", bool),
    ("task_count", int), ("group_count", int),
)


def _aware_time(value) -> bool:
    if not isinstance(value, str):
        return False
    try:
        return datetime.fromisoformat(value).tzinfo is not None
    except ValueError:
        return False


def _recorded_sessions_form(recorded) -> bool:
    """Whether `recorded` has the form `receipt.experiment_sessions` writes."""
    def change(item) -> bool:
        return (isinstance(item, dict) and isinstance(item.get("path"), list) and item["path"]
                and all(isinstance(key, str) or (isinstance(key, int) and not isinstance(key, bool))
                        for key in item["path"])
                and (item.keys() == {"path", "value"} or (item.keys() == {"path", "removed"} and item["removed"] is True)))

    return (isinstance(recorded, dict) and isinstance(recorded.get("base"), dict)
            and isinstance(recorded.get("changes"), dict)
            and all(isinstance(changes, list) and all(change(item) for item in changes)
                    for changes in recorded["changes"].values()))


def receipt_problem(receipt) -> str | None:
    """What makes `receipt` unusable, or None."""
    if not isinstance(receipt, dict):
        return "not a JSON object"
    missing = [key for key, kind in (("batch_id", str), ("batch_dir", str), ("status", str),
                                     ("nodes", dict)) if not isinstance(receipt.get(key), kind)]
    if missing:
        return f"missing or malformed: {', '.join(missing)}"
    if not all(isinstance(node, dict) and isinstance(node.get("status"), str)
               for node in receipt["nodes"].values()):
        return "malformed: nodes"
    def _int(value) -> bool:
        return isinstance(value, int) and not isinstance(value, bool)

    for node in receipt["nodes"].values():
        if "attempt" not in node:
            continue
        if not (_int(node["attempt"]) and node["attempt"] >= 2
                and isinstance(node.get("group"), str)
                and isinstance(node.get("tasks"), list) and all(_int(i) for i in node["tasks"])):
            return "malformed: attempt nodes"
    for key, kinds in _OPTIONAL_FIELDS:
        if key in receipt and receipt[key] is not None and not isinstance(receipt[key], kinds):
            return f"malformed: {key}"
    if "experiment_sessions" in receipt and not _recorded_sessions_form(receipt["experiment_sessions"]):
        return "malformed: experiment_sessions"
    if "created" in receipt and not _aware_time(receipt["created"]):
        return "malformed: created (not an ISO time with its time zone)"
    if not isinstance(receipt.get("cancelled_tasks", {}), dict):
        return "malformed: cancelled_tasks"
    attempts = receipt.get("attempts", [])
    if not isinstance(attempts, list) or not all(
            isinstance(entry, dict) and _int(entry.get("attempt"))
            and isinstance(entry.get("status"), str) and isinstance(entry.get("tasks", {}), dict)
            for entry in attempts):
        return "malformed: attempts"
    after = receipt.get("after", [])
    if not isinstance(after, list) or not all(
            isinstance(entry, dict) and isinstance(entry.get("mission"), str)
            and isinstance(entry.get("jobs"), list) and all(isinstance(job, str) for job in entry["jobs"])
            for entry in after):
        return "malformed: after"
    # Its target is read the way every user of the receipt reads it, so a
    # receipt that passes here has a usable one (or records none: earlier).
    from naavik.launcher.errors import HpcError
    from naavik.launcher.ports.targets import target_of_receipt

    try:
        target_of_receipt(receipt)
    except HpcError as error:
        return f"malformed: target ({error})"
    return None


def reconciliation_lines(receipt: dict) -> list[str]:
    """What to check before launching or resuming again, for the launch and
    every attempt whose submission had an uncertain outcome: the receipt's
    stored instruction (the scheduler query that finds the job)."""
    lines = []
    if receipt.get("status") == "needs reconciliation":
        lines.append(f"needs reconciliation: {receipt.get('error') or 'no instruction recorded'}")
    for attempt in receipt.get("attempts", []):
        if attempt.get("status") == "needs reconciliation":
            lines.append(f"attempt {attempt['attempt']} needs reconciliation: "
                         f"{attempt.get('error') or 'no instruction recorded'}")
    return lines


def missing_files(receipt: dict, files: BatchFiles | None) -> str | None:
    """Why a submitted batch's cluster files cannot be trusted, or None.
    Batches that never reached the cluster (not staged) have none to miss."""
    if not receipt.get("staged"):
        return None
    if files is None:
        return f"mission directory {receipt['batch_dir']} not found (deleted, purged, or another host)"
    groups = [node_id[len("group-"):] for node_id, node in receipt["nodes"].items()
              if _is_group(node_id, node)]
    absent = [group for group in groups if group not in files.tables]
    if absent:
        return f"experiment table missing for job(s) {', '.join(absent)} in {receipt['batch_dir']}"
    return None


def batch_status(receipt: dict, filesystem, executor, job_states) -> list[Row]:
    """The rows of one batch (`status BATCH`). `job_states` queries the
    scheduler for the receipt's job references (None: no live states)."""
    refs = [node["job_ref"] for node in receipt["nodes"].values()
            if node.get("job_ref") and not is_login_ref(node["job_ref"])]
    live = job_states(refs) if job_states else {}
    files = fetch_batches(executor, [receipt["batch_dir"]]).get(receipt["batch_dir"])
    return task_rows(receipt, files, live)


# Summaries ----------------------------------------------------------------------


def _short(state: str) -> str:
    return "failed" if state.startswith("failed") else state


def is_task(row: Row, receipt: dict) -> bool:
    return row.name not in receipt["nodes"] or row.name.startswith("group-")


def _active_states(rows: list[Row]) -> list[str]:
    return [row.state for row in rows if row.live and row.state not in TERMINAL_STATES]


def has_active_jobs(rows: list[Row]) -> bool:
    """Whether some row is a job or element still in the scheduler's queue
    (any state that is not final): what `missions --active` lists."""
    return bool(_active_states(rows))


def experiment_states(receipt: dict, rows: list[Row]) -> dict[str, int]:
    """How many experiments are in each state (a failure's reason left out)."""
    return dict(Counter(_short(row.state) for row in rows if is_task(row, receipt)))


def unsubmitted_state(receipt: dict, launch: str | None = None) -> str | None:
    """Its state when its launch has not submitted it (all), as `mission_state`
    has it; else None. `launch`: of a receipt that does not record its
    launch's end, how that stands (`mission_lock.launch_state`)."""
    status = receipt.get("status")
    if status == "staged":
        return "not_submitted"
    if status == "failed" and not any(n.get("job_ref") for n in receipt["nodes"].values()):
        return "submit_failed"
    if status == "submitting":
        return _LAUNCH_STATES.get(launch, "submit_interrupted")
    return None


#: `mission_lock.launch_state` -> the mission's state.
_LAUNCH_STATES = {"running": "launching", "interrupted": "submit_interrupted",
                  "unknown": "launching_or_interrupted"}


def launch_notice(receipt: dict, launch: str | None, last_line: str | None = None) -> str | None:
    """What to know of a launch that was interrupted, or may have been:
    where it was and what to do; None otherwise. `launch` as in
    `unsubmitted_state`; `last_line`: the last thing the launch said."""
    if receipt.get("status") != "submitting" or launch not in ("interrupted", "unknown"):
        return None
    from naavik.launcher.errors import HpcError
    from naavik.launcher.scheduler import scheduler_of

    try:
        find_job = scheduler_of(receipt).reconcile_hint
    except HpcError:       # a scheduler this version does not have
        find_job = "look for a job named {}".format
    mission = receipt["batch_id"]
    if launch == "interrupted":
        lines = ["The launch ended without recording how (stopped, or an unexpected error)."]
    else:
        lines = [f"The launch may be running still, or have been interrupted: that cannot be told from here "
                 f"(it was launched from {receipt.get('submitted_from') or 'a machine that is not recorded'})."]
    if last_line:
        lines.append(f"The last thing it said: {last_line}")
    jobs = [node_id for node_id, node in receipt["nodes"].items() if node.get("job_ref")]
    for node_id, node in receipt["nodes"].items():
        if node["status"] != "submitting":
            continue
        lines.append(f"It was at {node_id}. If that runs on the login node, it may be running there still "
                     f"(look for its process there). If it is a job, it may have been submitted: "
                     f"{find_job(node.get('job_name') or f'{mission}.{node_id}')}")
    for node_id, node in receipt["nodes"].items():
        if node["status"] == "running on login":
            owner = node.get("process") or {}
            lines.append(
                f"It was running {node_id} on the login node, which goes on without it: process {owner.get('pid')} "
                f"on {owner.get('host')}. Its output: naavik logs {mission} {node_id}. To stop it, make the file "
                f"{receipt['batch_dir']}/nodes/{node_id}/login/cancel there.")
    lines.append(f"Submitted: {', '.join(jobs)}." if jobs else "No job was recorded as submitted.")
    lines.append(("" if launch == "interrupted" else "Once it is certain that it was interrupted: ")
                 + (f"naavik cancel {mission} stops what was submitted; " if jobs else "")
                 + "launch it again as a new mission.")
    return "\n".join(lines)


def _phase(receipt: dict, rows: list[Row]) -> str:
    active = _active_states(rows)
    if receipt.get("status") == "needs reconciliation":
        # A submission had an uncertain outcome: never call this batch finished.
        return "needs reconciliation"
    if not active:
        return "finished"
    return "queued" if all(state in WAITING_STATES for state in active) else "running"


def _failed_steps(receipt: dict, rows: list[Row]) -> list[str]:
    return [row.name for row in rows if not is_task(row, receipt) and _short(row.state) in ("failed", NO_RECORD)]


def mission_state(receipt: dict, rows: list[Row], launch: str | None = None) -> str:
    """How a mission stands, as one word: `not_submitted`, `submit_failed`,
    `launching` (its launch is still submitting it), `submit_interrupted`,
    `launching_or_interrupted` (which of the two cannot be told; see
    `unsubmitted_state` for `launch`), `needs_reconciliation`, `queued`, `running`, or
    how it finished: `succeeded` (every experiment done), `partly_failed` (some
    experiments done, others failed, ended without a record, or did not start; no step
    failed), `failed` (none done of those, or a step failed), `cancelled`,
    `interrupted`, or `finished` (anything else)."""
    if unsubmitted := unsubmitted_state(receipt, launch):
        return unsubmitted
    phase = _phase(receipt, rows)
    if phase != "finished":
        return phase.replace(" ", "_")
    states = set(experiment_states(receipt, rows))
    failed_steps = _failed_steps(receipt, rows)
    if failed_steps or states & {"failed", NO_RECORD, "not started"}:
        return "partly_failed" if "done" in states and not failed_steps else "failed"
    if states == {"done"}:
        return "succeeded"
    for state in ("interrupted", "cancelled"):
        if state in states and states <= {"done", "interrupted", "cancelled"}:
            return state
    return "finished"


_UNSUBMITTED_TEXT = {"not_submitted": "not submitted", "submit_failed": "submit failed",
                     "launching": "launching", "launching_or_interrupted": "launching or interrupted",
                     "submit_interrupted": "submit interrupted (no final status)"}


def summarize(receipt: dict, rows: list[Row], launch: str | None = None) -> str:
    """One phrase for a batch: what its tasks are doing now (`launch` as in
    `unsubmitted_state`)."""
    if unsubmitted := unsubmitted_state(receipt, launch):
        return _UNSUBMITTED_TEXT[unsubmitted]
    ordered = sorted(experiment_states(receipt, rows).items(), key=lambda item: (
        _SUMMARY_ORDER.index(item[0]) if item[0] in _SUMMARY_ORDER else len(_SUMMARY_ORDER),
        item[0]))
    text = f"{_phase(receipt, rows)}: " + ", ".join(f"{count} {state}" for state, count in ordered)
    if steps_failed := _failed_steps(receipt, rows):
        text += f" ({', '.join(steps_failed)} failed)"
    return text


def launch_text(receipt: dict, launch: str | None) -> str:
    """How its launch stands, as one phrase: the receipt's status, or, when
    that does not record the launch's end, what is known of it."""
    if receipt.get("status") != "submitting" or launch is None:
        return receipt.get("status", "?")
    return _UNSUBMITTED_TEXT[_LAUNCH_STATES[launch]]


def format_rows(rows: list[Row], indent: str = "") -> str:
    headers = ("experiment", "values", "state", "detail")
    table = [headers] + [(r.name, r.values, r.state, r.detail) for r in rows]
    widths = [max(len(row[i]) for row in table) for i in range(3)]
    lines = []
    for row in table:
        lines.append(indent + "  ".join(row[i].ljust(widths[i]) for i in range(3)) + "  " + row[3])
    return "\n".join(line.rstrip() for line in lines)
