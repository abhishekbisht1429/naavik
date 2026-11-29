"""Mission files from the bridge: listed, read, a draft previewed for a
host (its experiments and every problem located), saved with its comments
kept, and launched once committed, as `naavik launch MISSION_FILE` would.
A place of a session file is named the way a mission file names it."""

import hashlib
import subprocess

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_launch import BASE, bridge, ended  # noqa: F401,E402 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)
from tests.launcher.test_launch_session import RESOURCES  # noqa: E402
from naavik.launcher.config.schema import PROJECT_FILE  # noqa: E402

SWEEP = "missions/sweep.yaml"


def sweep(seeds=(1, 2)) -> dict:
    return {"format_version": 1, "name": "sweep", "project_file": PROJECT_FILE,
            "base": {"config_file": BASE},
            "jobs": {"run": {"per_experiment": RESOURCES, "recipes": [{
                "name": "seeds",
                "overrides": [{"path": "session_config.max_iterations", "value": 2}],
                "vary": [{"path": "session_config.rng_seed", "values": list(seeds)}]}]}}}


def commit(root, message="mission") -> None:
    subprocess.run(["git", "add", "-A"], cwd=root, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", message],
                   cwd=root, check=True)


def test_a_draft_is_previewed_saved_with_its_comments_and_listed(bridge):
    api, root = bridge
    previewed = api.post("/api/v1/mission-files/preview",
                         json={"path": SWEEP, "mission": sweep(), "host": "cluster"})
    assert previewed.status_code == 200, previewed.text
    body = previewed.json()
    assert [item["name"] for item in body["experiments"]] == ["run/seeds/000", "run/seeds/001"]
    assert body["experiments"][1]["variant"] == [
        {"address": {"path": ["session_config", "rng_seed"]}, "value": 2}]
    assert [problem["kind"] for problem in body["problems"]] == ["launch_only"]
    assert not (root / SWEEP).exists()

    saved = api.post("/api/v1/mission-files", json={"path": SWEEP, "mission": sweep()})
    assert saved.status_code == 201, saved.text
    (root / SWEEP).write_text("# why this sweep\n" + (root / SWEEP).read_text())
    read = api.get(f"/api/v1/mission-files/{SWEEP}").json()
    assert read["mission"] == sweep() and read["sha256"] == hashlib.sha256(
        (root / SWEEP).read_bytes()).hexdigest()
    again = api.post("/api/v1/mission-files", json={"path": SWEEP, "mission": sweep((1, 2, 3)),
                                                     "expected_sha256": read["sha256"]})
    assert again.status_code == 201, again.text
    text = (root / SWEEP).read_text()
    assert text.startswith("# why this sweep\n") and "- 3" in text
    assert SWEEP in api.get("/api/v1/mission-files").json()["items"]


def test_a_draft_vary_row_the_session_refuses_is_located(bridge):
    api, _ = bridge
    mission = sweep()
    mission["jobs"]["run"]["recipes"][0]["vary"].append(
        {"component": "no_such_component", "path": "every", "values": [1]})
    body = api.post("/api/v1/mission-files/preview",
                    json={"path": SWEEP, "mission": mission, "host": "cluster"}).json()
    assert body["experiments"] == []
    (problem,) = [problem for problem in body["problems"] if problem["kind"] == "invalid_value"]
    assert problem["location"]["path"] == ["jobs", "run", "recipes", 0, "vary", 1]


