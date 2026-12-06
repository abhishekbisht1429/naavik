"""Operations: an action prepared (`POST /operations/{kind}/prepare`, what
it would do), confirmed (`POST /operations/{kind}`), followed
(`/operations/{operation}/events`) and cancelled. The kinds:
`launcher.actions.experiments` (resume, cancel, fetch) and `runs.sync`
(sync). Each runs as `naavik.bridge.operations` keeps it."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import Field

from naavik.bridge.api.errors import ErrorBody
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.paging import page
from naavik.bridge.api.v1 import configs
from naavik.bridge.api.v1.configs import LaunchRequest
from naavik.bridge.api.v1.routing import (
    FromDomain,
    Page,
    Reading,
    bridge_operations,
    domain_operation,
    domain_route,
    domain_stream,
    run_registry,
)
from naavik.launcher.actions import experiments
from naavik.launcher.actions.hosts import target_ports
from naavik.launcher.actions.missions import LaunchPlan
from naavik.launcher.compile.plan import Artifact
from naavik.launcher.errors import PlanChanged
from naavik.launcher.ports.targets import target_of_profile
from naavik.launcher.services.artifacts import DataUploader, pending_uploads

router = APIRouter(tags=["operations"])


def _mission(plan) -> str:
    return plan.receipt["batch_id"]


# -- resume ------------------------------------------------------------------------------


class ResumeRequest(ApiModel):
    """Which experiments of `mission` to resume, and how (`naavik resume`)."""

    mission: str
    #: None: every one that can.
    experiments: list[str] | None = None
    include_failed: bool = False
    #: Experiment -> the checkpoint (a path on the host) it resumes from.
    checkpoints: dict[str, str] = {}
    #: Run those without a checkpoint again from their config.
    restart: bool = False
    walltime: str | None = None
    cpus: int | None = None
    memory: str | None = None
    max_parallel: int | None = None


class ResumedExperiment(FromDomain):
    """An experiment a resume starts (`services.resume.Candidate`)."""

    task: str
    state: str
    #: Its checkpoint on the host; None: from its config (restarted).
    checkpoint: str | None
    iteration: int | None
    max_iterations: int | None


class SkippedExperiment(FromDomain):
    task: str
    state: str
    reason: str | None


class ResumeSummary(FromDomain):
    """What a resume would do (`actions.experiments.ResumePlan`)."""

    kind: Literal["resume"] = "resume"
    mission: str
    attempt: int
    would_do: list[str]
    chosen: list[ResumedExperiment]
    skipped: list[SkippedExperiment]

    @classmethod
    def of(cls, plan) -> "ResumeSummary":
        from naavik.launcher.services.resume import RESTART

        chosen = [ResumedExperiment(task=c.task, state=c.state,
                                    checkpoint=None if c.checkpoint == RESTART else c.checkpoint,
                                    iteration=c.iteration, max_iterations=c.max_iterations)
                  for c in plan.chosen]
        return cls(mission=_mission(plan), attempt=plan.attempt.attempt, would_do=plan.would_do,
                   chosen=chosen, skipped=plan.skipped)


class ResumeDone(ApiModel):
    """The attempt a resume submitted (its receipt entry)."""

    kind: Literal["resume"] = "resume"
    attempt: int
    experiments: list[str]

    @classmethod
    def of(cls, entry: dict) -> "ResumeDone":
        return cls(attempt=entry["attempt"], experiments=sorted(entry["tasks"]))


# -- extend ------------------------------------------------------------------------------


class ExtendRequest(ApiModel):
    """Extend finished experiments of `mission` with changed settings (`naavik
    extend`): each from its newest checkpoint, by the engine's extension rules."""

    mission: str
    #: PATH=VALUE, as `naavik extend --override` takes them; at least one.
    overrides: list[str] = Field(min_length=1)
    #: None: every finished one.
    experiments: list[str] | None = None
    walltime: str | None = None
    cpus: int | None = None
    memory: str | None = None
    max_parallel: int | None = None


