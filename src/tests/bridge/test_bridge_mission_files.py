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


def test_a_mission_file_not_committed_is_launched_as_a_snapshot_of_the_working_tree(bridge):
    api, root = bridge
    api.post("/api/v1/mission-files", json={"path": SWEEP, "mission": sweep((1,))})
    previewed = api.post("/api/v1/mission-files/preview", json={
        "path": SWEEP, "mission": sweep((1,)), "host": "cluster", "code_from": "working_tree"}).json()
    assert previewed["problems"] == [] and previewed["code_from"] == "working_tree"
    assert "1 untracked" in previewed["snapshot"]
    committed = api.post("/api/v1/mission-files/preview", json={"path": SWEEP, "mission": sweep((1,)), "host": "cluster"}).json()
    assert committed["code_from"] == "commit" and committed["snapshot"] is None

    prepared = api.post("/api/v1/operations/launch/prepare",
                        json={"mission_file": SWEEP, "host": "cluster", "code_from": "working_tree"})
    assert prepared.status_code == 200, prepared.text
    started = api.post("/api/v1/operations/launch", json={"prepared": prepared.json()["prepared"]})
    done = ended(api, started.json()["operation"])
    assert done["state"] == "succeeded", done["error"]
    kept = subprocess.run(["git", "for-each-ref", "refs/naavik/snapshots/"], cwd=root, capture_output=True, text=True)
    assert kept.stdout.strip(), "launch keeps the snapshot that ran"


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


# A mission's checkpoints, and an analysis over those picked ------------------------------------


def checkpointed_mission(api_root, monkeypatch, tmp_path):
    """A mission on this machine with one checkpoint (iteration 4), its
    receipt where the bridge reads receipts."""
    from tests.launcher.test_from_mission import SOURCE, hand_made_mission, local_receipt

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    mission_dir = tmp_path / "missions" / SOURCE
    checkpoint_dir = hand_made_mission(mission_dir)
    receipts = local_receipt(tmp_path, mission_dir)
    target = tmp_path / "state" / "naavik" / "submissions"
    target.mkdir(parents=True)
    (target / f"{SOURCE}.json").write_text((receipts / f"{SOURCE}.json").read_text())
    return SOURCE, checkpoint_dir


def test_a_missions_checkpoints_are_listed_where_it_ran_or_from_its_fetched_copy(bridge, monkeypatch, tmp_path):
    from tests.launcher.test_from_mission import hand_made_mission

    api, root = bridge
    mission, checkpoint_dir = checkpointed_mission(root, monkeypatch, tmp_path)
    listed = api.get(f"/api/v1/missions/{mission}/checkpoints")
    assert listed.status_code == 200, listed.text
    body = listed.json()
    assert body["mission"] == mission and "read-only" in body["where"]
    (experiment,) = body["experiments"]
    assert experiment["experiment"] == "cpu/seeds/000"
    assert experiment["variant"] == [{"address": {"path": ["session_config", "rng_seed"]}, "value": 41}]
    assert experiment["checkpoints"] == [
        {"path": str(checkpoint_dir), "iteration": 4, "total_iterations": None, "created_at": None}]

    missing = api.get(f"/api/v1/missions/{mission}/checkpoints", params={"fetched_copy": True})
    assert missing.status_code >= 400 and "fetched copy" in missing.json()["message"]
    copied = hand_made_mission(root / "hpc-results" / mission)
    fetched = api.get(f"/api/v1/missions/{mission}/checkpoints", params={"fetched_copy": True}).json()
    assert fetched["where"].startswith("from its fetched copy")
    assert fetched["experiments"][0]["checkpoints"][0]["path"] == str(copied)


ANALYSIS_FILE = "configs/analysis.yaml"


