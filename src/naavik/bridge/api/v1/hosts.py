"""The hosts of the hosts file, and what one is doing now for this user
(`naavik hosts`): read-only."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from naavik.bridge.api.v1.routing import FromDomain, Reading, Reported, domain_route

router = APIRouter(tags=["hosts"])


class HostEntryView(FromDomain):
    """A host of the hosts file (`actions.hosts.HostEntry`)."""

    name: str
    transport: str | None
    scheduler: str | None
    #: Why its entry cannot be read.
    problem: str | None


class HostList(Reported):
    items: list[HostEntryView]


@domain_route(router, "/hosts", HostList)
def hosts(reading: Reading = Depends()):
    """Every host of the hosts file, in its order."""
    from naavik.launcher.actions.hosts import list_hosts

    return HostList(items=[HostEntryView.model_validate(entry) for entry in
                           list_hosts(reading.arguments["selection"], reading.arguments["report"])])


class JobUsageView(FromDomain):
    """One of this user's jobs or job elements queued or running there
    (`actions.hosts.JobUsage`), with the mission, job node and experiment a
    receipt here records."""

    job: str
    name: str | None
    state: str
    waiting: str | None
    gpus: int | None
    mission: str | None
    node: str | None
    experiment: str | None


class GpuUsageView(FromDomain):
    """One GPU (`actions.hosts.GpuUsage`): `held_by` is a job of `jobs` (or
    its job alone when the lease does not say the element)."""

    index: int
    uuid: str
    memory_used_mib: int | None
    memory_total_mib: int | None
    in_pool: bool
    held_by: str | None
    mission: str | None
    experiment: str | None
    busy_outside: bool


class HostUsageView(Reported):
    """What a host is doing now for this user (`actions.hosts.HostUsage`)."""

    host: str
    scheduler: str
    #: None: its scheduler does not list them.
    gpus: list[GpuUsageView] | None
    gpu_problem: str | None
    #: None: any GPU of the machine.
    gpu_pool: list[int] | None
    gpu_limit: int | None
    jobs: list[JobUsageView]


@domain_route(router, "/hosts/{host}/usage", HostUsageView)
def host_usage(host: str, reading: Reading = Depends()):
    """`host`'s GPUs (memory, which experiment of this user holds each, or
    busy outside naavik) and this user's queued and running jobs, with why
    those waiting wait."""
    from dataclasses import replace

    from naavik.launcher.actions.hosts import host_usage as usage

    arguments = reading.arguments
    return usage(replace(arguments["selection"], host=host), arguments["report"],
                 receipts_dir=arguments["receipts_dir"])