class ExtendSummary(ResumeSummary):
    """What an extension would do (`actions.experiments.ResumePlan` with
    overrides)."""

    kind: Literal["extend"] = "extend"
    #: The overrides each experiment is extended with.
    overrides: list[str]

    @classmethod
    def of(cls, plan) -> "ExtendSummary":
        resumed = ResumeSummary.of(plan)
        return cls(**{**resumed.model_dump(), "kind": "extend"}, overrides=list(plan.attempt.overrides))


class ExtendDone(ApiModel):
    """The attempt an extension submitted (its receipt entry)."""

    kind: Literal["extend"] = "extend"
    attempt: int
    experiments: list[str]
    overrides: list[str]

    @classmethod
    def of(cls, entry: dict) -> "ExtendDone":
        return cls(attempt=entry["attempt"], experiments=sorted(entry["tasks"]),
                   overrides=list(entry.get("overrides", [])))


# -- cancel ------------------------------------------------------------------------------


class CancelRequest(ApiModel):
    """Cancel `mission`'s jobs: all, or those of `experiments`."""

    mission: str
    experiments: list[str] = []


class JobToCancel(FromDomain):
    """A job a cancel stops (`services.control.Cancel`)."""

    label: str
    job_ref: str
    #: Set when only this experiment's part of its job is cancelled.
    task: str | None


class CancelSummary(FromDomain):
    """What a cancel would do (`actions.experiments.CancelPlan`)."""

    kind: Literal["cancel"] = "cancel"
    mission: str
    would_do: list[str]
    chosen: list[JobToCancel]
    #: Why each other named experiment is left alone.
    skipped: list[str]

    @classmethod
    def of(cls, plan) -> "CancelSummary":
        return cls(mission=_mission(plan), would_do=plan.would_do, chosen=plan.chosen,
                   skipped=plan.skipped)


class CancelledJob(ApiModel):
    label: str
    job_ref: str
    ok: bool
    detail: str


class CancelDone(ApiModel):
    """What each job's cancel did."""

    kind: Literal["cancel"] = "cancel"
    jobs: list[CancelledJob]

    @classmethod
    def of(cls, outcomes) -> "CancelDone":
        return cls(jobs=[CancelledJob(label=o.item.label, job_ref=o.item.job_ref, ok=o.ok,
                                      detail=o.detail) for o in outcomes])


# -- fetch -------------------------------------------------------------------------------


class FetchRequest(ApiModel):
    """What of `mission` to fetch, into where `naavik fetch` run in the
    repository would put it."""

    mission: str
    #: None: those in `state`.
    experiments: list[str] | None = None
    state: Literal["done", "finished", "all"] = "done"
    checkpoints: Literal["latest", "all", "none"] = "latest"
    #: Patterns of other files to fetch.
    include: list[str] = []
    logs: bool = True


class FetchSummary(FromDomain):
    """What a fetch would copy (`actions.experiments.FetchPlan`)."""

    kind: Literal["fetch"] = "fetch"
    mission: str
    would_do: list[str]
    #: Set when the results are on this machine already: nothing to copy.
    results_here: str | None
    destination: str | None
    files: int
    total_bytes: int
    bytes_to_fetch: int
    #: Files (and their bytes) already there, from an earlier fetch.
    present: int
    present_bytes: int

    @classmethod
    def of(cls, plan) -> "FetchSummary":
        return cls(mission=_mission(plan), would_do=plan.would_do, results_here=plan.results_here,
                   destination=str(plan.local_root) if plan.local_root else None,
                   files=len(plan.files), total_bytes=plan.total_bytes,
                   bytes_to_fetch=plan.bytes_to_fetch, present=plan.present,
                   present_bytes=plan.present_bytes)


class FetchDone(ApiModel):
    """What a fetch copied (`actions.experiments.FetchResult`)."""

    kind: Literal["fetch"] = "fetch"
    files: int
    fetched: int
    bytes: int
    #: Checkpoint -> its problems ([]: it verified).
    verified: dict[str, list[str]]
    bad_checkpoints: int
    #: The index of what was fetched.
    index: str

    @classmethod
    def of(cls, result) -> "FetchDone":
        return cls(files=result.summary.files, fetched=result.summary.fetched,
                   bytes=result.summary.bytes, verified=result.verified,
                   bad_checkpoints=result.bad_checkpoints, index=result.index)


# -- sync --------------------------------------------------------------------------------


