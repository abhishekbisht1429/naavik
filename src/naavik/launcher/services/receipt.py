"""The submission receipt (building block B11).

Acceptance criterion: no submitted job is ever omitted from the receipt. It
is created before the first remote mutation, and every change rewrites it
atomically: locally always, and mirrored into the batch directory once that
exists.
"""

from __future__ import annotations

import os
import tempfile
from datetime import datetime, timezone

from naavik.launcher.compile.plan import ExecutionPlan
from naavik.sorted_json import sorted_json

SUBMITTING = "submitting"
SUBMITTED = "submitted"
FAILED = "failed"
NEEDS_RECONCILIATION = "needs reconciliation"
STAGED = "staged"
FINAL_STATUSES = (SUBMITTED, FAILED, NEEDS_RECONCILIATION, STAGED)


def default_receipts_dir() -> str:
    from naavik.paths import app_dir

    return str(app_dir("state") / "submissions")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _analyses(task) -> bool:
    """Whether `task` runs an analysis session (`session_type: analysis`)."""
    sessions = task.config.get("sessions") if isinstance(task.config, dict) else None
    session = sessions[0] if isinstance(sessions, list) and sessions and isinstance(sessions[0], dict) else {}
    return str(session.get("session_type", "training")).strip() == "analysis"


def _taken_from(task) -> set[str]:
    """The missions whose checkpoints `task` takes: its `source` (a recipe's
    `from_mission`) and those its config names by reference (`checkpoints`)."""
    return ({task.source["mission"]} if task.source else set()) | {item["mission"] for item in task.checkpoints}


def source_missions(plan: ExecutionPlan) -> list[str]:
    """The missions whose checkpoints `plan`'s analysis experiments analyse
    (a recipe's `from_mission`, or a reference), sorted."""
    return sorted(set().union(*(_taken_from(task) for task in plan.tasks if _analyses(task))))


def trained_from(plan: ExecutionPlan) -> list[str]:
    """The missions whose checkpoints `plan`'s other experiments (training,
    fine-tuning) start from (a reference, or a recipe's `from_mission`), sorted."""
    return sorted(set().union(*(_taken_from(task) for task in plan.tasks if not _analyses(task))))


#: The receipt's key of what each analysis experiment analyses (`experiment_sources`).
EXPERIMENT_SOURCES = "experiment_sources"

#: What a launch's experiments run (`launch_kind`).
TRAINING, ANALYSIS, MIXED = "training", "analysis", "mixed"


def experiment_sources(plan: ExecutionPlan) -> dict[str, dict]:
    """What each experiment of `plan` made by a recipe's `from_mission`
    analyses, by experiment name: `{mission, experiment, iteration}` (the
    launch, its experiment, and the checkpoint's iteration; None for one
    chosen when the task starts). Empty when none is."""
    return {task.name: {key: task.source.get(key) for key in ("mission", "experiment", "iteration")}
            for task in plan.tasks if task.source}


def _kind_of(session_type) -> str:
    return ANALYSIS if str(session_type if session_type is not None else TRAINING).strip() == ANALYSIS else TRAINING


def experiment_kinds(receipt: dict) -> dict[str, str] | None:
    """What each experiment of a launch runs, by name: `analysis` for an
    analysis session (`session_type: analysis`), else `training`; from the
    sessions its receipt records, without making them. None when it records
    none (written before receipts did), or what it records does not read."""
    recorded = receipt.get("experiment_sessions")
    try:
        base = recorded["base"].get("session_type")
        kinds = {}
        for name, changes in recorded["changes"].items():
            session_type = base
            for change in changes:
                if change["path"] == ["session_type"]:
                    session_type = None if change.get("removed") else change["value"]
            kinds[name] = _kind_of(session_type)
        return kinds
    except (KeyError, TypeError, AttributeError):
        return None


def launch_kind(receipt: dict) -> str | None:
    """What a launch's experiments run: `analysis` when each runs an analysis
    session, `training` when none does, `mixed` otherwise
    (`experiment_kinds`). None when that is not known, or it has none."""
    kinds = set((experiment_kinds(receipt) or {}).values())
    return None if not kinds else MIXED if len(kinds) > 1 else kinds.pop()


