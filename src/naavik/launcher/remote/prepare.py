"""A `prepare` node's work on the cluster (`hpc.task --prepare NODE --plan P`):
build or download one data path under the B3 lease.

Success means exit status 0 and the path exists; only then is the ready
marker written. On takeover the command simply runs again (it must be safe to
re-run); user data is never deleted. Each stage is also a `step.*` event in
the step's store (`step_events`).
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import time

from naavik.launcher.compile.data import expand_command
from naavik.launcher.remote.lease import Lease, check_marker, write_marker
from naavik.launcher.remote.runtime import StdlibFilesystem, current_owner, owner_probe
from naavik.launcher.remote.step_events import StepEvents, StepStage, step_outcome


def log(message: str) -> None:
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    print(f"[hpc prepare {stamp}] {message}", flush=True)


class PrepareStopped(RuntimeError):
    """Told to stop (SIGTERM): by `naavik cancel`, or by the host."""


def _terminated(signum, frame):
    raise PrepareStopped("stopped (SIGTERM)")


def run_prepare(plan_path: str, node_id: str) -> int:
    with open(plan_path) as handle:
        plan = json.load(handle)
    nodes = (item for item in plan["nodes"] if item["kind"] == "prepare")
    artifacts = (item for item in plan["artifacts"] if item["kind"] == "prepare")
    node, artifact = next((step, item) for step, item in zip(nodes, artifacts, strict=True)
                          if step["id"] == node_id)
    if artifact["key"] != node["artifact"]:
        raise RuntimeError(f"data preparation step {node_id} does not match its artifact")
    location, key = artifact["location"], artifact["key"]
    filesystem = StdlibFilesystem()
    record = {"node": node_id, "batch_id": plan["batch_id"], "sha": plan["sha"],
              "key": key, "location": location, "owner": current_owner(plan["scheduler"]),
              "status": None, "error": None}
    started = time.time()
    status, stopped = 1, False
    events = StepEvents(plan["batch_dir"], node_id, say=log)
    events.started(node_id, node["location"], plan["scheduler"])
    # Told to stop, it releases its lease and records it.
    previous = signal.signal(signal.SIGTERM, _terminated)
    log(f"{node_id}: data source '{artifact['source']}' at {location}")
    try:
        if check_marker(filesystem, location, key, log):
            record["status"] = "already ready"
            log("already ready; nothing to do")
        else:
            lease = Lease(filesystem, owner_probe(plan["scheduler"]),
                          location, record["owner"], notify=log)
            with events.stage(StepStage.WAIT_FOR_LEASE):
                lease.acquire()
            try:
                if check_marker(filesystem, location, key):
                    record["status"] = "made ready meanwhile"
                    log("another job prepared it meanwhile")
                else:
                    command = expand_command(artifact["details"]["command"], location)
                    log("running: " + " ".join(command))
                    with events.stage(StepStage.PREPARE_DATA, {"source": artifact["source"]}):
                        result = subprocess.run(command, cwd=f"{plan['batch_dir']}/source")
                        if result.returncode != 0:
                            raise RuntimeError(f"command exited {result.returncode}: {command}")
                        if not os.path.exists(location):
                            raise RuntimeError(f"command succeeded but did not create {location}")
                    with events.stage(StepStage.MARK_READY):
                        write_marker(filesystem, location, key)
                    record["status"] = "prepared"
                    log("prepared")
            finally:
                lease.release()
        status = 0
    except Exception as error:   # recorded, then reported by the exit status
        record["status"], record["error"] = "failed", f"{type(error).__name__}: {error}"
        stopped = isinstance(error, PrepareStopped)
        log("FAILED: " + record["error"])
    finally:
        signal.signal(signal.SIGTERM, previous)
    record["duration_seconds"] = round(time.time() - started, 3)
    filesystem.write(f"{plan['batch_dir']}/nodes/{node_id}/record.json",
                     (json.dumps(record, indent=2, sort_keys=True) + "\n").encode())
    # After its record: the step's state never waits for its events.
    events.finished(step_outcome(record["status"], stopped), record["error"])
    return status
