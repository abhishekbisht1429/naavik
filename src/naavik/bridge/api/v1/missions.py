"""Launches and their experiments, read-only (`naavik launches`, `naavik
status`): `launcher.actions.listing` and `launcher.actions.experiments`."""

from __future__ import annotations

import threading
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import Field

from naavik.bridge.api.paging import page
from naavik.bridge.api.v1.configs import _root
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.routing import (
    FromDomain,
    Page,
    Reading,
    Reported,
    domain_file,
    domain_route,
    StreamFrom,
    domain_stream,
)
from naavik.launcher.services.step_progress import StepRelease, StepStageProgress

router = APIRouter(tags=["missions"])


class Host(FromDomain):
    """A machine launches run on (`launcher.ports.targets.Target`)."""

    #: "ssh" or "local".
    transport: str
    name: str = Field(validation_alias="host")


class AttemptExperiment(ApiModel):
    """An experiment a later attempt ran (the receipt's `attempts[].tasks`)."""

    #: Its group and its index in the group's job array.
    group: str | None = None
    index: int | None = None
    #: The checkpoint it resumed from (a path on the host); None: it started
    #: again from its config.
    checkpoint: str | None = None
    #: That checkpoint's iteration, when known.
    iteration: int | None = None


class AttemptResources(ApiModel):
    """What one group's job of a later attempt asked for (the receipt's
    `attempts[].resources`)."""

    walltime: str | None = None
    cpus: int | None = None
    memory: str | None = None
    max_parallel: int | None = None


class LaunchAttempt(ApiModel):
    """A later attempt of a launch: one `resume` (or extension) of some of its
    experiments, as its receipt records it (`attempts[]`). Attempt 1, the
    launch itself, is not one."""

    attempt: int
    #: `resume`, or `extend` (its experiments run on with `overrides`).
    kind: str = "resume"
    created: datetime | None = None
    #: Where it was submitted from.
    submitted_from: str | None = None
    #: `submitting`, `submitted`, `failed` or `needs reconciliation`.
    status: str
    #: Why it failed or needs reconciliation.
    error: str | None = None
    #: Experiment -> how it ran in this attempt.
    tasks: dict[str, AttemptExperiment] = {}
    #: Group -> what its job asked for.
    resources: dict[str, AttemptResources] = {}
    overrides: list[str] = []


class Mission(FromDomain):
    """A launch (`services.batches.BatchView`)."""

    mission: str = Field(validation_alias="batch_id")
    created: datetime | None
    #: Where it went; None for a receipt from before receipts recorded it.
    host: Host | None
    #: The hosts file's host it was launched with (as `--host` names it);
    #: None when its receipt does not say.
    launched_with_host: str | None
    batch_dir: str | None
    description: str | None
    experiment_count: int | None
    status: str
    error: str | None
    #: "local" (a receipt here) or "cluster" (found only on its host).
    origin: str
    submitted_from: str | None
    #: What it is doing: asked of its host now (`live`), else as last
    #: observed (`observed_at` says when); None when never observed.
    now: str | None
    #: Likewise (None: never observed, or not known): how it stands
    #: (`status.mission_state`; `launching` and the like without one too),
    #: whether it is launching or a job of it is queued or running, and how many experiments are in each state.
    state: str | None
    active: bool | None
    experiment_states: dict[str, int] | None
    #: Why its state is not known now; with a state, that state is as last
    #: observed (`observed_at`), and this is what the asking after found.
    problem: str | None
    #: When its state was observed (`services.launch_states`): just now for
    #: one asked of its host, else its last observation; None when never.
    observed_at: datetime | None = None
    #: Its state is final (every experiment ended, nothing queued, since its
    #: last resume): its host is not asked about it again.
    state_is_final: bool = False
    #: Where a launch that was (or may have been) interrupted was, and what
    #: to do (`status.launch_notice`).
    launch_notice: str | None
    #: Every later attempt of it (`resume`, or an extension), in order.
    attempts: list[LaunchAttempt]
    #: The file it was launched from, from the repository's root (a mission
    #: file, or a session file launched as one); None when its receipt does
    #: not record one.
    launched_file: str | None = None
    #: Where that file is now, followed through the renames and moves
    #: recorded since it was launched (`BatchView.file_now`); None when it
    #: is gone (or not recorded). Launches are listed and selected under it.
    file_now: str | None = None
    #: The version of that file it ran (the ID Git gives its content;
    #: `services.mission_file_versions`): launches with the same version ran
    #: the same file. None when it cannot be known.
    mission_file_version: str | None = None
    #: What it is called on its file's pages: its number among the launches of `file_now` (else `launched_file`), and
    #: its version's among those they ran, each 1 the first launched, whichever launches are listed. None: not known,
    #: a launch found only on its host, or one given by itself rather than in a listing.
    number: int | None = None
    version_number: int | None = None
    #: The session file every experiment of it ran (an experiment that
    #: records its own says it too); None when they ran several, or when
    #: that cannot be known.
    one_session_file: str | None = None
    #: What its experiments run: `analysis` when each runs an analysis
    #: session (its page then shows its results), `training` when none
    #: does, `mixed` otherwise; None when that is not known (launched
    #: before receipts recorded their sessions).
    kind: Literal["training", "analysis", "mixed"] | None = None
    #: The campaign of the file it is listed under (where it is now, or
    #: launched from when gone); None outside campaigns, or when that
    #: cannot be known.
    campaign: str | None
    #: The launches whose checkpoints its experiments analyse; none for a
    #: training launch (and for one launched before receipts recorded them).
    source_missions: list[str]
    #: The launches whose checkpoints its training sessions start from (a
    #: fine-tune's: `launch:` checkpoint references, or `from_mission` into
    #: an import's checkpoint); none for a launch trained from scratch.
    trained_from: list[str] = []
    #: Asked with `session_path`: the different values its experiments have
    #: there (none: no experiment has that place). None when no place was
    #: asked, or its receipt records no sessions (launched before receipts did).
    session_values: list[Any] | None = None


