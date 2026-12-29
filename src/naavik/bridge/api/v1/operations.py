"""Operations: an action prepared (`POST /operations/{kind}/prepare`, what
it would do), confirmed (`POST /operations/{kind}`), followed
(`/operations/{operation}/events`) and cancelled. The kinds:
`launcher.actions.experiments` (resume, cancel, fetch) and `runs.sync`
(sync). Each runs as `naavik.bridge.operations` keeps it."""

from __future__ import annotations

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
from naavik.launcher.actions.missions import LaunchPlan
from naavik.launcher.compile.plan import Artifact
from naavik.launcher.services.artifacts import DataUploader

router = APIRouter(tags=["operations"])


def _mission(plan) -> str:
    return plan.receipt["batch_id"]


# -- resume ------------------------------------------------------------------------------


class ResumeRequest(ApiModel):
    """Which experiments of the launch `mission` to resume, and how (`naavik resume`)."""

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
    #: What to know of it beside what it would do (others of the launch still running); none in an
    #: operation kept from before it was said.
    notes: list[str] = []

    @classmethod
    def of(cls, plan) -> "ResumeSummary":
        from naavik.launcher.services.resume import RESTART

        chosen = [ResumedExperiment(task=c.task, state=c.state,
                                    checkpoint=None if c.checkpoint == RESTART else c.checkpoint,
                                    iteration=c.iteration, max_iterations=c.max_iterations)
                  for c in plan.chosen]
        return cls(mission=_mission(plan), attempt=plan.attempt.attempt, would_do=plan.would_do,
                   chosen=chosen, skipped=plan.skipped, notes=plan.notes)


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
    """Extend finished experiments of the launch `mission` with changed settings (`naavik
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
    """Cancel the jobs of the launch `mission`: all, or those of `experiments`."""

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
    """What of the launch `mission` to fetch, into where `naavik fetch` run in the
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


class LaunchCopiedFrom(ApiModel):
    """Where a checkpoint copy's checkpoint is (`compile.data.COPIED_FROM`)."""

    #: The machine it is on (an SSH host's name, or this machine's).
    host: str
    #: It is on this machine: the copy is sent from it, with nothing to fetch.
    on_this_machine: bool
    #: The launch runs on this machine: the copy is the training's fetched
    #: copy here (`destination`), made by fetching it; nothing is sent.
    fetch_only: bool
    #: Its folder there.
    checkpoint: str


class LaunchUpload(ApiModel):
    """A copy from this machine to the host: a data source, or a checkpoint
    copy (`copied_from`)."""

    name: str
    source: str
    #: Where it goes on the host (`<content key>` in it: worked out when the
    #: launch runs).
    destination: str
    #: None: not known (before the launch checks it, or a copy with a
    #: declared `content_version`).
    bytes: int | None
    #: A checkpoint copy's original, fetched from its host into `source`
    #: first unless it is on this machine; None for a data source.
    copied_from: LaunchCopiedFrom | None = None


class LaunchUploads(ApiModel):
    """The uploads a launch would make now, and the host's threshold above
    which they are confirmed (`confirm_uploads_over`): what a launch asks
    about (`confirm_uploads`)."""

    items: list[LaunchUpload]
    known_bytes: int
    limit_bytes: int | None
    unknown_size: bool
    over_limit: bool

    @classmethod
    def of(cls, pending: list[Artifact], limit: int | None) -> "LaunchUploads":
        total = DataUploader.total_size(pending)
        return cls(
            items=[_upload_view(artifact) for artifact in pending],
            known_bytes=total, limit_bytes=limit,
            unknown_size=any(a.details.get("size") is None for a in pending),
            over_limit=limit is not None and total > limit,
        )


def _upload_view(artifact: Artifact) -> LaunchUpload:
    from naavik.launcher.compile.data import COPIED_FROM, FETCHED_COPY, shown_location
    from naavik.launcher.ports.targets import Target, this_machine

    original = artifact.details.get(COPIED_FROM)
    copied_from = None
    if original is not None:
        host = Target(**original["host"])
        copied_from = LaunchCopiedFrom(host=str(host), on_this_machine=host == this_machine(),
                                       fetch_only=artifact.location_kind == FETCHED_COPY,
                                       checkpoint=original["checkpoint"])
    return LaunchUpload(name=artifact.source, source=artifact.details["local"],
                        destination=shown_location(artifact.location), bytes=artifact.details.get("size"),
                        copied_from=copied_from)


def _uploads_named(items: list[LaunchUpload]) -> str:
    """The uploads a question names: "2 data source(s)", "1 checkpoint copy",
    or both."""
    copies = sum(item.copied_from is not None for item in items)
    data = len(items) - copies
    return " and ".join([*([f"{data} data source(s)"] if data else []),
                         *([f"{copies} checkpoint {'copy' if copies == 1 else 'copies'}"] if copies else [])])


#: `confirm_uploads`' answers.
UPLOAD_AND_LAUNCH, DO_NOT_UPLOAD = "upload_and_launch", "do_not_upload"


