"""The remote entry point: `python -m naavik.launcher.task` (protocol 2;
`training_framework.hpc.task` for plans of protocol 1).

- `--config CFG --record REC --plan PLAN [engine options]`: run one task
  (the README entry point), then write its record.
- `--preflight PLAN`: print the facts preflight compares (B5) as JSON.

Runs inside the batch environment, so it may import the framework.
"""

from __future__ import annotations

import argparse
import glob
import hashlib
import importlib
import importlib.metadata
import json
import os
import signal
import socket
import sys
import tempfile
import traceback
import warnings
from datetime import datetime, timezone

import yaml

from naavik.launcher import CHOOSE_CHECKPOINT_AT_START, CHOSEN_AT_START, EXECUTION_PROTOCOL_VERSION
from naavik.launcher.remote.preflight import PREPARE_ARTIFACT_BINDING
from naavik.launcher.remote.runtime import interpreter_identity
from naavik.runs.facts import environment_hash

#: Plans this framework runs: its own version, and version 1 (the same
#: contract, run as training_framework): an environment updated to this
#: framework still runs missions launched before the rename.
SUPPORTED_PROTOCOL_VERSIONS = (1, EXECUTION_PROTOCOL_VERSION)
INTERRUPTED_EXIT = 75
#: Additional behavior checked by the workstation or bootstrap.
CAPABILITIES = ("resume", "restart", "extend", PREPARE_ARTIFACT_BINDING, CHOOSE_CHECKPOINT_AT_START)
#: `--resume` value of a later attempt that starts again from the config
#: (the task had no checkpoint; `resume --restart`).
RESTART = "-"


def interpreter_facts() -> dict:
    return interpreter_identity()


def framework_facts() -> dict:
    import naavik

    from naavik.distribution import installed_version

    return {"file": os.path.realpath(naavik.__file__), "distribution": installed_version()}




def preflight_facts(plan: dict) -> dict:
    components = {}
    for package in plan["preflight"]["components_packages"]:
        try:
            importlib.import_module(package)
            components[package] = None
        except Exception as error:  # reported, not raised
            components[package] = f"{type(error).__name__}: {error}"
    return {
        "protocol_versions": list(SUPPORTED_PROTOCOL_VERSIONS),
        "capabilities": list(CAPABILITIES),
        "interpreter": interpreter_facts(),
        "framework": framework_facts(),
        "components": components,
        "cluster_paths": {
            path: os.path.exists(path) for path in plan["preflight"]["cluster_paths"]
        },
    }