class UnreachableHost(FromDomain):
    name: str
    reason: str


class MissionList(Page[Mission], Reported):
    #: Hosts of the hosts file that could not be listed (`all_hosts`).
    unreachable_hosts: list[UnreachableHost]


class SessionPaths(Reported):
    #: The places of a session whose value differs between launches'
    #: experiments, as `session_path` takes them, sorted.
    paths: list[str]


class SettingView(ApiModel):
    """A setting's value, the setting as reports name it (`label`)."""

    label: str
    value: Any


class ExperimentState(FromDomain):
    """How one experiment, or setup step, stands (`services.status.Row`)."""

    name: str
    #: Its overrides as text, and as its table records them (`{address,
    #: value}` each; None for a step).
    values: str
    variant: list[dict[str, Any]] | None
    #: Its overrides as reports name them (none for a step).
    settings: list[SettingView]
    state: str
    detail: str
    #: The attempt the state is about (None for a step).
    attempt: int | None
    #: The state is the scheduler's (the job is in its queue).
    live: bool
    in_queue: bool
    waiting: str | None
    config_file: str | None
    #: The step that did not complete, so that it never started.
    blocked_by: str | None
    #: A step's log, relative to the launch's directory (read it as the
    #: step's output); None for an experiment, or when it has none.
    log: str | None
    #: What it waits for (`ports.WAITING_FOR`: priority, resources,
    #: dependency, held, gpus, limit, other), when that is known.
    waiting_for: str | None = None
    #: Where a step runs: `job` or `login`; None for an experiment.
    location: str | None = None


class AnalysedSource(ApiModel):
    """The checkpoint an analysis experiment analyses: the launch, its
    experiment, and the checkpoint's iteration (None: chosen when the
    analysis starts, or its folder is not named by its iteration)."""

    mission: str
    experiment: str
    iteration: int | None


class MissionStatus(Reported):
    mission: Mission
    host: Host
    #: Why its experiments could not be read (then both lists are empty).
    problem: str | None
    experiments: list[ExperimentState]
    #: What its experiments run: `analysis` when each runs an analysis
    #: session, `training` when none does, `mixed` otherwise; None when that
    #: is not known (launched before receipts recorded their sessions).
    kind: Literal["training", "analysis", "mixed"] | None = None
    #: What each of its analysis experiments analyses, by experiment name;
    #: one whose checkpoint is not known is left out (none: a training launch).
    analysed: dict[str, AnalysedSource] = Field(default_factory=dict)
    steps: list[ExperimentState]
    #: The requested stages, in core execution order, indexed by setup step name.
    setup_stages: dict[str, list[StepStageProgress]] = Field(default_factory=dict)
    #: What each step on the login node did with the jobs held for it (`step.released`), by step name.
    setup_releases: dict[str, StepRelease] = Field(default_factory=dict)