def test_saving_never_overwrites_blindly_nor_writes_what_is_not_a_mission_file(bridge):
    api, root = bridge
    assert api.post("/api/v1/mission-files", json={"path": SWEEP, "mission": sweep()}).status_code == 201
    stale = api.post("/api/v1/mission-files", json={"path": SWEEP, "mission": sweep((5,))})
    assert (stale.status_code, stale.json()["code"]) == (409, "conflict")
    over_session = api.post("/api/v1/mission-files", json={
        "path": BASE, "mission": sweep(), "expected_sha256": hashlib.sha256((root / BASE).read_bytes()).hexdigest()})
    assert over_session.status_code == 409 and "not a mission file" in over_session.json()["message"]
    for path, code in ((PROJECT_FILE, "not_writable"), (".git/x.yaml", "not_writable"), ("../out.yaml", None)):
        refused = api.post("/api/v1/mission-files", json={"path": path, "mission": sweep()})
        assert refused.status_code == 403 and (code is None or refused.json()["code"] == code)
    not_jobs = api.post("/api/v1/mission-files", json={"path": "missions/x.yaml", "mission": {"name": "x"}})
    assert not_jobs.status_code == 422 and not (root / "missions" / "x.yaml").exists()


def test_a_place_of_a_session_file_is_named_as_a_mission_file_names_it(bridge):
    api, _ = bridge
    body = api.get(f"/api/v1/session-addresses/{BASE}").json()
    places = {tuple(place["at"]): place["address"] for place in body["places"]}
    assert places[("session_config", "rng_seed")] == {"component": None, "path": ["session_config", "rng_seed"]}
    assert places[("integration_dataset", "dataset_size")] == {
        "component": None, "path": ["integration_dataset", "dataset_size"]}
    assert ("ddp", "parallel_components") in places
    assert ("ddp", "parallel_components", 0) not in places      # a plain item: no key names it


def test_a_mission_file_is_launched_once_committed(bridge, tmp_path):
    api, root = bridge
    api.post("/api/v1/mission-files", json={"path": SWEEP, "mission": sweep((1,))})
    request = {"mission_file": SWEEP, "host": "cluster"}
    refused = api.post("/api/v1/operations/launch/prepare", json=request)
    assert refused.status_code == 422 and "not committed" in refused.text
    commit(root)
    prepared = api.post("/api/v1/operations/launch/prepare", json=request)
    assert prepared.status_code == 200, prepared.text
    summary = prepared.json()["summary"]
    assert (summary["mission_file"], summary["session_file"], summary["experiment"]) == (SWEEP, None, None)
    assert summary["experiments"] == ["run/seeds/000"]
    started = api.post("/api/v1/operations/launch", json={"prepared": prepared.json()["prepared"]})
    done = ended(api, started.json()["operation"])
    assert done["state"] == "succeeded", done["error"]
    assert done["result"]["submitted"]


@pytest.mark.parametrize("request_body", [
    {"host": "cluster"},
    {"mission_file": SWEEP, "edit": {"base_file": BASE, "sources": []}},
    {"mission_file": SWEEP, "gpus": 1},
])
def test_a_launch_names_exactly_one_thing_and_only_its_options(bridge, request_body):
    api, _ = bridge
    response = api.post("/api/v1/operations/launch/prepare", json=request_body)
    assert response.status_code == 422, response.text


def test_a_draft_from_a_session_file_runs_it_as_launch_session_would(bridge):
    api, root = bridge
    draft = api.get(f"/api/v1/mission-draft/{BASE}")
    assert draft.status_code == 200, draft.text
    mission = draft.json()
    assert mission["base"] == {"config_file": BASE} and mission["project_file"] == PROJECT_FILE
    ((job, spec),) = mission["jobs"].items()
    assert spec["per_experiment"] == RESOURCES and [recipe["name"] for recipe in spec["recipes"]] == ["base"]
    body = api.post("/api/v1/mission-files/preview", json={"path": SWEEP, "mission": mission, "host": "cluster"}).json()
    assert [item["name"] for item in body["experiments"]] == [f"{job}/base/000"]
    (root / PROJECT_FILE).unlink()
    refused = api.get(f"/api/v1/mission-draft/{BASE}")
    assert (refused.status_code, refused.json()["code"]) == (400, "failed")
    assert "needs a project file" in refused.json()["message"]