class SyncRequest(ApiModel):
    """Which hosts' runs to copy into this registry: `hosts`, every one
    (`all_hosts`), else the hosts file's default host."""

    hosts: list[str] = []
    all_hosts: bool = False


class HostsToSync:
    """A prepared sync: the registry (`root`) and the hosts it copies from."""

    def __init__(self, root, hosts: list[str]):
        self.root, self.hosts = root, hosts


class SyncSummary(ApiModel):
    """The hosts a sync would copy runs from."""

    kind: Literal["sync"] = "sync"
    mission: None = None
    hosts: list[str]

    @classmethod
    def of(cls, plan: HostsToSync) -> "SyncSummary":
        return cls(hosts=plan.hosts)


class SyncedHost(FromDomain):
    """One host's sync (`runs.sync.HostSynced`)."""

    host: str
    #: "here", "none_yet", "copied" or "failed".
    outcome: str
    copied: int
    target: str | None
    registry: str | None
    error: str | None


class SyncDone(ApiModel):
    kind: Literal["sync"] = "sync"
    hosts: list[SyncedHost]

    @classmethod
    def of(cls, synced) -> "SyncDone":
        return cls(hosts=[SyncedHost.model_validate(host, from_attributes=True) for host in synced])


# -- launch ------------------------------------------------------------------------------


class LaunchUpload(ApiModel):
    name: str
    source: str
    destination: str
    bytes: int | None


class LaunchUploads(ApiModel):
    items: list[LaunchUpload]
    known_bytes: int
    limit_bytes: int
    unknown_size: bool
    over_limit: bool

    @classmethod
    def of(cls, pending: list[Artifact], limit: int) -> "LaunchUploads":
        total = DataUploader.total_size(pending)
        return cls(
            items=[LaunchUpload(name=a.source, source=a.details["local"],
                                destination=a.location, bytes=a.details.get("size")) for a in pending],
            known_bytes=total, limit_bytes=limit,
            unknown_size=any(a.details.get("size") is None for a in pending),
            over_limit=total > limit,
        )


@dataclass(frozen=True)
class PreparedLaunch:
    plan: LaunchPlan
    uploads: list[Artifact]

    def review(self, _plan, summary) -> bool:
        """The prepared operation ID confirms the uploads shown in its summary."""
        if summary.pending_uploads and (
                summary.upload_limit != self.plan.profile.upload_limit
                or any(item not in self.uploads for item in summary.pending_uploads)):
            raise PlanChanged("Pending data uploads or their threshold changed. "
                              "Prepare the launch again to review the current uploads.")
        return True


class LaunchSummary(ApiModel):
    """What a launch would do (`actions.missions.LaunchPlan`): what is
    launched (an edit's `session_file`, or a `mission_file`), the host, its
    experiments, and every check's notes."""

    kind: Literal["launch"] = "launch"
    #: None until it is launched: a mission's id is made when it is.
    mission: None = None
    #: The edit's session file; None for a mission file.
    session_file: str | None
    #: The mission file (the repository's); None for an edit.
    mission_file: str | None
    host: str
    #: An edit's one experiment; None for a mission file (see `experiments`).
    experiment: str | None
    experiments: list[str]
    would_do: list[str]
    notes: list[str]
    uploads: LaunchUploads | None = None

    @classmethod
    def of(cls, prepared: PreparedLaunch) -> "LaunchSummary":
        plan = prepared.plan
        compiled = plan.mission.plan
        names = [task.name for task in compiled.tasks]
        from_session = plan.mission_file is None
        return cls(session_file=plan.mission.label if from_session else None,
                   mission_file=plan.mission_file,
                   host=compiled.profile, experiment=names[0] if from_session else None,
                   experiments=names, would_do=plan.would_do, notes=list(compiled.notes),
                   uploads=(LaunchUploads.of(prepared.uploads, plan.profile.upload_limit)
                            if prepared.uploads else None))