class Attempt(FromDomain):
    """One job that ran an experiment (`services.control.TaskJob`)."""

    attempt: int
    #: The scheduler's reference of the job.
    job_ref: str
    #: Its log, relative to the launch's directory.
    log: str


class ExperimentCheckpoint(FromDomain):
    """A complete checkpoint on the host (`services.checkpoints.FoundCheckpoint`)."""

    path: str
    iteration: int | None
    total_iterations: int | None


class ExperimentStep(FromDomain):
    """A step an experiment runs after (`actions.experiments.ExperimentStep`)."""

    step: ExperimentState = Field(validation_alias="row")
    #: The record it wrote, when there is one.
    record: dict[str, Any] | None
    #: Its log, relative to the launch's directory; None when it has
    #: none.
    log: str | None


class ExperimentDetail(Reported):
    host: Host
    experiment: ExperimentState = Field(validation_alias="row")
    #: The record its state was read from, when there is one.
    record: dict[str, Any] | None
    #: The session config it ran; None when its host does not have it.
    config: dict[str, Any] | None
    #: That config file's text, exactly as it is on its host (as the
    #: launcher compiled it for this experiment).
    config_text: str | None
    attempts: list[Attempt]
    checkpoints: list[ExperimentCheckpoint]
    #: The steps it runs after, the first to run first.
    steps: list[ExperimentStep]
    #: What it runs; None when that is not known.
    kind: Literal["training", "analysis"] | None = None
    #: What an analysis analyses; None for a training, or when not known.
    analysed: AnalysedSource | None = None


@domain_route(router, "/missions", MissionList)
def list_missions(request: Request, since: str | None = None, name: str | None = None, live: bool = False,
                  active: bool = False, all_hosts: bool = False, cursor: str | None = None,
                  limit: int = Query(50), campaign: str | None = None, analysing: str | None = None,
                  trained_from: str | None = None, session_path: str | None = None,
                  launched_file: str | None = None, reading: Reading = Depends()):
    """Every launch made from here, newest first (`all_hosts`: and those
    found on every host; `campaign`: only those launched from that
    campaign's files; `launched_file`: only those launched from that file,
    a path from this repository's root, i.e. one mission's launches;
    `analysing`: only those analysing that launch's checkpoints;
    `trained_from`: only those whose training starts from them); each as
    last observed (`observed_at`), or with `live` as its host says now (a
    final one's from its last observation, not asked again); `session_path`, each one's values at that
    place of its experiments' sessions."""
    from naavik.launcher.actions.listing import list_missions as listed

    # Without `live`, each launch as last observed: no host is asked.
    found = listed(**reading.arguments, since=since, name=name, live=live, observed=True, active=active,
                   all_hosts=all_hosts, campaign=campaign, analysing=analysing, trained_from=trained_from,
                   session_path=session_path,
                   launched_file=launched_file,
                   # The same path names another file in another repository.
                   repository=_root(request) if launched_file is not None else None)
    items, next_cursor = page(found.views, lambda view: view.batch_id, cursor=cursor, limit=limit)
    return {"items": items, "next_cursor": next_cursor,
            "unreachable_hosts": found.unreachable_hosts}


class LaunchedFileSummary(FromDomain):
    """A file launches were made from (a mission file, or a session file
    launched by itself) and its launches in short
    (`services.batches.LaunchedFileSummary`)."""

    #: From the repository's root.
    path: str
    launch_count: int
    #: The newest launch made from it.
    newest: Mission


class LaunchedFileList(FromDomain):
    items: list[LaunchedFileSummary]


@domain_route(router, "/launched-files", LaunchedFileList)
def launched_files(request: Request):
    """Every file of this repository the launches made from here were
    launched from, the one launched from last first; from the receipts here
    (nothing live)."""
    from naavik.launcher.actions.listing import launched_files as summarised

    return {"items": summarised(receipts_dir=None, repository=_root(request))}


@domain_route(router, "/missions/session-paths", SessionPaths)
def session_paths(campaign: str | None = None):
    """The places of a session whose value differs between the experiments
    launched from here (`campaign`: from that campaign's files): those a
    listing can group by (`session_path`)."""
    from naavik.launcher.actions.listing import differing_session_paths

    return {"paths": differing_session_paths(receipts_dir=None, campaign=campaign)}


