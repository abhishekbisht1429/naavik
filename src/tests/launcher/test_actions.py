"""The launcher's actions, as the bridge calls them: nothing is printed or
asked, what they do is reported as events, decisions come through a callback
or a prepared plan, and preparing changes nothing."""

from __future__ import annotations

import copy
import sys
from pathlib import Path

import pytest
import yaml

from tests.hpc.batch_repo import MANIFEST, make_repo
from tests.hpc.fake_cluster import fake_cluster, submitted_jobs  # noqa: F401 (fixture)
from tests.hpc.stub_framework import FILES, build_wheel, pinned_line
from tests.launcher.test_local_target import _local_profile
from naavik.cli import main as naavik_cli
from naavik.launcher.actions.experiments import fetch_sessions, prepare_cancel, prepare_fetch
from naavik.launcher.actions.hosts import HostSelection, load_host
from naavik.launcher.actions.listing import list_missions, mission_status
from naavik.launcher.actions.missions import compile_mission, launch_mission
from naavik.launcher.__main__ import check_upload_source
from naavik.launcher.actions.reporting import ConsoleReporter, RecordingReporter
from naavik.launcher.compile.content import HashCache, content_summary
from naavik.launcher.errors import HpcError


class _Facts:
    """The compiler's facts about this machine, without a progress line."""

    def __init__(self, root):
        import os

        self.repository_root = str(root)
        self.home = os.path.expanduser("~")
        self._cache = None

    def exists(self, path):
        import os

        return os.path.exists(path)

    def content(self, path):
        if self._cache is None:
            self._cache = HashCache(Path(self.repository_root) / ".hash-cache")
        summary = content_summary(path, self._cache, lambda *args: None)
        return summary.key, summary.files, summary.size


@pytest.fixture
def host(fake_cluster, tmp_path, monkeypatch, capsys):
    """A local host (SSH made to fail and logged, so any use of it shows) and
    a committed mission to launch on it."""
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    monkeypatch.setenv("FAKE_SSH_DOWN", "1")
    monkeypatch.setenv("FAKE_SSH_LOG", str(tmp_path / "ssh.log"))
    wheels = tmp_path / "wheels"
    wheels.mkdir()
    requirements = pinned_line("training-framework",
                               build_wheel(wheels, "training-framework", "0.5.0", FILES))
    root = make_repo(tmp_path, manifest=copy.deepcopy(MANIFEST), requirements=requirements,
                     extra_files={"my_project/components.py": "COMPONENTS = True\n"})
    data = _local_profile(
        roots={key: str(tmp_path / "here" / key) for key in ("batches", "envs", "data")},
        hooks={}, setup_location="login", env={"bootstrap_python": sys.executable},
    )
    hosts_file = tmp_path / "targets.yaml"
    hosts_file.write_text(yaml.safe_dump(data))
    assert naavik_cli(["probe-python", "--targets", str(hosts_file)]) == 0
    identity = yaml.safe_load(capsys.readouterr().out)["base_python"]["on_host"]["identity"]
    data["profiles"]["cluster"]["env"]["site_python_identity"] = identity
    hosts_file.write_text(yaml.safe_dump(data))
    return root / "batch.yaml", HostSelection(hosts_file), fake_cluster, tmp_path


def _launch(host, review=lambda plan, summary: True):
    mission_file, selection, _, _ = host
    report = RecordingReporter()
    profile = load_host(selection, report)
    mission = compile_mission(mission_file, profile, facts_for=_Facts, report=report)
    return launch_mission(profile, mission, review=review, report=report, content_of=check_upload_source), report


def test_a_launch_prints_nothing_and_reports_what_it_does(host, capsys):
    reviewed = []

    def review(plan, summary):
        reviewed.append((plan.batch_id, summary.tasks))
        return True

    result, report = _launch(host, review)

    assert capsys.readouterr() == ("", "")
    assert result.submitted
    assert reviewed == [(result.receipt.data["batch_id"], 4)]
    assert report.texts("progress")                      # staging, checking, ...
    assert any("sessions are in" in note for note in result.notes)
    assert len(submitted_jobs(host[2])) == 1