def test_picked_checkpoints_make_an_analysis_draft_that_previews_each_one(bridge, monkeypatch, tmp_path):
    import yaml

    api, root = bridge
    mission, checkpoint_dir = checkpointed_mission(root, monkeypatch, tmp_path)
    (root / ANALYSIS_FILE).write_text(yaml.safe_dump({"sessions": [{
        "session_type": "analysis",
        "session_config": {"rng_seed": 0, "sessions_dir": "./runs", "max_iterations": 1, "device": "cpu",
                           "components_package": "my_project.components"},
        "trained_model": {"model_checkpoint_path": "unset"}}]}))
    commit(root, "analysis session")
    drafted = api.post("/api/v1/mission-draft/analysis",
                       json={"session_file": ANALYSIS_FILE, "mission": mission, "picks": {"cpu/seeds/000": [4]}})
    assert drafted.status_code == 200, drafted.text
    draft = drafted.json()
    assert draft["base"] == {"config_file": ANALYSIS_FILE}
    ((job, spec),) = draft["jobs"].items()
    assert spec["recipes"] == [{"name": "at-4", "from_mission": {
        "id": mission, "experiments": ["cpu/seeds/000"], "checkpoint": [4]}}]
    body = api.post("/api/v1/mission-files/preview",
                    json={"path": "missions/eval.yaml", "mission": draft, "host": "cluster"}).json()
    assert [problem["kind"] for problem in body["problems"]] == ["launch_only"], body["problems"]
    ((experiment),) = body["experiments"]
    assert experiment["name"] == f"{job}/at-4/000"
    assert (experiment["source"]["experiment"], experiment["source"]["iteration"],
            experiment["source"]["checkpoint"]) == ("cpu/seeds/000", 4, str(checkpoint_dir))

    draft["jobs"][job]["recipes"][0]["from_mission"]["checkpoint"] = [2]
    body = api.post("/api/v1/mission-files/preview",
                    json={"path": "missions/eval.yaml", "mission": draft, "host": "cluster"}).json()
    located = [problem for problem in body["problems"] if problem["kind"] == "missing_reference"]
    assert located and located[0]["location"]["path"] == ["jobs", job, "recipes", 0, "from_mission", "checkpoint"]
    for picks in ({}, {"cpu/seeds/000": [1.5]}):
        refused = api.post("/api/v1/mission-draft/analysis",
                           json={"session_file": ANALYSIS_FILE, "mission": mission, "picks": picks})
        assert refused.status_code in (400, 422), refused.text


def test_a_mission_says_the_hosts_file_host_it_was_launched_with(bridge, monkeypatch, tmp_path):
    from tests.launcher.test_from_mission import write_receipt

    api, root = bridge
    mission, _ = checkpointed_mission(root, monkeypatch, tmp_path)
    (listed,) = [item for item in api.get("/api/v1/missions").json()["items"] if item["mission"] == mission]
    assert listed["launched_with_host"] == "cluster"
    receipts = tmp_path / "state" / "naavik" / "submissions"
    write_receipt(receipts, profile=None, ssh_host=None, batch_dir=str(tmp_path / "missions" / mission),
                  target={"transport": "local", "host": "this-machine"})        # from before receipts said
    (listed,) = [item for item in api.get("/api/v1/missions").json()["items"] if item["mission"] == mission]
    assert listed["launched_with_host"] is None


def test_a_project_file_not_committed_is_missing_from_the_commit_and_in_the_snapshot(bridge):
    api, root = bridge
    (root / "shared.yaml").write_text((root / sweep((1,))["project_file"]).read_text())
    draft = {"path": SWEEP, "mission": {**sweep((1,)), "project_file": "shared.yaml"}, "host": "cluster"}
    api.post("/api/v1/mission-files", json={"path": SWEEP, "mission": draft["mission"]})
    (problem,) = [item["message"] for item in api.post("/api/v1/mission-files/preview", json=draft).json()["problems"]
                  if "shared.yaml" in item["message"]]
    assert "does not exist at" in problem and "it is on disk, but not in that commit" in problem
    snapshot = api.post("/api/v1/mission-files/preview", json={**draft, "code_from": "working_tree"}).json()
    assert snapshot["problems"] == [] and snapshot["experiments"]


