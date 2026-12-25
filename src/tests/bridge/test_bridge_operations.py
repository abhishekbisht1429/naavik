"""Operations through the API: prepared (what it would do), confirmed,
followed to their end, and refused when what was prepared is gone or the
mission changed meanwhile."""

import json
import os
import time

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_missions import EXPERIMENT, hosts  # noqa: F401,E402 (fixture)
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401,E402 (fixture)
from tests.launcher.test_local_target import launched  # noqa: F401,E402 (fixture)


@pytest.fixture
def api(api):
    """The bridge's client, its changes coming from the bridge's own page."""
    from tests.bridge.conftest import PORT

    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


@pytest.fixture
def nothing_queued(tmp_path, monkeypatch):
    """`fetch` asks for all the user's jobs (`squeue --user`), which the
    shared fake does not answer: here nothing is queued any more."""
    bin_dir = tmp_path / "quiet-bin"
    bin_dir.mkdir()
    (bin_dir / "squeue").write_text("#!/bin/sh\nexit 0\n")
    (bin_dir / "squeue").chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")


def ended(api, operation: str, timeout: float = 60.0) -> dict:
    """The operation once it is no longer running."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        body = api.get(f"/api/v1/operations/{operation}").json()
        if body["state"] != "running":
            return body
        time.sleep(0.05)
    raise AssertionError(f"operation {operation} still running after {timeout} s")


def run(api, kind: str, request: dict) -> tuple[dict, dict]:
    """(what was prepared, the operation once it ended)."""
    prepared = api.post(f"/api/v1/operations/{kind}/prepare", json=request)
    assert prepared.status_code == 200, prepared.text
    started = api.post(f"/api/v1/operations/{kind}", json={"prepared": prepared.json()["prepared"]})
    assert started.status_code == 202, started.text
    assert started.json()["state"] == "running" and started.json()["kind"] == kind
    return prepared.json(), ended(api, started.json()["operation"])


def fetched(repository):
    """Where the project in `repository` keeps the launches it fetches."""
    from naavik.launcher.actions.experiments import fetch_destination

    return fetch_destination(repository)


def test_a_fetch_is_shown_then_copies_into_the_projects_fetched_directory(hosts, api, nothing_queued,
                                                                         bridge_repository):
    batch_dir, *_ = hosts
    prepared, done = run(api, "fetch", {"mission": batch_dir.name, "state": "all"})
    summary = prepared["summary"]
    assert summary["kind"] == "fetch" and summary["mission"] == batch_dir.name
    assert summary["destination"] == str(fetched(bridge_repository) / batch_dir.name)
    assert bridge_repository not in fetched(bridge_repository).parents      # naavik's own, not the repository
    assert summary["files"] > 0 and summary["would_do"][0].startswith("into ")
    assert prepared["mission"] == batch_dir.name and prepared["expires"]

    assert done["state"] == "succeeded" and done["error"] is None and done["finished"]
    assert done["summary"] == summary
    assert done["result"]["kind"] == "fetch" and done["result"]["fetched"] == summary["files"]
    assert (fetched(bridge_repository) / batch_dir.name / "plan.json").exists()
    assert not (bridge_repository / "hpc-results").exists()


def test_a_fetch_copies_where_the_project_file_says_and_is_read_there(hosts, api, nothing_queued,
                                                                     bridge_repository):
    batch_dir, *_ = hosts
    (bridge_repository / "naavik-project.yaml").write_text(
        "code: {framework_from: installed, python_paths: ['.']}\nfetched_directory: results/fetched\n")
    prepared, done = run(api, "fetch", {"mission": batch_dir.name, "state": "all"})
    copy = bridge_repository / "results" / "fetched" / batch_dir.name
    assert prepared["summary"]["destination"] == str(copy) and done["state"] == "succeeded", done["error"]
    assert (copy / "plan.json").exists()
    listed = api.get(f"/api/v1/missions/{batch_dir.name}/checkpoints", params={"fetched_copy": True})
    assert listed.status_code == 200 and listed.json()["where"] == f"from its fetched copy {copy}", listed.text


def test_a_fetch_prepared_before_the_mission_changed_does_nothing_and_says_so(
        hosts, api, nothing_queued, bridge_repository):
    batch_dir, *_ = hosts
    prepared = api.post("/api/v1/operations/fetch/prepare",
                        json={"mission": batch_dir.name, "state": "all"}).json()
    checkpoint = batch_dir / "tasks" / EXPERIMENT / "sessions" / "session_1" / "checkpoints" / "iteration_5"
    checkpoint.mkdir(parents=True)
    (checkpoint / "manifest.json").write_text(json.dumps({"iteration": 5}))

    started = api.post("/api/v1/operations/fetch", json={"prepared": prepared["prepared"]}).json()
    done = ended(api, started["operation"])
    assert done["state"] == "failed" and done["result"] is None
    assert done["error"]["code"] == "plan_changed" and f"now also: {EXPERIMENT}" in done["error"]["message"]
    assert not fetched(bridge_repository).exists()


def test_an_operations_events_end_with_how_it_ended(hosts, api, nothing_queued):
    batch_dir, *_ = hosts
    _, done = run(api, "fetch", {"mission": batch_dir.name, "state": "all"})
    stream = api.get(f"/api/v1/operations/{done['operation']}/events", params={"follow": False})
    assert stream.status_code == 200
    types = [event["type"] for line in stream.text.splitlines() if line.startswith("data: ")
             for event in json.loads(line[6:]).get("events", [])]
    assert types[0] == "writer.opened" and types[-2:] == ["operation.finished", "writer.closed"]
    snapshot = api.get(f"/api/v1/operations/{done['operation']}/events/snapshot").json()
    assert snapshot["latest"]["operation.finished"]["data"]["state"] == "succeeded"


def test_a_cancel_runs_and_says_what_each_job_did(hosts, api):
    batch_dir, *_ = hosts
    prepared, done = run(api, "cancel", {"mission": batch_dir.name})
    assert prepared["summary"]["kind"] == "cancel"
    assert len(prepared["summary"]["chosen"]) == len(prepared["summary"]["would_do"])
    assert done["state"] == "succeeded"
    assert [job["job_ref"] for job in done["result"]["jobs"]] == \
        [job["job_ref"] for job in prepared["summary"]["chosen"]]


def test_a_resume_with_nothing_to_resume_is_refused_when_prepared(hosts, api, nothing_queued):
    batch_dir, *_ = hosts
    response = api.post("/api/v1/operations/resume/prepare", json={"mission": batch_dir.name})
    assert response.status_code == 400 and response.json()["code"] == "failed"
    assert api.get("/api/v1/operations").json()["items"] == []


def test_a_sync_from_this_machine_has_nothing_to_copy(hosts, api):
    prepared, done = run(api, "sync", {})
    assert prepared["summary"] == {"kind": "sync", "mission": None, "hosts": prepared["summary"]["hosts"]}
    assert prepared["mission"] is None and len(prepared["summary"]["hosts"]) == 1
    assert [host["outcome"] for host in done["result"]["hosts"]] == ["here"]


def test_a_sync_naming_no_host_of_the_hosts_file_fails_as_its_record_says(hosts, api):
    _, done = run(api, "sync", {"hosts": ["nowhere"]})
    assert done["state"] == "succeeded"
    (host,) = done["result"]["hosts"]
    assert host["outcome"] == "failed" and host["error"]


def test_what_was_prepared_is_run_once_and_only_as_its_kind(hosts, api):
    batch_dir, *_ = hosts
    prepared = api.post("/api/v1/operations/cancel/prepare", json={"mission": batch_dir.name}).json()
    wrong_kind = api.post("/api/v1/operations/fetch", json={"prepared": prepared["prepared"]})
    assert wrong_kind.status_code == 410 and wrong_kind.json()["code"] == "prepared_gone"
    first = api.post("/api/v1/operations/cancel", json={"prepared": prepared["prepared"]})
    assert first.status_code == 202
    again = api.post("/api/v1/operations/cancel", json={"prepared": prepared["prepared"]})
    assert again.status_code == 410 and "prepare it again" in again.json()["message"]
    ended(api, first.json()["operation"])


def test_operations_are_listed_newest_first_and_by_mission(hosts, api, nothing_queued):
    batch_dir, *_ = hosts
    _, first = run(api, "cancel", {"mission": batch_dir.name})
    _, second = run(api, "fetch", {"mission": batch_dir.name, "state": "all"})
    listed = api.get("/api/v1/operations", params={"limit": 1}).json()
    assert [item["operation"] for item in listed["items"]] == [second["operation"]]
    rest = api.get("/api/v1/operations", params={"cursor": listed["next_cursor"]}).json()
    assert [item["operation"] for item in rest["items"]] == [first["operation"]]
    assert api.get("/api/v1/operations", params={"mission": "elsewhere"}).json()["items"] == []
    assert len(api.get("/api/v1/operations", params={"mission": batch_dir.name}).json()["items"]) == 2


def test_an_ended_or_unknown_operation_cannot_be_cancelled(hosts, api):
    batch_dir, *_ = hosts
    _, done = run(api, "cancel", {"mission": batch_dir.name})
    response = api.post(f"/api/v1/operations/{done['operation']}/cancel")
    assert response.status_code == 409 and response.json()["code"] == "operation_ended"
    for unknown in ("nothing-here", "..", "%2E%2E"):
        assert api.post(f"/api/v1/operations/{unknown}/cancel").status_code == 404
        assert api.get(f"/api/v1/operations/{unknown}").status_code in (404, 405)


def test_a_mission_another_operation_is_changing_fails_and_says_who(hosts, api):
    from naavik.launcher.actions.receipts import load_receipt
    from naavik.launcher.services.mission_lock import MissionLock

    batch_dir, *_ = hosts
    prepared = api.post("/api/v1/operations/cancel/prepare", json={"mission": batch_dir.name}).json()
    receipt_path, _ = load_receipt(batch_dir.name, None)
    with MissionLock(receipt_path, operation="resume"):
        started = api.post("/api/v1/operations/cancel", json={"prepared": prepared["prepared"]}).json()
        done = ended(api, started["operation"])
    assert done["state"] == "failed" and done["error"]["code"] == "mission_locked"
    assert "resume" in done["error"]["message"]


def test_a_sync_without_a_hosts_file_is_refused_when_prepared(hosts, api, tmp_path):
    (tmp_path / "config" / "naavik" / "hosts.yaml").unlink()
    response = api.post("/api/v1/operations/sync/prepare", json={})
    assert response.status_code == 400 and response.json()["code"] == "failed"
    assert "does not exist" in response.json()["message"]


def _errors():
    from naavik.bridge.operations import OperationEnded, PreparedGone
    from naavik.launcher.actions.cancellation import OperationCancelled
    from naavik.launcher.errors import Ambiguous, HpcError, NotFound, PlanChanged
    from naavik.launcher.ports.ssh import TransportError
    from naavik.launcher.services.mission_lock import MissionLocked

    return [
        (PreparedGone("what happened"), 410, "prepared_gone"),
        (NotFound("what happened"), 404, "not_found"),
        (Ambiguous("what happened"), 409, "ambiguous"),
        (PlanChanged("what happened"), 409, "plan_changed"),
        (MissionLocked("what happened"), 409, "mission_locked"),
        (OperationEnded("what happened"), 409, "operation_ended"),
        (OperationCancelled("what happened"), 409, "cancelled"),
        (TransportError("gpubox", "what happened"), 502, "host_unreachable"),
        (HpcError("what happened"), 400, "failed"),
        (ValueError("what happened"), 500, "internal"),
    ]


@pytest.mark.parametrize("error, status, code", _errors(), ids=lambda value: getattr(value, "__name__", None) or (type(value).__name__ if isinstance(value, Exception) else None))
def test_each_domain_error_is_answered_by_its_type(error, status, code):
    from naavik.bridge.api.errors import domain_error

    answered = domain_error(error)
    assert answered[:2] == (status, code) and "what happened" in answered[2]
    assert [problem.message for problem in answered[3]] == [answered[2]]


def test_an_invalid_plan_is_answered_with_its_located_problems():
    from naavik.bridge.api.errors import domain_error
    from naavik.launcher.errors import Location, PlanError, Problem

    problem = Problem("lr must be a number", location=Location(file="s.yaml", path=("lr",)))
    status, code, _, problems = domain_error(PlanError([problem]))
    assert (status, code) == (422, "invalid") and list(problems) == [problem]


def test_a_fetch_with_nothing_to_fetch_is_refused_with_each_experiments_reason(
        hosts, api, nothing_queued, bridge_repository):
    batch_dir, *_ = hosts
    experiments = sorted(config.parent.relative_to(batch_dir / "tasks").as_posix()
                         for config in batch_dir.glob("tasks/*/*/*/config.yaml"))
    for experiment in experiments:                                       # each one failed
        (batch_dir / "tasks" / experiment / "record.json").write_text(
            json.dumps({"exit_status": 1, "interrupted": False, "run_directories": []}))
    refused = api.post("/api/v1/operations/fetch/prepare", json={"mission": batch_dir.name})
    assert refused.status_code == 400, refused.text
    body = refused.json()
    assert body["code"] == "failed" and body["message"] == "no experiment to fetch"
    assert EXPERIMENT in experiments
    assert sorted(problem["message"].split(":")[0] for problem in body["problems"]) == experiments


@pytest.fixture
def on_a_cluster(fake_cluster, tmp_path, monkeypatch, capsys):  # noqa: F811
    """A mission that ran on a cluster (the fake one), its experiments
    writing metrics, and its hosts file where the bridge reads it."""
    import shutil

    from tests.hpc.services.test_fetch import submitted_and_finished
    from tests.reporting.helpers import config, losses, write_session

    batch_dir, profiles = submitted_and_finished(fake_cluster, tmp_path, monkeypatch, capsys)
    for seed, task_dir in enumerate(sorted(path.parent for path in batch_dir.glob("tasks/*/*/*/config.yaml"))):
        write_session(task_dir / "sessions", losses(2.0, 1.0 + seed / 10),
                      config(seed=seed, sessions_dir=str(task_dir / "sessions")))
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(profiles, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    return batch_dir


def test_a_mission_from_a_cluster_is_compared_once_its_metrics_are_fetched(on_a_cluster, api,
                                                                          bridge_repository):
    mission = on_a_cluster.name
    refused = api.get("/api/v1/comparisons/summary", params={"mission": mission})
    assert refused.json()["code"] == "not_fetched", refused.text
    _, done = run(api, "fetch", {"mission": mission, "state": "all", "checkpoints": "none", "logs": False})
    assert done["state"] == "succeeded", done["error"]
    copy = fetched(bridge_repository) / mission
    assert copy.is_dir() and not list(copy.glob("**/checkpoints/*/manifest.json"))           # metrics only
    compared = api.get("/api/v1/comparisons/summary", params={"mission": mission})
    assert compared.status_code == 200, compared.text
    assert len(compared.json()["sessions"]) == 4
    (source,) = compared.json()["sources"]
    assert source["fetched"] and source["path"] == str(copy) and source["fetched_at"]