def analysed_checkpoints(receipt: dict) -> dict[str, dict]:
    """What each analysis experiment of a launch analyses, by experiment
    name: `{mission, experiment, iteration}`. As its receipt records it
    (`experiment_sources`); for a launch made before receipts did, read from
    the checkpoint its recorded session names where `from_mission` writes it
    by default (`schema.DEFAULT_CHECKPOINT_INTO`), when that is a path into
    the folder of a launch it analyses (`source_missions`; a fetched copy's
    folder is named as its launch is). An experiment whose checkpoint is not
    known that way is left out."""
    from naavik.comparison.checkpoint_paths import TASKS, checkpoint_of
    from naavik.launcher.config.schema import DEFAULT_CHECKPOINT_INTO

    recorded = receipt.get(EXPERIMENT_SOURCES)
    if isinstance(recorded, dict):
        return {name: dict(source) for name, source in recorded.items() if isinstance(source, dict)}
    sources = receipt.get("source_missions")
    sessions = recorded_sessions(receipt) if isinstance(sources, list) and sources else None
    found: dict[str, dict] = {}
    for name, session in (sessions or {}).items():
        component = session.get(DEFAULT_CHECKPOINT_INTO["component"]) if isinstance(session, dict) else None
        path = component.get(DEFAULT_CHECKPOINT_INTO["path"]) if isinstance(component, dict) else None
        if not isinstance(path, str):
            continue
        for mission in sources:
            head, marker, _ = path.partition(f"/{mission}/{TASKS}/")
            named = checkpoint_of(path, {f"{head}/{mission}": mission}) if marker else None
            if named is not None:
                found[name] = {"mission": mission, "experiment": named.experiment, "iteration": named.iteration}
                break
    return found


def experiment_sessions(plan: ExecutionPlan) -> dict | None:
    """What a receipt records of its experiments' resolved sessions
    (`experiment_sessions`; each as `_session_of` has it, so a path in it is
    one `overrides` and `vary` write): the first experiment's session once (`base`),
    and each experiment's changes from it, by experiment name (`changes`):
    `{path, value}` sets a place, `{path, removed: true}` removes a key; a
    path is the keys and list positions from the session's top. Lists of the
    same length change item by item; others change whole. None for a plan
    without experiments."""
    if not plan.tasks:
        return None
    return compacted({task.name: _session_of(task.config) for task in plan.tasks})


#: The receipt's key of what its experiments' code fills in (`experiment_defaults`).
EXPERIMENT_DEFAULTS = "experiment_defaults"


def compacted(by_name: dict[str, dict]) -> dict:
    """Mappings by experiment name as a receipt keeps them: the first once (`base`), and each one's changes
    from it (`changes`, as `experiment_sessions` describes them). Read back by `expanded`."""
    base = next(iter(by_name.values()))
    return {"base": base, "changes": {name: _changes(base, value) for name, value in by_name.items()}}


def expanded(recorded: dict) -> dict[str, dict]:
    """What `compacted` kept, by experiment name."""
    return {name: _changed(recorded["base"], changes) for name, changes in recorded["changes"].items()}


def experiment_defaults(plan: ExecutionPlan, defaults: dict[str, dict]) -> dict | None:
    """What a receipt keeps (`EXPERIMENT_DEFAULTS`) of what its experiments' code fills in where their sessions
    say nothing (`defaults`, by experiment name: `compile.compiler.CodeFacts.defaults`), kept as their sessions
    are (`compacted`). None unless every experiment has them: a launch's are known for all or not at all."""
    if not plan.tasks or any(task.name not in defaults for task in plan.tasks):
        return None
    return compacted({task.name: defaults[task.name] for task in plan.tasks})


def recorded_defaults(receipt: dict) -> dict[str, dict] | None:
    """What each experiment's code filled in where its session says nothing, by experiment name, as its receipt
    keeps it (`experiment_defaults`: `{"session_config": {setting: default}, "components": {implementation:
    {setting: default}}}`); None when the receipt keeps none (made before receipts did, or its code was not
    asked), or what it keeps does not read."""
    recorded = receipt.get(EXPERIMENT_DEFAULTS)
    if not isinstance(recorded, dict):
        return None
    try:
        found = expanded(recorded)
    except (KeyError, TypeError, ValueError, IndexError):
        return None
    if not all(isinstance(item, dict) and isinstance(item.get("components"), dict)
               and isinstance(item.get("session_config"), dict) for item in found.values()):
        return None
    return found


def _session_of(config: dict) -> dict:
    """An experiment's resolved session, from the config file the launcher
    writes for it (`sessions: [session]`, `compile.compiler._experiment_config`),
    without `session_config.sessions_dir`: the launcher sets it to the
    experiment's own folder, so it is not one of its settings."""
    from naavik.config_files.loading import SESSIONS_KEY

    (session,) = config[SESSIONS_KEY]
    settings = session.get("session_config")
    if not isinstance(settings, dict) or "sessions_dir" not in settings:
        return session
    return {**session, "session_config": {key: value for key, value in settings.items() if key != "sessions_dir"}}