def _write_atomic(path: str, data: dict) -> None:
    directory = os.path.dirname(path) or "."
    os.makedirs(directory, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(dir=directory, prefix=".tmp-")
    with os.fdopen(descriptor, "w") as handle:
        json.dump(data, handle, indent=2, sort_keys=True)
        handle.write("\n")
    os.replace(temporary, path)


def _provenance(plan: dict) -> dict:
    environment_artifact = next(
        (a for a in plan["artifacts"] if a["kind"] == "environment"), None,
    )
    return {
        "batch_id": plan["batch_id"],
        "execution_protocol_version": plan["protocol_version"],
        "sha": plan["sha"],
        "manifest_hash": plan["manifest_hash"],
        "code_mode": plan["code_mode"],
        "environment_key": plan["environment"]["key"],
        "requirements_hash": environment_artifact["details"]["requirements"] if environment_artifact else None,
        "interpreter": interpreter_facts(),
        "framework_distribution": framework_facts()["distribution"],
        "environment_hash": environment_hash(),
        **({"base_sha": plan["base_sha"], "snapshot": True} if plan.get("base_sha") else {}),
    }


def _run_directories(config: dict) -> list[str]:
    sessions_dir = config["sessions"][0]["session_config"]["sessions_dir"]
    return sorted(glob.glob(os.path.join(sessions_dir, "session_*")))


def log(message: str) -> None:
    """A timestamped line in the task's scheduler log."""
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    print(f"[hpc {stamp}] {message}", flush=True)


def _variant_text(config_path: str) -> str:
    path = os.path.join(os.path.dirname(config_path), "variant.json")
    try:
        with open(path) as handle:
            variant = json.load(handle)
    except (OSError, ValueError):
        return ""
    return " ".join(
        f"{'.'.join(item['address']['path'])}={json.dumps(item['value'])}" for item in variant
    )


def _previous_attempts(record_path: str) -> list[dict]:
    """The records of earlier attempts: the current record, and its history."""
    try:
        with open(record_path) as handle:
            previous = json.load(handle)
    except (OSError, ValueError):
        return []
    history = previous.pop("previous_attempts", [])
    previous.setdefault("attempt", 1)
    return [*history, previous]


#: Beside a task's config: the checkpoint it chose when it started (a
#: source `chosen_at_start`), so every later attempt keeps it.
CHOSEN_SOURCE_FILE = "source.json"


def _complete_checkpoints(mission_dir: str, experiment: str) -> list[tuple[str, int, int | None]]:
    """(path, iteration, the iterations its run was resolved to or None) of each complete checkpoint of `experiment` of the
    mission in `mission_dir`: a directory with its manifest (written last;
    one still being written ends in `.tmp`), as `naavik checkpoints` finds them."""
    found = []
    pattern = os.path.join(glob.escape(mission_dir), "tasks", glob.escape(experiment),
                           "sessions", "session_*", "checkpoints*", "*", "manifest.json")
    for manifest in glob.glob(pattern):
        directory = os.path.dirname(manifest)
        if directory.endswith(".tmp"):
            continue
        try:
            with open(manifest) as handle:
                described = json.load(handle)
        except (OSError, ValueError):
            continue
        iteration, total = described.get("iteration"), described.get("total_iterations")
        if isinstance(iteration, int) and not isinstance(iteration, bool):
            found.append((directory, iteration, total if isinstance(total, int) and not isinstance(total, bool) else None))
    return found


#: Where a task's source keeps the config of the training session that saved its checkpoint.
TRAINING_CONFIG = "training_config"


def with_training_config(source: dict | None) -> dict | None:
    """The task's source with the config of the training session that saved its
    checkpoint (`training_config`, as the checkpoint's manifest has it): every
    setting of that run, where `variant` says only what its launch varied, so
    analyses of runs of launches that varied different settings (one its seed,
    one not) can be compared by each. As it was when the checkpoint has no path
    yet or its manifest no config (older checkpoints); one that cannot be read
    is said, and the task runs."""
    path = source.get("checkpoint") if source else None
    from naavik.session.checkpoint_format import CheckpointFormatError, is_checkpoint, read_manifest

    if not isinstance(path, str) or not path or not is_checkpoint(path) or os.path.isfile(path):
        return source                    # none chosen yet, or one written before checkpoints had a manifest

    try:
        config = read_manifest(path).get("config")
    except (CheckpointFormatError, OSError, ValueError) as error:
        log(f"the training config of its checkpoint is not kept with its source: {error}")
        return source
    return {**source, TRAINING_CONFIG: config} if isinstance(config, dict) else source


def choose_source(source: dict | None, config_path: str) -> dict | None:
    """The task's source with its checkpoint chosen: as planned, or -- for a
    checkpoint chosen when the task starts -- the one chosen by its first
    attempt, else now (written into its config at `into`, and kept).
    Raises RuntimeError when the checkpoint it needs is not there."""
    if not source or CHOSEN_AT_START not in source:
        return source
    planned = {key: value for key, value in source.items() if key != CHOSEN_AT_START}
    kept = os.path.join(os.path.dirname(config_path), CHOSEN_SOURCE_FILE)
    try:
        with open(kept) as handle:
            return {**planned, **json.load(handle)}
    except FileNotFoundError:
        pass
    mission_dir, experiment, iteration = source[CHOSEN_AT_START]["mission_dir"], source["experiment"], source["iteration"]
    found = _complete_checkpoints(mission_dir, experiment)
    if iteration is None:
        chosen = max(found, key=lambda item: (item[1], item[0]), default=None)
    else:
        chosen = max((item for item in found if item[1] == iteration), key=lambda item: item[0], default=None)
    if chosen is None:
        has = ", ".join(str(found_iteration) for found_iteration in sorted({item[1] for item in found})) or "none"
        which = "complete checkpoint" if iteration is None else f"complete checkpoint at iteration {iteration}"
        raise RuntimeError(f"{experiment} of {source['mission']} ({mission_dir}) has no {which} "
                           f"(it has: {has}), so there is nothing to analyse")
    from naavik.config_files import address as addresses

    into, problems = addresses.parse_address(source["into"], "source.into")
    if into is None:
        raise RuntimeError(f"the task's source cannot say where its checkpoint goes: {'; '.join(problems)}")
    with open(config_path) as handle:
        config = yaml.safe_load(handle)
    config["sessions"][0] = addresses.write(config["sessions"][0], into, chosen[0])
    directory = os.path.dirname(config_path)
    descriptor, temporary = tempfile.mkstemp(dir=directory, prefix=".tmp-")
    with os.fdopen(descriptor, "w") as handle:
        yaml.safe_dump(config, handle, sort_keys=False)
    os.replace(temporary, config_path)
    choice = {"checkpoint": chosen[0], "iteration": chosen[1],
              **({"total_iterations": chosen[2]} if chosen[2] is not None else {})}
    _write_atomic(kept, choice)
    log(f"chose {experiment} of {source['mission']} at iteration {chosen[1]}: {chosen[0]}")
    return {**planned, **choice}


def run_task(config_path: str, record_path: str, plan_path: str,
             engine_options: list[str], resume: str | None = None, attempt: int = 1,
             extend: str | None = None) -> int:
    interrupted = False

    def on_sigint(signum, frame):
        nonlocal interrupted
        interrupted = True
        signal.default_int_handler(signum, frame)

    # A shell starts background jobs with SIGINT ignored, and Python then
    # never installs its KeyboardInterrupt handler; the wrapper forwards the
    # scheduler's shutdown signal as SIGINT, so it must be handled here.
    signal.signal(signal.SIGINT, on_sigint)

    with open(plan_path) as handle:
        plan = json.load(handle)
    task_name = os.path.relpath(os.path.dirname(config_path), os.path.join(plan["batch_dir"], "tasks"))
    entry = next((task for task in plan.get("tasks", []) if task.get("name") == task_name), {})
    source, status, error = entry.get("source"), 0, None
    try:
        source = choose_source(source, config_path)
    except (RuntimeError, OSError) as caught:
        status, error = 1, f"its checkpoint cannot be chosen: {caught}"
        log(error)
    else:
        source = with_training_config(source)
    with open(config_path, "rb") as handle:
        config_bytes = handle.read()
    config = yaml.safe_load(config_bytes)
    log(f"task {task_name} | {_variant_text(config_path) or 'no matrix values'}")
    log(f"batch {plan['batch_id']} | commit {plan['sha'][:12]} | host {socket.gethostname()} | "
        f"GPUs {os.environ.get('CUDA_VISIBLE_DEVICES', 'not set')}")
    log(f"config {config_path}")
    restart = resume == RESTART
    if restart:
        log(f"attempt {attempt}: restarting from the config (no checkpoint to resume from)")
        resume = None
    elif resume:
        log(f"attempt {attempt}: resuming from {resume}")
    # An extension: the attempt's overrides (`--extend`, a JSON list of
    # PATH=VALUE, the same for every task of the attempt) applied to the
    # checkpoint's session by the engine's extension rules.
    overrides: list[str] = []
    if extend:
        with open(extend) as handle:
            overrides = json.load(handle)
        if not resume or not isinstance(overrides, list) or not overrides:
            raise SystemExit(f"--extend {extend}: an extension needs a checkpoint (--resume) and a "
                             "non-empty list of PATH=VALUE overrides")
        log(f"attempt {attempt}: extending with {' '.join(overrides)}")
    started = datetime.now(timezone.utc).isoformat()
    # The engine's run record says which batch task it is, and that the code
    # is the batch's (the staged checkout is not inspected).
    os.environ["NAAVIK_RUN_CONTEXT"] = json.dumps({
        "batch_id": plan["batch_id"], "task": task_name, "attempt": attempt,
        "scheduler": plan["scheduler"], "restarted": restart,
        **({"note": plan["description"]} if plan.get("description") else {}),
        "code": {"sha": plan["sha"], "base_sha": plan.get("base_sha"),
                 "snapshot": bool(plan.get("base_sha"))},
    })
    engine = None
    try:
        if error is not None:
            raise RuntimeError(error)
        from naavik.config_files import SessionsListWarning
        from naavik.engine import Configurator, TrainingEngine

        if overrides:
            sys.argv = [sys.argv[0], "--extend-session-from-checkpoint", resume, *engine_options,
                        "--override", *overrides]
        elif resume:
            # The checkpoint holds the session (config, iteration, RNG, data
            # position); only the launch topology comes from this run.
            sys.argv = [sys.argv[0], "--resume-session-from-checkpoint", resume, *engine_options]
        else:
            sys.argv = [sys.argv[0], "--config", config_path, *engine_options]
        with warnings.catch_warnings():
            # The launcher writes experiment configs as `sessions: [entry]` on
            # purpose: every framework version a mission may run reads it.
            warnings.simplefilter("ignore", SessionsListWarning)
            configurator = Configurator()
        from naavik.runs.registry import RUN_RECORDS, recording_in

        # A mission's runs are recorded with it.
        from naavik.paths import env, variable_name

        if env("RUNS") not in (None, "", "off"):
            log(f"{variable_name('RUNS')} is set, but a mission's runs are recorded in its {RUN_RECORDS}")
        with recording_in(os.path.join(plan["batch_dir"], RUN_RECORDS)):
            engine = TrainingEngine(configurator)
            with engine:
                engine.start_session()
    except KeyboardInterrupt:
        interrupted = True
    except BaseException as caught:  # recorded, then reported by the exit status
        status = 1
        error = "".join(traceback.format_exception(caught))
        traceback.print_exc()
    record = {
        **_provenance(plan),
        "task_config": config_path,
        "config_file_sha256": hashlib.sha256(config_bytes).hexdigest(),
        "run_directories": _run_directories(config),
        "interrupted": interrupted,
        "exit_status": INTERRUPTED_EXIT if interrupted else status,
        "error": error,
        "started": started,
        "finished": datetime.now(timezone.utc).isoformat(),
        "attempt": attempt,
        "run_id": engine.run_id if engine is not None else None,
    }
    if entry.get("config_file"):
        record["config_file"] = entry["config_file"]
    if source:
        record["source"] = source
    if plan.get("description"):
        record["note"] = plan["description"]
    if resume:
        record["resumed_from"] = resume
    if overrides:
        record["extended_with"] = overrides
    if restart:
        record["restarted"] = True
    if resume or restart:
        record["previous_attempts"] = _previous_attempts(record_path)
    _write_atomic(record_path, record)
    outcome = "interrupted" if interrupted else ("ok" if status == 0 else "failed")
    log(f"finished: exit {record['exit_status']} ({outcome}) | record {record_path}")
    return record["exit_status"]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m naavik.launcher.task")
    parser.add_argument("--preflight", metavar="PLAN")
    parser.add_argument("--prepare", metavar="NODE")
    parser.add_argument("--config")
    parser.add_argument("--record")
    parser.add_argument("--plan")
    parser.add_argument("--resume", metavar="CHECKPOINT",
                        help="continue the task from this checkpoint (a later attempt)")
    parser.add_argument("--attempt", type=int, default=1)
    parser.add_argument("--extend", metavar="OVERRIDES_JSON",
                        help="extend the session of --resume with these overrides (a later attempt)")
    args, engine_options = parser.parse_known_args(argv)
    if args.preflight:
        with open(args.preflight) as handle:
            plan = json.load(handle)
        print(json.dumps(preflight_facts(plan), sort_keys=True))
        return 0
    if args.prepare:
        if not args.plan:
            parser.error("--prepare needs --plan")
        from naavik.launcher.remote.prepare import run_prepare

        return run_prepare(args.plan, args.prepare)
    if not (args.config and args.record and args.plan):
        parser.error("a task needs --config, --record, and --plan")
    return run_task(args.config, args.record, args.plan, engine_options,
                    resume=args.resume, attempt=args.attempt, extend=args.extend)


if __name__ == "__main__":
    sys.exit(main())