def test_checkpoints_chosen_by_a_rule_make_an_analysis_draft_that_keeps_it(bridge, monkeypatch, tmp_path):
    import yaml

    api, root = bridge
    mission, checkpoint_dir = checkpointed_mission(root, monkeypatch, tmp_path)
    (root / ANALYSIS_FILE).write_text(yaml.safe_dump({"sessions": [{
        "session_type": "analysis",
        "session_config": {"rng_seed": 0, "sessions_dir": "./runs", "max_iterations": 1, "device": "cpu",
                           "components_package": "my_project.components"},
        "trained_model": {"model_checkpoint_path": "unset"}}]}))
    commit(root, "analysis session")
    drafted = api.post("/api/v1/mission-draft/analysis-by-rule",
                       json={"session_file": ANALYSIS_FILE, "mission": mission, "rule": {"multiple_of": 2}})
    assert drafted.status_code == 200, drafted.text
    draft = drafted.json()
    ((job, spec),) = draft["jobs"].items()
    assert spec["recipes"] == [{"name": "checkpoints-by-rule", "from_mission": {
        "id": mission, "checkpoint": {"multiple_of": 2}}}]
    body = api.post("/api/v1/mission-files/preview",
                    json={"path": "missions/eval.yaml", "mission": draft, "host": "cluster"}).json()
    assert [problem["kind"] for problem in body["problems"]] == ["launch_only"], body["problems"]
    ((experiment),) = body["experiments"]
    assert (experiment["source"]["experiment"], experiment["source"]["iteration"],
            experiment["source"]["checkpoint"]) == ("cpu/seeds/000", 4, str(checkpoint_dir))

    draft["jobs"][job]["recipes"][0]["from_mission"]["checkpoint"] = {"multiple_of": 3}
    body = api.post("/api/v1/mission-files/preview",
                    json={"path": "missions/eval.yaml", "mission": draft, "host": "cluster"}).json()
    assert any("the rule matches" in problem["message"] for problem in body["problems"]), body["problems"]
    for rule in ({}, {"latest": 0}, {"every": 2}):
        refused = api.post("/api/v1/mission-draft/analysis-by-rule",
                           json={"session_file": ANALYSIS_FILE, "mission": mission, "rule": rule})
        assert refused.status_code in (400, 422), refused.text


def test_checkpoints_of_a_launch_made_here_under_an_earlier_hostname_preview_an_analysis(bridge, monkeypatch, tmp_path):
    import json

    import yaml

    api, root = bridge
    mission, checkpoint_dir = checkpointed_mission(root, monkeypatch, tmp_path)
    plan = tmp_path / "missions" / mission / "plan.json"
    plan.write_text(json.dumps({**json.loads(plan.read_text()), "batch_id": mission}))
    receipt = tmp_path / "state" / "naavik" / "submissions" / f"{mission}.json"
    receipt.write_text(json.dumps({**json.loads(receipt.read_text()),
                                   "target": {"transport": "local", "host": "earlier-container"}}))
    (root / ANALYSIS_FILE).write_text(yaml.safe_dump({"sessions": [{
        "session_type": "analysis",
        "session_config": {"rng_seed": 0, "sessions_dir": "./runs", "max_iterations": 1, "device": "cpu",
                           "components_package": "my_project.components"},
        "trained_model": {"model_checkpoint_path": "unset"}}]}))
    commit(root, "analysis session")
    draft = api.post("/api/v1/mission-draft/analysis", json={
        "session_file": ANALYSIS_FILE, "mission": mission, "picks": {"cpu/seeds/000": [4]}}).json()
    body = api.post("/api/v1/mission-files/preview",
                    json={"path": "missions/eval.yaml", "mission": draft, "host": "cluster"}).json()
    assert [problem["kind"] for problem in body["problems"]] == ["launch_only"], body["problems"]
    (experiment,) = body["experiments"]
    assert experiment["source"]["checkpoint"] == str(checkpoint_dir)