def test_a_launch_the_review_declines_submits_no_job(host, capsys):
    result, _ = _launch(host, review=lambda plan, summary: False)
    assert not result.submitted
    assert submitted_jobs(host[2]) == []
    assert capsys.readouterr() == ("", "")


def test_status_and_the_listing_come_back_as_data(host, capsys):
    result, _ = _launch(host)
    mission_id = result.receipt.data["batch_id"]
    report = RecordingReporter()

    status = mission_status(mission_id, receipts_dir=None, selection=HostSelection(),
                            report=report)
    listed = list_missions(receipts_dir=None, selection=HostSelection(), report=report)

    assert status.problem is None
    # One row per experiment, besides the environment build's.
    assert sorted(row.name for row in status.rows if row.name != "setup") == [
        f"probes/frozen/00{n}" for n in range(4)]
    assert [view.batch_id for view in listed.views] == [mission_id]
    assert capsys.readouterr() == ("", "")


def test_preparing_a_cancel_changes_nothing(host, tmp_path):
    result, _ = _launch(host)
    receipt_path = Path(result.receipt.path)
    before = receipt_path.read_bytes()
    on_host = Path(result.receipt.data["batch_dir"], "receipt.json")
    on_host_before = on_host.read_bytes() if on_host.exists() else None

    plan = prepare_cancel(result.receipt.data["batch_id"], receipts_dir=None,
                          selection=HostSelection(), report=RecordingReporter())

    assert plan.receipt["batch_id"] == result.receipt.data["batch_id"]
    assert receipt_path.read_bytes() == before
    assert (on_host.read_bytes() if on_host.exists() else None) == on_host_before


def test_fetching_from_this_machine_says_where_the_results_are_and_copies_nothing(host):
    result, _ = _launch(host)
    plan = prepare_fetch(result.receipt.data["batch_id"], receipts_dir=None,
                         selection=HostSelection(), report=RecordingReporter())
    assert plan.results_here == result.receipt.data["batch_dir"]
    with pytest.raises(HpcError, match="ran on this machine"):
        fetch_sessions(plan, report=RecordingReporter())


def test_the_console_reporter_keeps_diagnostic_notes_off_standard_output(capsys):
    report = ConsoleReporter()
    report.info("line")
    report.note("about the result")
    report.note("about the setup", diagnostic=True)
    report.warning("careful")
    out, err = capsys.readouterr()
    assert out == "line\nnote: about the result\n"
    assert err == "note: about the setup\nwarning: careful\n"


def test_the_recording_reporter_keeps_events_in_order():
    report = RecordingReporter()
    report.progress("a")
    report.warning("b")
    report.note("c", diagnostic=True)
    assert [(event.kind, event.text, event.diagnostic) for event in report.events] == [
        ("progress", "a", False), ("warning", "b", False), ("note", "c", True)]
    assert report.live_terminal is False


def test_a_launch_reports_its_summary_and_by_default_submits_within_the_upload_limit(host, capsys):
    mission_file, selection, fake_cluster, _ = host
    report = RecordingReporter()
    profile = load_host(selection, report)
    mission = compile_mission(mission_file, profile, facts_for=_Facts, report=report)
    result = launch_mission(profile, mission, report=report, content_of=check_upload_source)

    assert result.submitted and len(submitted_jobs(fake_cluster)) == 1
    batch_id = result.receipt.data["batch_id"]
    assert f"mission {batch_id}: 4 experiment(s) in 1 job(s)" in report.texts("info")
    assert any(text.startswith("environment: ") for text in report.texts("info"))
    assert capsys.readouterr() == ("", "")


def test_an_upload_over_the_limit_is_declined_by_the_default_review():
    from naavik.launcher.services.submit import Summary, within_upload_limit

    def summary(upload_bytes, limit):
        return Summary(tasks=1, groups=1, uploads=[("data", "/d", upload_bytes)],
                       upload_bytes=upload_bytes, upload_limit=limit, environment_ready=True)

    assert within_upload_limit(None, summary(10, None)) and within_upload_limit(None, summary(10, 10))
    assert not within_upload_limit(None, summary(11, 10))
    assert summary(2048, 1024).lines("m") == [
        "mission m: 1 experiment(s) in 1 job(s)", "environment: ready",
        "upload data: /d (2.0 KiB)", "total upload: 2.0 KiB (limit 1.0 KiB)"]