def _uploads_review(report):
    """The launch's review in the bridge: once the launch knows the pending
    uploads, it asks the client (`confirm_uploads`) when they are over the
    host's threshold or a size is unknown; otherwise it goes on."""
    from naavik.launcher.actions.reporting import Question, QuestionKind

    def review(_plan, summary) -> bool:
        if not summary.pending_uploads:
            return True
        uploads = LaunchUploads.of(list(summary.pending_uploads), summary.upload_limit)
        if not (uploads.over_limit or uploads.unknown_size):
            return True
        why = "over the host's confirm_uploads_over" if uploads.over_limit else "of a size not known"
        answer = report.ask(Question(
            QuestionKind.CONFIRM_UPLOADS, f"Upload {_uploads_named(uploads.items)} to the host ({why})?",
            (UPLOAD_AND_LAUNCH, DO_NOT_UPLOAD), DO_NOT_UPLOAD, uploads.model_dump(mode="json")))
        return answer == UPLOAD_AND_LAUNCH

    return review


class LaunchSummary(ApiModel):
    """What a launch would do (`actions.missions.LaunchPlan`): what is
    launched (an edit's `session_file`, or a `mission_file`), the host, its
    experiments, the copies from this machine, and every check's notes."""

    kind: Literal["launch"] = "launch"
    #: None until it is launched: a launch's ID is made when it is.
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
    #: What it copies from this machine unless the host has it already. Their
    #: sizes, and which the host has, are checked when the launch runs; it
    #: asks then (`confirm_uploads`) when they are over the host's threshold.
    copies: list[LaunchUpload] = []

    @classmethod
    def of(cls, plan: LaunchPlan) -> "LaunchSummary":
        compiled = plan.mission.plan
        names = [task.name for task in compiled.tasks]
        from_session = plan.mission_file is None
        return cls(session_file=plan.mission.label if from_session else None,
                   mission_file=plan.mission_file,
                   host=compiled.profile, experiment=names[0] if from_session else None,
                   experiments=names, would_do=plan.would_do, notes=list(compiled.notes),
                   copies=[_upload_view(artifact) for artifact in compiled.artifacts if artifact.kind == "upload"])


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


class OperationQuestionView(ApiModel):
    """A question a running operation waits on (`operation.question_asked`)."""

    question_id: str
    #: What it asks (`QuestionKind`): `confirm_uploads`.
    question: str
    text: str
    #: The answers it takes.
    choices: list[str]
    #: Taken at `answer_by` when nobody answers.
    default: str
    timeout_seconds: float
    answer_by: datetime
    #: What it is about (`confirm_uploads`: `LaunchUploads`).
    details: dict[str, Any]


class Answer(ApiModel):
    """The answer to a question an operation waits on: one of its `choices`."""

    question_id: str
    answer: str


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
    #: The question it waits on before it goes on; None: none.
    question: OperationQuestionView | None = None


def _launch(plan: LaunchPlan, report, cancellation):
    from naavik.launcher.__main__ import check_upload_source
    from naavik.launcher.actions.missions import launch_prepared

    return launch_prepared(plan, review=_uploads_review(report), report=report,
                           content_of=check_upload_source, cancellation=cancellation)


@domain_operation(router, "launch", summary=LaunchSummary, run=_launch, result=LaunchDone,
                  started=OperationView)
def prepare_launch(request: LaunchRequest, http: Request, reading: Reading = Depends()):
    """What launching an edit as a launch of one experiment (`naavik launch
    --session`), or a committed mission file (`naavik launch MISSION_FILE`),
    would do, compiled with every check."""
    return configs.prepare_launch(request, Path(http.app.state.settings.repository).resolve(),
                                  reading.arguments["report"], fetch_here=True)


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
    """What resuming experiments of a launch would do (`naavik resume`)."""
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
    """What extending finished experiments of a launch would do (`naavik extend`)."""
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
    """Which jobs of a launch cancelling would stop (`naavik cancel`)."""
    return experiments.prepare_cancel(request.mission, **reading.arguments,
                                      experiments=request.experiments)


def _fetch(plan, report, cancellation):
    return experiments.fetch_sessions(plan, report=report, cancellation=cancellation)


@domain_operation(router, "fetch", summary=FetchSummary, run=_fetch, result=FetchDone,
                  started=OperationView)
def prepare_fetch(request: FetchRequest, http: Request, reading: Reading = Depends()):
    """What fetching a launch's results would copy, into where `naavik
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
    """The operations kept, newest first (of the launch `mission`, when given)."""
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
    `.warning`, `.amount_done`), the questions it asks and their answers
    (`operation.question_asked`, `.question_answered`),
    `operation.cancel_requested`, ended by `operation.finished`."""
    return kept.events(operation)


@router.post("/operations/{operation}/cancel", response_model=OperationView, status_code=202)
def cancel_operation(operation: str, kept=Depends(bridge_operations)) -> Any:
    """Ask a running operation to stop at its next step."""
    return OperationView.model_validate(kept.cancel(operation).as_json())


@router.post("/operations/{operation}/answer", response_model=OperationView)
def answer_operation(operation: str, body: Answer, kept=Depends(bridge_operations)) -> Any:
    """Answer the question a running operation waits on (its record's
    `question`); it goes on with that answer."""
    return OperationView.model_validate(kept.answer(operation, body.question_id, body.answer).as_json())