class LaunchDone(ApiModel):
    """What a launch did (`actions.missions.LaunchResult`): the mission,
    whether its jobs were submitted, and why not."""

    kind: Literal["launch"] = "launch"
    mission: str
    submitted: bool
    #: The receipt's status: "submitted", or "staged" when it was not.
    status: str
    error: str | None
    notes: list[str]

    @classmethod
    def of(cls, result) -> "LaunchDone":
        receipt = result.receipt.data
        return cls(mission=receipt["batch_id"], submitted=result.submitted,
                   status=receipt["status"], error=receipt.get("error"), notes=list(result.notes))


class WorkstationFetchSummary(ApiModel):
    kind: Literal["fetch-datasets"] = "fetch-datasets"
    mission: None = None
    would_do: list[str]

    @classmethod
    def of(cls, plan) -> "WorkstationFetchSummary":
        return cls(would_do=list(plan.would_do))


class WorkstationFetchDone(ApiModel):
    kind: Literal["fetch-datasets"] = "fetch-datasets"
    sources: list[str]

    @classmethod
    def of(cls, sources) -> "WorkstationFetchDone":
        return cls(sources=sources)


# -- operations --------------------------------------------------------------------------

Summary = Annotated[ResumeSummary | ExtendSummary | CancelSummary | FetchSummary | SyncSummary | LaunchSummary
                    | WorkstationFetchSummary,
                    Field(discriminator="kind")]
Result = Annotated[ResumeDone | ExtendDone | CancelDone | FetchDone | SyncDone | LaunchDone | WorkstationFetchDone,
                   Field(discriminator="kind")]


class OperationView(FromDomain):
    """An operation (`naavik.bridge.operations.Operation`)."""

    operation: str
    kind: str
    mission: str | None
    #: "running", "succeeded", "failed", "cancelled" or "interrupted".
    state: str
    #: What it was confirmed as doing.
    summary: Summary
    created: datetime
    finished: datetime | None
    #: Asked to stop at its next step.
    cancel_requested: bool
    result: Result | None
    error: ErrorBody | None


def _launch(prepared: PreparedLaunch, report, cancellation):
    from naavik.launcher.actions.missions import launch_prepared

    return launch_prepared(prepared.plan, review=prepared.review, report=report, cancellation=cancellation)


@domain_operation(router, "launch", summary=LaunchSummary, run=_launch, result=LaunchDone,
                  started=OperationView)
def prepare_launch(request: LaunchRequest, http: Request, reading: Reading = Depends()):
    """What launching an edit as a mission of one experiment (`naavik launch
    --session`), or a committed mission file (`naavik launch MISSION_FILE`),
    would do, compiled with every check."""
    report = reading.arguments["report"]
    plan = configs.prepare_launch(request, Path(http.app.state.settings.repository).resolve(),
                                  report, fetch_here=True)
    pending = []
    if any(artifact.kind == "upload" for artifact in plan.mission.plan.artifacts):
        ports = target_ports(target_of_profile(plan.profile), report)
        pending = pending_uploads(plan.mission.plan, ports.filesystem)
    return PreparedLaunch(plan, pending)


def _resume(plan, report, cancellation):
    return experiments.resume_experiments(plan, report=report, cancellation=cancellation)


def _fetch_datasets(plan, report, cancellation):
    from naavik.launcher.actions.workstation_data import fetch_workstation_data

    return fetch_workstation_data(plan, report=report, cancellation=cancellation)


@domain_operation(router, "fetch-datasets", summary=WorkstationFetchSummary, run=_fetch_datasets,
                  result=WorkstationFetchDone, started=OperationView)
def prepare_fetch_datasets(request: LaunchRequest, http: Request, reading: Reading = Depends()):
    """Review the missing workstation data for this launch before starting any downloads."""
    from naavik.launcher.actions.workstation_data import prepare_workstation_fetch

    root = Path(http.app.state.settings.repository).resolve()
    return prepare_workstation_fetch(lambda report: configs.prepare_launch(request, root, report, fetch_here=False),
                                     reading.arguments["report"])


@domain_operation(router, "resume", summary=ResumeSummary, run=_resume, result=ResumeDone,
                  started=OperationView)