def recorded_sessions(receipt: dict) -> dict[str, dict] | None:
    """Each experiment's resolved session by name, as its receipt recorded it
    (`experiment_sessions`; `status.receipt_problem` checked its form); None
    when the receipt records none (written before receipts did)."""
    recorded = receipt.get("experiment_sessions")
    if recorded is None:
        return None
    return expanded(recorded)


def what_ran(plan: ExecutionPlan, mission_file, read, *, mission: str | None, defaults: dict[str, dict] | None) -> dict:
    """What a launch's receipt keeps, beside its experiments' sessions, to tell later what ran without its
    repository or its code as they were: where each value comes from, with each session file as written
    (`origins.experiment_origins`), and what the code fills in (`experiment_defaults`). `mission_file`: the
    mission file as launched, parsed; `read(path)`: a file's bytes at the commit that runs; `mission`: the
    mission file's path (None: generated); `defaults`: the code check's (None: it was not asked). What cannot be
    worked out is left out: it is worked out when asked, as for a launch made before receipts kept it."""
    from naavik.launcher.errors import HpcError
    from naavik.launcher.services.origins import EXPERIMENT_ORIGINS, experiment_origins

    kept: dict = {}
    if not plan.tasks:
        return kept
    try:
        origins = experiment_origins(plan.tasks, {task.name: _session_of(task.config) for task in plan.tasks},
                                     mission_file, read, mission)
    except (HpcError, ValueError, OSError, KeyError):
        origins = None
    if origins is not None:
        kept[EXPERIMENT_ORIGINS] = origins
    if defaults and (found := experiment_defaults(plan, defaults)) is not None:
        kept[EXPERIMENT_DEFAULTS] = found
    return kept


def recorded_experiments(receipt: dict) -> tuple[str, ...]:
    """The names of the experiments whose sessions its receipt records
    (`recorded_sessions`, without making them); none when it records none."""
    return tuple((receipt.get("experiment_sessions") or {"changes": {}})["changes"])


def _changes(base, session, path: tuple = ()) -> list[dict]:
    """What turns `base` into `session` (`experiment_sessions`)."""
    if isinstance(base, dict) and isinstance(session, dict):
        changes = [{"path": [*path, key], "removed": True} for key in base if key not in session]
        for key, value in session.items():
            changes += (_changes(base[key], value, (*path, key)) if key in base
                        else [{"path": [*path, key], "value": value}])
        return changes
    if isinstance(base, list) and isinstance(session, list) and len(base) == len(session):
        return [change for index, (before, after) in enumerate(zip(base, session))
                for change in _changes(before, after, (*path, index))]
    # A value of another type is a change, though Python finds it equal (1 and True, 1 and 1.0).
    same = type(base) is type(session) and base == session
    return [] if same else [{"path": list(path), "value": session}]


def _changed(base: dict, changes: list[dict]) -> dict:
    """`base` with `changes` (`_changes`) made, a copy."""
    import copy

    session = copy.deepcopy(base)
    for change in changes:
        *within, last = change["path"]
        if not within and not isinstance(last, str):
            raise ValueError(f"a change of a session's top names a key, not {last!r}")
        node = session
        for key in within:
            node = node[key]
        if change.get("removed"):
            del node[last]
        else:
            node[last] = copy.deepcopy(change["value"])
    return session


def receipt_path(directory: str, plan: ExecutionPlan) -> str:
    """Where the receipt of `plan`'s mission is."""
    return os.path.join(directory, f"{plan.batch_id}.json")


