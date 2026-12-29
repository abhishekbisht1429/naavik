"""The missions API over a mission launched on this machine."""

import json
import shutil
import socket

import pytest

pytest.importorskip("fastapi")

from tests.hpc.fake_cluster import fake_cluster  # noqa: F401,E402 (fixture)
from tests.launcher.test_local_target import launched  # noqa: F401,E402 (fixture)

EXPERIMENT = "probes/frozen/001"


@pytest.fixture
def hosts(launched, monkeypatch, tmp_path):
    """The mission's hosts file where the bridge reads it (the default one)."""
    _, targets, *_ = launched
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(targets, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    return launched


def receipts(tmp_path):
    return tmp_path / "state" / "naavik" / "submissions"


def test_missions_are_listed_newest_first_a_page_at_a_time(hosts, api, tmp_path):
    batch_dir, *_ = hosts
    copy = json.loads((receipts(tmp_path) / f"{batch_dir.name}.json").read_text())
    copy["batch_id"], copy["created"] = "older-mission", "2020-01-01T00:00:00+00:00"
    (receipts(tmp_path) / "older-mission.json").write_text(json.dumps(copy))
    first = api.get("/api/v1/missions", params={"limit": 1}).json()
    assert [item["mission"] for item in first["items"]] == [batch_dir.name]
    assert first["items"][0]["origin"] == "local" and first["items"][0]["experiment_count"] == 4
    second = api.get("/api/v1/missions", params={"limit": 1, "cursor": first["next_cursor"]}).json()
    assert [item["mission"] for item in second["items"]] == ["older-mission"]
    assert second["next_cursor"] is None and second["unreachable_hosts"] == []
    assert api.get("/api/v1/missions", params={"name": "older"}).json()["items"][0]["mission"] == \
        "older-mission"


def test_a_missions_analyses_are_listed_by_the_mission_they_analyse(hosts, api, tmp_path):
    batch_dir, *_ = hosts
    launched = json.loads((receipts(tmp_path) / f"{batch_dir.name}.json").read_text())
    for mission, extra in (("eval-mission", {"source_missions": [batch_dir.name]}), ("before-mission", None)):
        copy = {**launched, "batch_id": mission}
        if extra is None:
            copy.pop("source_missions", None)              # a receipt from before they were recorded
        else:
            copy.update(extra)
        (receipts(tmp_path) / f"{mission}.json").write_text(json.dumps(copy))

    listed = {item["mission"]: item["source_missions"] for item in api.get("/api/v1/missions").json()["items"]}
    analyses = api.get("/api/v1/missions", params={"analysing": batch_dir.name}).json()["items"]

    assert listed == {batch_dir.name: [], "eval-mission": [batch_dir.name], "before-mission": []}
    assert [item["mission"] for item in analyses] == ["eval-mission"]
    assert api.get("/api/v1/missions", params={"analysing": "eval-mission"}).json()["items"] == []


def test_a_live_listing_says_what_each_mission_does_now(hosts, api):
    (item,) = api.get("/api/v1/missions", params={"live": True}).json()["items"]
    assert item["now"] or item["problem"]


@pytest.mark.parametrize("params, status, code", [
    ({"cursor": "bm93aGVyZQ=="}, 400, "invalid_cursor"),
    ({"cursor": "%%%"}, 400, "invalid_cursor"),
    ({"cursor": "a"}, 400, "invalid_cursor"),
    ({"limit": 0}, 422, "invalid_request"),
    ({"limit": 501}, 422, "invalid_request"),
    ({"since": "yesterday"}, 400, "failed"),
])
def test_a_listing_refuses_what_it_cannot_take(hosts, api, params, status, code):
    response = api.get("/api/v1/missions", params=params)
    assert response.status_code == status and response.json()["code"] == code


def test_a_missions_status_lists_its_experiments_and_steps(hosts, api):
    batch_dir, *_ = hosts
    body = api.get(f"/api/v1/missions/{batch_dir.name}").json()
    assert body["mission"]["mission"] == batch_dir.name and body["problem"] is None
    assert body["host"] == {"transport": "local", "name": socket.gethostname()}
    assert body["mission"]["host"] == body["host"]
    experiments = {item["name"]: item for item in body["experiments"]}
    assert set(experiments) == {f"probes/frozen/00{n}" for n in range(4)}
    assert experiments[EXPERIMENT]["attempt"] == 1 and isinstance(experiments[EXPERIMENT]["variant"], list)
    (setup,) = [item for item in body["steps"] if item["name"] == "setup"]
    assert setup["variant"] is None and setup["attempt"] is None


def test_an_experiments_page_has_its_config_record_attempts_and_checkpoints(hosts, api):
    batch_dir, *_ = hosts
    task = batch_dir / "tasks" / EXPERIMENT
    checkpoint = task / "sessions" / "session_1" / "checkpoints" / "iteration_5"
    checkpoint.mkdir(parents=True)
    (checkpoint / "manifest.json").write_text(json.dumps({"iteration": 5, "total_iterations": 10}))
    (task / "record.json").write_text(json.dumps({"exit_status": 0, "run_directories": ["r"]}))
    body = api.get(f"/api/v1/missions/{batch_dir.name}/experiments/{EXPERIMENT}").json()
    assert body["experiment"]["name"] == EXPERIMENT and body["experiment"]["state"] == "done"
    assert body["record"]["exit_status"] == 0 and isinstance(body["config"], dict)
    (attempt,) = body["attempts"]
    assert attempt["attempt"] == 1 and attempt["log"] == f"logs/probes/{attempt['job_ref']}_1.out"
    assert body["checkpoints"] == [{"path": str(checkpoint), "iteration": 5, "total_iterations": 10}]


def test_what_does_not_exist_is_not_found(hosts, api):
    batch_dir, *_ = hosts
    for path in ("/api/v1/missions/nowhere", f"/api/v1/missions/{batch_dir.name}/experiments/nowhere"):
        response = api.get(path)
        assert response.status_code == 404 and response.json()["code"] == "not_found"
        assert response.json()["problems"][0]["kind"] == "other"


def test_a_mission_whose_files_are_gone_says_so(hosts, api):
    batch_dir, *_ = hosts
    shutil.rmtree(batch_dir / "groups")
    body = api.get(f"/api/v1/missions/{batch_dir.name}").json()
    assert body["problem"] and body["experiments"] == body["steps"] == []


def test_a_cursor_naming_no_mission_is_refused(hosts, api):
    from naavik.bridge.api.paging import opaque

    response = api.get("/api/v1/missions", params={"cursor": opaque("no-such-mission")})
    assert response.status_code == 400 and response.json()["code"] == "invalid_cursor"


def test_an_experiments_page_has_its_config_file_as_written(hosts, api):
    batch_dir, *_ = hosts
    config = batch_dir / "tasks" / EXPERIMENT / "config.yaml"
    config.write_text(config.read_text() + "# kept as written\n")
    body = api.get(f"/api/v1/missions/{batch_dir.name}/experiments/{EXPERIMENT}").json()
    assert body["config_text"] == config.read_text()
    assert isinstance(body["config"], dict)


def test_a_receipt_whose_target_cannot_be_read_is_listed_with_why_beside_the_others(hosts, api, tmp_path):
    batch_dir, *_ = hosts
    damaged = json.loads((receipts(tmp_path) / f"{batch_dir.name}.json").read_text())
    damaged["batch_id"], damaged["target"] = "damaged-mission", {"transport": "local", "host": None}
    (receipts(tmp_path) / "damaged-mission.json").write_text(json.dumps(damaged))
    listed = api.get("/api/v1/missions")
    assert listed.status_code == 200, listed.text
    items = {item["mission"]: item for item in listed.json()["items"]}
    assert items[batch_dir.name]["host"] is not None
    assert "malformed: target" in (items["damaged-mission"]["error"] or items["damaged-mission"]["problem"])
