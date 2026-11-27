"""`sync_runs`: what syncing each host did, as data (`naavik runs sync` and
the control room show it)."""

from __future__ import annotations

import pytest

from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.runs.test_cli import _remote_run, two_machines  # noqa: F401 (fixture)
from naavik.launcher.actions.cancellation import Cancellation, OperationCancelled
from naavik.runs.registry import list_runs
from naavik.runs.sync import HostSynced, SyncOutcome, sync_runs


def test_each_host_says_what_its_sync_did(two_machines):
    remote, local, targets = two_machines
    _remote_run(remote, finished=True)
    synced = {host.host: host for host in sync_runs(local, hosts_file=targets, all_hosts=True)}

    assert synced["here"] == HostSynced("here", SyncOutcome.HERE)
    gpubox = synced["gpubox"]
    assert gpubox.outcome is SyncOutcome.COPIED and gpubox.copied > 0
    assert gpubox.target and gpubox.registry == str(remote) and gpubox.error is None
    assert len(list_runs(local)[0]) == 1


def test_a_host_without_runs_and_a_host_that_fails_do_not_stop_the_others(two_machines):
    _, local, targets = two_machines
    synced = sync_runs(local, hosts_file=targets, hosts=["nowhere", "gpubox"])
    assert [host.outcome for host in synced] == [SyncOutcome.FAILED, SyncOutcome.NONE_YET]
    assert synced[0].error and synced[1].registry


def test_without_hosts_named_the_default_host_is_synced(two_machines):
    _, local, targets = two_machines
    assert [host.host for host in sync_runs(local, hosts_file=targets)] == ["gpubox"]


def test_a_cancelled_sync_stops_before_its_next_host(two_machines):
    _, local, targets = two_machines
    cancellation = Cancellation()
    cancellation.cancel()
    with pytest.raises(OperationCancelled, match="syncing gpubox"):
        sync_runs(local, hosts_file=targets, cancellation=cancellation)