class Receipt:
    def __init__(self, path: str, data: dict):
        self.path = path
        self.data = data
        self._mirror = None   # (filesystem, remote path)

    @classmethod
    def create(cls, directory: str, plan: ExecutionPlan, info: dict | None = None) -> "Receipt":
        """`info`: where the batch came from and went (profile, SSH host,
        manifest, submitting host), for listing batches later."""
        path = receipt_path(directory, plan)
        if os.path.exists(path):
            raise FileExistsError(f"a receipt for {plan.batch_id} already exists at {path}")
        receipt = cls(path, {
            "execution_protocol_version": plan.protocol_version,
            "batch_id": plan.batch_id,
            "batch_dir": plan.batch_dir,
            "sha": plan.sha,
            "profile": plan.profile,
            "scheduler": plan.scheduler,
            "task_count": len(plan.tasks),
            "group_count": sum(node.kind == "task_set" for node in plan.nodes),
            # The missions whose checkpoints its experiments analyse
            # (`from_mission`); none for a training mission.
            "source_missions": source_missions(plan),
            # The missions whose checkpoints its other experiments start from
            # (fine-tuning); left out when none.
            **({"trained_from": missions} if (missions := trained_from(plan)) else {}),
            # Each experiment's resolved session, to compare launches by
            # (`recorded_sessions`).
            **({"experiment_sessions": sessions} if (sessions := experiment_sessions(plan)) else {}),
            # What each experiment made by `from_mission` analyses
            # (`analysed_checkpoints`); left out when none is.
            **({EXPERIMENT_SOURCES: analysed} if (analysed := experiment_sources(plan)) else {}),
            **(info or {}),
            "status": SUBMITTING,
            "staged": False,
            "created": _now(),
            "error": None,
            "nodes": {
                node.id: {
                    "status": "pending",
                    "job_name": f"{plan.batch_id}.{node.id}",
                    "job_ref": None,
                    "depends_on": list(node.depends_on),
                    "cancel": None,
                    # Where it runs: `job` (the scheduler) or `login` (the
                    # login node); receipts from before say nothing: `job`.
                    "location": node.location,
                }
                for node in plan.nodes
            },
            "submission_order": [],
        })
        receipt.save()
        return receipt

    @property
    def status(self) -> str:
        return self.data["status"]

    def node(self, node_id: str) -> dict:
        return self.data["nodes"][node_id]

    def mirror_to(self, filesystem, remote_path: str) -> None:
        self._mirror = (filesystem, remote_path)
        self.save()

    def save(self) -> None:
        payload = sorted_json(self.data, indent=2) + "\n"
        directory = os.path.dirname(self.path) or "."
        os.makedirs(directory, exist_ok=True)
        descriptor, temporary = tempfile.mkstemp(dir=directory, prefix=".tmp-")
        with os.fdopen(descriptor, "w") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, self.path)
        if self._mirror is not None:
            filesystem, remote_path = self._mirror
            try:
                filesystem.write(remote_path, payload.encode())
                self.data.pop("mirror_error", None)
            except Exception as error:  # the local receipt stays authoritative
                self.data["mirror_error"] = f"{type(error).__name__}: {error}"

    # Transitions -----------------------------------------------------------

    def mark_staged(self) -> None:
        self.data["staged"] = True
        self.save()

    def node_submitting(self, node_id: str) -> None:
        self.node(node_id)["status"] = "submitting"
        self.save()

    def node_submitted(self, node_id: str, job_ref: str, *, held_until: str | None = None) -> None:
        """Handed to the scheduler; `held_until`: submitted held, released
        by that login-node step when it succeeds (cancelled otherwise)."""
        node = self.node(node_id)
        node["status"], node["job_ref"] = "submitted", job_ref
        if held_until is not None:
            node["held_until"] = held_until
        self.data["submission_order"].append(node_id)
        self.save()

    def node_started_on_login(self, node_id: str, job_ref: str, log: str, owner: dict,
                              releases: list[str]) -> None:
        """Handed to the login node: started there detached, where it runs
        on (`log`, relative to the batch directory; `owner`, its process);
        `releases`: the nodes whose held jobs it releases."""
        node = self.node(node_id)
        node.update(status="submitted", job_ref=job_ref, log=log, process=owner, releases=list(releases))
        self.data["submission_order"].append(node_id)
        self.save()


    def node_skipped(self, node_id: str) -> None:
        """A step whose artifact was already ready."""
        self.node(node_id)["status"] = "already ready"
        self.save()

    def node_unknown(self, node_id: str) -> None:
        self.node(node_id)["status"] = "unknown"
        self.save()

    def node_cancelled(self, node_id: str, ok: bool, detail: str) -> None:
        node = self.node(node_id)
        node["status"] = "cancelled" if ok else "cancel failed"
        node["cancel"] = {"ok": ok, "detail": detail}
        self.save()

    def task_cancelled(self, task: str, attempt: int | None, ok: bool, detail: str) -> None:
        """One task's job element cancelled by `cancel --task` (its job, the
        group's array, keeps running for the other tasks)."""
        self.data.setdefault("cancelled_tasks", {})[task] = {
            "attempt": attempt, "ok": ok, "detail": detail, "at": _now(),
        }
        self.save()

    def finish(self, status: str, error: str | None = None) -> None:
        if status not in FINAL_STATUSES:
            raise ValueError(status)
        self.data["status"] = status
        self.data["error"] = error
        self.data["finished"] = _now()
        self.save()

    def submitted_jobs(self) -> list[tuple[str, str]]:
        return [(node_id, self.node(node_id)["job_ref"]) for node_id in self.data["submission_order"]]
