"""The submission receipt (building block B11).

Acceptance criterion: no submitted job is ever omitted from the receipt. It
is created before the first remote mutation, and every change rewrites it
atomically: locally always, and mirrored into the batch directory once that
exists.
"""

from __future__ import annotations

import json
import os
import tempfile
from datetime import datetime, timezone

from naavik.launcher.compile.plan import ExecutionPlan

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


def source_missions(plan: ExecutionPlan) -> list[str]:
    """The missions whose checkpoints `plan`'s experiments analyse (each
    task's `source`, from a recipe's `from_mission`), sorted."""
    return sorted({task.source["mission"] for task in plan.tasks if task.source})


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
        payload = json.dumps(self.data, indent=2, sort_keys=True) + "\n"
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
