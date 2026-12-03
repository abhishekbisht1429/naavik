"""Changing the safe entries of a host and of the project file
(`naavik.launcher.actions.settings`), which decides what is safe. A client
names a host and entries, never a file: the only files written are the
hosts file and the repository's project file."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request

from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.routing import FromDomain, Reading, Reported, domain_route

router = APIRouter(tags=["settings"])


class SettingEntryView(FromDomain):
    """An entry (`settings.Entry`); one that is not `editable` says why, and
    how it is changed by hand."""

    path: str
    editable: bool
    is_set: bool
    value: Any
    reason: str | None
    example: str | None
    command: str | None
    #: What holds where the file does not set it: the value, or (None) what
    #: leaving it out means.
    default: Any
    unset_means: str | None


class SettingsView(Reported):
    """The entries of a host or of the project file (`settings.Settings`)."""

    file: str
    sha256: str
    entries: list[SettingEntryView]
    is_default: bool
    problem: str | None


class SettingChange(ApiModel):
    """Set the entry at `path` to `value`, or take it out (`remove`)."""

    path: str
    value: Any = None
    remove: bool = False


class SettingChanges(ApiModel):
    """Changes of the file with content `expected_sha256`."""

    expected_sha256: str
    changes: list[SettingChange]


class HostChanges(SettingChanges):
    #: Make it the hosts file's `default_host`.
    make_default: bool = False


class HostDirectories(ApiModel):
    missions: str
    python_environments: str
    datasets: str


class NewHostRequest(ApiModel):
    """A host to add (`settings.NewHost`)."""

    name: str
    ssh: str | None
    scheduler: str
    directories: HostDirectories
    python_environment: str
    max_array_size: int | None = None


class AddHost(ApiModel):
    host: NewHostRequest
    #: The hosts file the addition was planned in (None: there was none).
    expected_sha256: str | None


class SettingsPlanView(FromDomain):
    """A change before it is made (`settings.SettingsPlan`)."""

    file: str
    sha256: str | None
    diff: str


class SettingsSaved(ApiModel):
    file: str
    sha256: str


def _changes(body: SettingChanges):
    from naavik.launcher.actions.settings import Change

    return [Change(change.path, change.value, change.remove) for change in body.changes]


def _host_plan(host: str, body: HostChanges, reading: Reading):
    from naavik.launcher.actions.settings import plan_host_change

    return plan_host_change(host, _changes(body), reading.arguments["selection"], reading.arguments["report"],
                            expected_sha256=body.expected_sha256, make_default=body.make_default)


def _new_host(new: NewHostRequest):
    from naavik.launcher.actions.settings import NewHost

    return NewHost(new.name, new.ssh, new.scheduler, new.directories.model_dump(), new.python_environment,
                   new.max_array_size)


def _project_plan(body: SettingChanges, request: Request):
    from naavik.launcher.actions.settings import plan_project_change

    return plan_project_change(request.app.state.settings.repository, _changes(body),
                               expected_sha256=body.expected_sha256)


def _saved(plan) -> SettingsSaved:
    return SettingsSaved(file=plan.file, sha256=plan.save())


@domain_route(router, "/hosts/{host}/settings", SettingsView)
def host_settings(host: str, reading: Reading = Depends()):
    """Host `host`'s entries of the hosts file."""
    from naavik.launcher.actions.settings import host_settings as settings

    return settings(host, reading.arguments["selection"], reading.arguments["report"])


@router.post("/hosts/{host}/settings/plan", response_model=SettingsPlanView)
def plan_host_settings(host: str, body: HostChanges, reading: Reading = Depends()) -> Any:
    """What changing host `host` would write; nothing is written."""
    return _host_plan(host, body, reading)


@router.post("/hosts/{host}/settings", response_model=SettingsSaved, status_code=201)
def save_host_settings(host: str, body: HostChanges, reading: Reading = Depends()) -> Any:
    """Change host `host`."""
    return _saved(_host_plan(host, body, reading))


@router.post("/new-host/plan", response_model=SettingsPlanView)
def plan_host(body: NewHostRequest, reading: Reading = Depends()) -> Any:
    """What adding a host would write; nothing is written."""
    from naavik.launcher.actions.settings import plan_new_host

    return plan_new_host(_new_host(body), reading.arguments["selection"], reading.arguments["report"])


@router.post("/new-host", response_model=SettingsSaved, status_code=201)
def add_host(body: AddHost, reading: Reading = Depends()) -> Any:
    """Add a host to the hosts file as it was when the addition was planned."""
    from naavik.launcher.actions.settings import add_host as add

    added = add(_new_host(body.host), reading.arguments["selection"], reading.arguments["report"],
                expected_sha256=body.expected_sha256)
    return SettingsSaved(file=added.file, sha256=added.new_sha256)


@domain_route(router, "/project-settings", SettingsView)
def project_settings(request: Request, reading: Reading = Depends()):
    """The project file's entries."""
    from naavik.launcher.actions.settings import project_settings as settings

    return settings(request.app.state.settings.repository, reading.arguments["selection"], reading.arguments["report"])


@router.post("/project-settings/plan", response_model=SettingsPlanView)
def plan_project_settings(body: SettingChanges, request: Request) -> Any:
    """What changing the project file would write; nothing is written."""
    return _project_plan(body, request)


@router.post("/project-settings", response_model=SettingsSaved, status_code=201)
def save_project_settings(body: SettingChanges, request: Request) -> Any:
    """Change the project file."""
    return _saved(_project_plan(body, request))