class MissionFileContent(FromDomain):
    """A mission file as a launch ran it, or (`launch` None) as it is now
    (`services.mission_file_versions.MissionFileContent`)."""

    #: The launch that ran it; None: the file as it is now.
    launch: str | None
    #: From the repository's root; None: the launch's receipt records none.
    path: str | None
    #: The commit the launch ran; None for the file as it is now.
    commit: str | None
    #: The ID Git gives its content; None: not known (`problem` says why).
    version: str | None
    #: None: it cannot be read (`problem` says why).
    text: str | None
    problem: str | None
    #: The session file its mission file was generated from (`path` names
    #: it; `text` and `version` are its); None: a regular mission file.
    generated_from: str | None = None
    #: The text of the mission file the launch generated, its own choices
    #: included; None for a regular mission file, the file as it is now, or
    #: a launch made before receipts kept it.
    generated_mission_file: str | None = None


class MissionFileDifference(FromDomain):
    """How a launch's mission file differs from another launch's, or from
    the file as it is now (`services.mission_file_versions.FileDifference`)."""

    left: MissionFileContent
    right: MissionFileContent
    #: Both versions are known and the same.
    same: bool
    #: Their unified difference, left to right; empty when they are the same
    #: or either text is not known.
    difference: str


@domain_route(router, "/missions/{mission}/mission-file", MissionFileContent)
def launched_mission_file(mission: str):
    """The file the launch was made from, as it ran it: its path, commit,
    version and text."""
    from naavik.launcher.actions.listing import launched_mission_file as launched

    return launched(mission, receipts_dir=None)


@domain_route(router, "/missions/{mission}/mission-file/difference", MissionFileDifference)
def mission_file_difference(mission: str, compared_with: str | None = None):
    """How the file another launch (`compared_with`, its ID) ran, or (no
    `compared_with`) the file as it is now, differs from the file this
    launch ran."""
    from naavik.launcher.actions.listing import mission_file_difference as compared

    return compared(mission, compared_with=compared_with, receipts_dir=None)


@domain_route(router, "/missions/{mission}", MissionStatus)
def mission_status(mission: str, setup_stages: bool = False, reading: Reading = Depends()):
    """A launch's experiments and setup steps; with `setup_stages`, also their stage progress and
    what each login-node step did with the jobs held for it."""
    from naavik.launcher.actions.listing import mission_status as status

    return status(mission, setup_stages=setup_stages, **reading.arguments)


#: An experiment's routes: `/missions/MISSION/experiments/JOB/RECIPE/NNN`.
#: Its streams are registered before the experiment itself, so that
#: `.../events` and `.../output` are never read as part of its name (an
#: experiment's name ends with its number).
EXPERIMENT = "/missions/{mission}/experiments/{experiment:path}"


def bridge_launch_state_observer(request: Request):
    """The bridge's observer of its launches' states (`actions.listing.launch_state_observer`;
    a route's dependency): made when first asked for, and kept while the bridge runs."""
    from naavik.launcher.actions.hosts import HostSelection
    from naavik.launcher.actions.listing import launch_state_observer
    from naavik.launcher.actions.reporting import OperationReporter

    state = request.app.state
    with _observer_made:
        if getattr(state, "launch_state_observer", None) is None:
            # Its own reporter: it outlives the request that made it.
            state.launch_state_observer = launch_state_observer(
                receipts_dir=None, selection=HostSelection(), report=OperationReporter())
    return state.launch_state_observer


_observer_made = threading.Lock()


@domain_stream(router, "/launch-states/events", snapshot=False)
def launch_state_events(observer=Depends(bridge_launch_state_observer)):
    """Which host was just asked about which of its launches
    (`launch.states_observed`; `launch.observing_failed` for a round that
    failed), as the bridge asks every host about its launches whose state is
    not final, while this stream is read: `GET /missions` then says what
    they said, each launch as last observed."""
    return StreamFrom(observer.store, observer.stream_start())


@domain_stream(router, "/missions/{mission}/events")
def mission_events(mission: str):
    """The launch's own events, as launch, resume and cancel write them."""
    from naavik.launcher.actions.listing import mission_events as events

    return events(mission, receipts_dir=None)


@domain_stream(router, "/missions/{mission}/progress/events", snapshot=False)
def launch_progress_events(mission: str, reading: Reading = Depends()):
    """How far each run of the launch is (`launch.run_progress`: its whole
    state, each time it changes), read from the runs' own session events on
    their host -- every run in one read, every two seconds, while this
    stream is read. It starts with every started run's state."""
    from naavik.launcher.actions.experiments import launch_progress

    return StreamFrom(launch_progress(mission, **reading.arguments).store)