def prepare_resume(request: ResumeRequest, reading: Reading = Depends()):
    """What resuming experiments of a mission would do (`naavik resume`)."""
    from naavik.launcher.services.resume import ResourceChanges

    changes = ResourceChanges(walltime=request.walltime, cpus=request.cpus,
                              memory=request.memory, max_parallel=request.max_parallel)
    return experiments.prepare_resume(
        request.mission, **reading.arguments, changes=changes, experiments=request.experiments,
        include_failed=request.include_failed, restart=request.restart,
        checkpoints=[f"{name}={path}" for name, path in request.checkpoints.items()])


@domain_operation(router, "extend", summary=ExtendSummary, run=_resume, result=ExtendDone,
                  started=OperationView)
def prepare_extend(request: ExtendRequest, reading: Reading = Depends()):
    """What extending finished experiments of a mission would do (`naavik extend`)."""
    from naavik.launcher.services.resume import ResourceChanges

    changes = ResourceChanges(walltime=request.walltime, cpus=request.cpus,
                              memory=request.memory, max_parallel=request.max_parallel)
    return experiments.prepare_resume(request.mission, **reading.arguments, changes=changes,
                                      experiments=request.experiments, extension=request.overrides)


def _cancel(plan, report, cancellation):
    return experiments.cancel_jobs(plan, report=report, cancellation=cancellation)


@domain_operation(router, "cancel", summary=CancelSummary, run=_cancel, result=CancelDone,
                  started=OperationView)
def prepare_cancel(request: CancelRequest, reading: Reading = Depends()):
    """Which jobs of a mission cancelling would stop (`naavik cancel`)."""
    return experiments.prepare_cancel(request.mission, **reading.arguments,
                                      experiments=request.experiments)


def _fetch(plan, report, cancellation):
    return experiments.fetch_sessions(plan, report=report, cancellation=cancellation)


@domain_operation(router, "fetch", summary=FetchSummary, run=_fetch, result=FetchDone,
                  started=OperationView)
def prepare_fetch(request: FetchRequest, http: Request, reading: Reading = Depends()):
    """What fetching a mission's results would copy, into where `naavik
    fetch` run in the repository puts them."""
    return experiments.prepare_fetch(
        request.mission, **reading.arguments, experiments=request.experiments,
        state=request.state, checkpoints=request.checkpoints, include=request.include,
        logs=request.logs,
        destination=experiments.fetch_destination(http.app.state.settings.repository))


def _sync(plan: HostsToSync, report, cancellation):
    from naavik.runs.sync import sync_runs

    return sync_runs(plan.root, hosts=plan.hosts, cancellation=cancellation)


@domain_operation(router, "sync", summary=SyncSummary, run=_sync, result=SyncDone,
                  started=OperationView)
def prepare_sync(request: SyncRequest, root=Depends(run_registry)):
    """The hosts whose runs syncing would copy into this machine's
    registry (`naavik runs sync`)."""
    from naavik.runs.sync import hosts_to_sync

    _, hosts = hosts_to_sync(None, request.hosts, request.all_hosts)
    return HostsToSync(root, hosts)


# -- following them ----------------------------------------------------------------------


@domain_route(router, "/operations", Page[OperationView])
def operations(mission: str | None = None, cursor: str | None = None,
               limit: Annotated[int, Query(ge=1, le=500)] = 50,
               kept=Depends(bridge_operations)):
    """The operations kept, newest first (of `mission`, when given)."""
    items, next_cursor = page(kept.listing(mission=mission), lambda item: item.operation,
                              cursor=cursor, limit=limit)
    return {"items": items, "next_cursor": next_cursor}


@domain_route(router, "/operations/{operation}", OperationView)
def operation(operation: str, kept=Depends(bridge_operations)):
    """An operation: where it stands, and how it ended."""
    return kept.get(operation)


@domain_stream(router, "/operations/{operation}/events")
def operation_events(operation: str, kept=Depends(bridge_operations)):
    """An operation's log, which is all there is of it: `operation.started`,
    what it reports as it runs (`operation.progress`, `.info`, `.note`,
    `.warning`), `operation.cancel_requested`, ended by `operation.finished`."""
    return kept.events(operation)


@router.post("/operations/{operation}/cancel", response_model=OperationView, status_code=202)
def cancel_operation(operation: str, kept=Depends(bridge_operations)) -> Any:
    """Ask a running operation to stop at its next step."""
    return OperationView.model_validate(kept.cancel(operation).as_json())
