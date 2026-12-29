"""A scheduler's names and settings in a hosts file come from its bundle:
its kind there, the earlier names of its settings and their values, and
which of them may be changed for you. Nothing else names a scheduler."""

from __future__ import annotations

import pytest

from naavik.launcher.actions.settings import HOST_BY_HAND, HOST_SAFE, host_by_hand, host_safe
from naavik.launcher.config.editable import ByHand, Safe
from naavik.launcher.config.names import hosts_file_from_earlier, kind_of, scheduler_id, scheduler_kinds
from naavik.launcher.scheduler import SCHEDULERS, SchedulerBundle, get_scheduler


@pytest.fixture
def queue(monkeypatch):
    """A scheduler `fake` that hosts files call `queue`."""
    bundle = SchedulerBundle(
        name="fake", parse_settings=lambda *args, **kwargs: {}, dialect=lambda settings: None,
        submitter=lambda executor: None, owner_probe=lambda executor: None,
        kind="queue",
        earlier_setting_names={"": {"slots": "max_slots"}, "pools": {"big": "large"}},
        earlier_setting_values={"mode": {"eager": "as_soon_as_free"}},
        safe_settings=(Safe(("max_slots",), default=4),),
        by_hand_settings=(ByHand(("pools",), "Pools are the site's.", "pools: {large: a}"),),
    )
    monkeypatch.setitem(SCHEDULERS, "fake", bundle)
    return bundle


def test_its_kind_in_a_hosts_file_is_its_bundles(queue):
    assert scheduler_kinds()["queue"] == "fake"
    assert (scheduler_id("queue"), kind_of("fake")) == ("fake", "queue")
    # The schedulers of naavik say theirs the same way.
    assert (scheduler_id("builtin"), scheduler_id("slurm")) == ("host", "slurm")
    assert get_scheduler("host").hosts_file_kind == "builtin"


def test_a_bundle_without_a_kind_is_named_by_its_name():
    bundle = SchedulerBundle("x", lambda *a: {}, lambda s: None, lambda e: None, lambda e: None)
    assert bundle.hosts_file_kind == "x"
    assert (bundle.earlier_setting_names, bundle.safe_settings, bundle.by_hand_settings) == ({}, (), ())


def test_an_earlier_hosts_file_gets_its_settings_current_names_from_the_bundle(queue):
    raw = {"hosts": {"box": {"ssh_host": "box", "scheduler": "fake",
                             "fake": {"slots": 2, "pools": {"big": "a"}, "mode": "eager"}}}}
    current, renamed, problems = hosts_file_from_earlier(raw, "hosts.yaml", tuple(SCHEDULERS))
    assert problems == []
    assert current["hosts"]["box"]["scheduler"] == {
        "queue": {"max_slots": 2, "pools": {"large": "a"}, "mode": "as_soon_as_free"}}
    assert any("scheduler.slots -> scheduler.max_slots" in note for note in renamed)
    assert any("scheduler.mode: eager -> scheduler.mode: as_soon_as_free" in note for note in renamed)


def test_an_earlier_slurm_host_is_renamed_as_before():
    raw = {"hosts": {"c": {"ssh_host": "c", "scheduler": "slurm",
                           "slurm": {"defaults": {"account": "r1"}, "max_array_size": 1001,
                                     "partitions": {"gpu": "g", "cpu": "c"}}}}}
    current, _, problems = hosts_file_from_earlier(raw, "hosts.yaml", tuple(SCHEDULERS))
    assert problems == []
    assert current["hosts"]["c"]["scheduler"] == {"slurm": {
        "sbatch_options": {"account": "r1"}, "max_array_size": 1001,
        "partitions": {"gpu_jobs": "g", "cpu_jobs": "c"}}}


def test_an_earlier_builtin_host_is_renamed_as_before():
    raw = {"hosts": {"box": {"local": True, "scheduler": "host", "host": {"busy_gpus": "use"}}}}
    current, _, problems = hosts_file_from_earlier(raw, "hosts.yaml", tuple(SCHEDULERS))
    assert problems == []
    assert current["hosts"]["box"]["scheduler"] == {"builtin": {"when_gpus_busy": "use_anyway"}}


def test_what_of_its_settings_may_be_changed_is_its_bundles(queue):
    safe = {entry.path: entry for entry in host_safe()}
    entry = safe[("scheduler", "queue", "max_slots")]
    assert (entry.within, entry.default) == (("scheduler", "queue"), 4)
    by_hand = {entry.path: entry for entry in host_by_hand()}
    assert by_hand[("scheduler", "queue", "pools")].within == ("scheduler", "queue")
    # The hosts file's own entries name no scheduler.
    assert not [entry for entry in (*HOST_SAFE, *HOST_BY_HAND) if entry.path[:1] == ("scheduler",)
                and len(entry.path) > 1]


def test_slurm_and_builtin_declare_the_settings_they_always_had():
    safe = {entry.path for entry in host_safe()}
    assert {("scheduler", "slurm", "sbatch_options", "account"), ("scheduler", "slurm", "max_array_size"),
            ("scheduler", "builtin", "gpus"), ("scheduler", "builtin", "when_gpus_busy")} <= safe
    assert ("scheduler", "slurm", "sbatch_options") in {entry.path for entry in host_by_hand()}