@domain_stream(router, "/missions/{mission}/steps/{step}/events")
def setup_step_events(mission: str, step: str, reading: Reading = Depends()):
    """A setup or data preparation step's structured events, read on its host."""
    from naavik.launcher.actions.listing import setup_step_events as events

    return events(mission, step, **reading.arguments)


@domain_stream(router, f"{EXPERIMENT}/events")
def experiment_events(mission: str, experiment: str, reading: Reading = Depends()):
    """The events of an experiment's session, read on its host; 404 until
    its session has started."""
    from naavik.launcher.actions.experiments import experiment_events as events

    return events(mission, experiment, **reading.arguments).store


@domain_stream(router, f"{EXPERIMENT}/output", snapshot=False)
def experiment_output(mission: str, experiment: str, attempt: int | None = None,
                      tail: Annotated[int | None, Query(ge=0)] = None,
                      reading: Reading = Depends()):
    """An experiment's raw output (its latest attempt's, or `attempt`'s) as
    `output.text` events, its terminal codes and carriage returns kept;
    with `tail`, from a line's start in about its last `tail` bytes."""
    from naavik.launcher.actions.experiments import experiment_log

    output = experiment_log(mission, experiment, attempt=attempt, **reading.arguments).output
    return StreamFrom(output, output.tail_cursor(tail) if tail is not None else None)


class SessionDirectoryFileView(FromDomain):
    """A file of a session directory (`actions.experiments.SessionFile`)."""

    #: Relative to the session directory, `/`-separated.
    path: str
    size: int
    #: When it last changed (seconds since the epoch, on its host's clock).
    modified: float


class ExperimentFilesView(FromDomain):
    """An experiment's session files (`actions.experiments.ExperimentFiles`)."""

    session_dir: str
    files: list[SessionDirectoryFileView]


@domain_route(router, f"{EXPERIMENT}/files", ExperimentFilesView)
def experiment_files(mission: str, experiment: str, reading: Reading = Depends()):
    """The files of an experiment's latest session, listed on its host
    (checkpoints and unfinished data files left out)."""
    from naavik.launcher.actions.experiments import experiment_files as files

    return files(mission, experiment, **reading.arguments)


@domain_file(router, f"{EXPERIMENT}/file")
def experiment_file(mission: str, experiment: str, path: str, reading: Reading = Depends()):
    """One file of an experiment's latest session (`path`, as `.../files`
    lists it), read on its host; 413 `too_large` beyond what is read at once."""
    from naavik.launcher.actions.experiments import experiment_file as file

    return file(mission, experiment, path, **reading.arguments)


@domain_route(router, EXPERIMENT, ExperimentDetail)
def experiment_detail(mission: str, experiment: str, reading: Reading = Depends()):
    """One experiment: its state, record, config, attempts and checkpoints."""
    from naavik.launcher.actions.experiments import experiment_detail as detail

    return detail(mission, experiment, **reading.arguments)


class CheckpointView(FromDomain):
    """A complete checkpoint (`services.checkpoints.FoundCheckpoint`), from
    its manifest."""

    path: str
    iteration: int | None
    total_iterations: int | None
    #: When it was written (ISO 8601); None when its manifest does not say.
    created_at: str | None


class ExperimentCheckpointsView(FromDomain):
    """An experiment, what it varied, and its complete checkpoints by iteration."""

    experiment: str
    #: [{address, value}], as its plan has them.
    variant: list[dict[str, Any]]
    checkpoints: list[CheckpointView]
    #: Its value of every setting the mission's experiments vary (what it varied, then what it fixed, as its
    #: plan says: an earlier plan, what it varied), as reports name them.
    settings: list[SettingView]


class MissionCheckpointsView(Reported):
    """A mission's checkpoints (`actions.experiments.MissionCheckpoints`)."""

    mission: str
    where: str
    experiments: list[ExperimentCheckpointsView]


@domain_route(router, "/missions/{mission}/checkpoints", MissionCheckpointsView)
def mission_checkpoints(mission: str, request: Request, reading: Reading = Depends(),
                        fetched_copy: bool = False):
    """Every complete checkpoint of the launch's experiments, read where it
    ran (read-only), or (`fetched_copy`) from its copy in the project's
    fetched directory, as `naavik checkpoints` does."""
    from naavik.launcher.actions.experiments import fetch_destination, mission_checkpoints as listed

    repository = Path(request.app.state.settings.repository).resolve()
    found = listed(mission, **reading.arguments,
                   fetched=fetch_destination(repository) if fetched_copy else None)
    return MissionCheckpointsView(mission=found.mission, where=found.where, experiments=[
        ExperimentCheckpointsView(experiment=item.experiment, variant=[dict(entry) for entry in item.variant],
                                  checkpoints=[CheckpointView.model_validate(checkpoint._asdict())
                                               for checkpoint in item.checkpoints],
                                  settings=[SettingView(**entry) for entry in item.settings])
        for item in found.experiments])


class FailedExperimentView(FromDomain):
    """A failed experiment (`actions.experiments.FailedExperiment`)."""

    experiment: str
    attempt: int | None
    state: str
    detail: str
    #: Its recorded error, whole; None when it has none.
    error: str | None


class FailureGroupView(FromDomain):
    """Experiments that failed the same way (`FailureGroup`)."""

    signature: str
    experiments: list[FailedExperimentView]


class MissionFailuresView(Reported):
    """A launch's failed experiments grouped, the largest group first
    (`actions.experiments.MissionFailures`)."""

    mission: str
    groups: list[FailureGroupView]
    #: Why its experiments could not be read; then no group.
    problem: str | None


@domain_route(router, "/missions/{mission}/failures", MissionFailuresView)
def mission_failures(mission: str, reading: Reading = Depends()):
    """The launch's failed experiments grouped by how they failed, as
    `naavik failures` prints them (read with its status; no log read)."""
    from naavik.launcher.actions.experiments import mission_failures as grouped

    return grouped(mission, **reading.arguments)


class RunGpuHoursView(FromDomain):
    """One run (an attempt) of a launch and its GPU time (`RunGpuHours`)."""

    run_id: str
    experiment: str | None
    attempt: int
    #: The distinct GPUs its workers used (0: on CPUs).
    gpus: int
    state: str
    #: None when its record has no time to end it at.
    gpu_hours: float | None
    #: Counted to now (running) or to its last event (ended without its end).
    open_ended: bool


class MissionGpuHoursView(Reported):
    """A launch's GPU time from the runs recorded with it
    (`actions.experiments.MissionGpuHours`)."""

    mission: str
    gpu_hours: float
    runs: list[RunGpuHoursView]
    #: Its experiments with a recorded run.
    experiments_with_runs: int
    #: How many experiments it has; None without its receipt here.
    experiment_count: int | None
    registry: str


@domain_route(router, "/missions/{mission}/gpu-hours", MissionGpuHoursView)
def mission_gpu_hours(mission: str, reading: Reading = Depends()):
    """The GPU time of every run of the mission, as `naavik gpu-hours`
    prints it."""
    from naavik.launcher.actions.experiments import mission_gpu_hours as counted

    return counted(mission, **reading.arguments)


class ExperimentDiskUseView(FromDomain):
    experiment: str
    kib: int


class MissionDiskUseView(Reported):
    """How much disk a launch takes on its host
    (`actions.experiments.MissionDiskUse`), the largest experiment first."""

    mission: str
    host: str
    batch_dir: str
    #: The whole launch directory, in KiB; None when it is not there.
    kib: int | None
    experiments: list[ExperimentDiskUseView]
    #: Why it could not be read (its directory gone).
    problem: str | None


@domain_route(router, "/missions/{mission}/disk-use", MissionDiskUseView)
def mission_disk_use(mission: str, reading: Reading = Depends()):
    """The launch's disk use, read on its host with one `du -sk`, as
    `naavik disk-use` prints it."""
    from naavik.launcher.actions.experiments import mission_disk_use as measured

    return measured(mission, **reading.arguments)


class AfterMissionView(FromDomain):
    """A launch another runs after, and the jobs of it that one waited for
    when it was launched (none: it had ended)."""

    mission: str
    jobs: list[str]


class MissionChainView(FromDomain):
    """What a launch runs after and what runs after it
    (`actions.missions.MissionChain`), from the receipts here."""

    mission: str
    after: list[AfterMissionView]
    #: Missions launched from here that run after it, newest first.
    runs_after_it: list[str]


@domain_route(router, "/missions/{mission}/chain", MissionChainView)
def mission_chain(mission: str):
    """The launches it runs after (`after`) and those that run after it."""
    from naavik.launcher.actions.missions import mission_chain as chained

    return chained(mission, receipts_dir=None)
