"""One mission's launches (`/missions?launched_file=`), the version of its file
each ran (`Mission.mission_file_version`), the file as a launch ran it, and how
two versions differ."""

import json
import subprocess
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

MISSION = "campaigns/vit/missions/sweep.yaml"
FIRST = "name: sweep\njobs: {}\nseeds: [1, 2]\n"
EDITED = "name: sweep\njobs: {}\nseeds: [1, 2, 3]\n"


def git(root: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=root, check=True, capture_output=True, text=True).stdout.strip()


def commit(root: Path, path: str, text: str) -> str:
    """Commit `text` as `path`; the commit."""
    file = root / path
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text)
    git(root, "add", path)
    git(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", f"write {path}")
    return git(root, "rev-parse", "HEAD")


@pytest.fixture
def receipts(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    from naavik.launcher.services.receipt import default_receipts_dir

    folder = Path(default_receipts_dir())
    folder.mkdir(parents=True)
    return folder


def write_receipt(folder: Path, launch: str, repository: Path, *, manifest: str | None = MISSION,
                  sha: str | None = None, created: str = "2026-12-01T09:00:00+00:00", **more) -> None:
    receipt = {"batch_id": launch, "batch_dir": f"/scratch/{launch}", "status": "submitted", "staged": True,
               "nodes": {}, "profile": "cluster", "created": created, "task_count": 1,
               "ssh_host": "cluster", "repository": str(repository), **more}
    if manifest is not None:
        receipt["manifest"] = manifest
    if sha is not None:
        receipt["sha"] = sha
    (folder / f"{launch}.json").write_text(json.dumps(receipt))


def listed(api, **query) -> dict[str, dict]:
    return {item["mission"]: item for item in api.get("/api/v1/missions", params=query).json()["items"]}


def test_a_missions_launches_are_those_made_from_its_file(api, bridge_repository, receipts):
    from naavik.launcher.actions.missions import SESSION_LAUNCH_LABEL

    write_receipt(receipts, "sweep-a", bridge_repository)
    write_receipt(receipts, "other", bridge_repository, manifest="campaigns/vit/missions/other.yaml")
    write_receipt(receipts, "session", bridge_repository,
                  manifest=SESSION_LAUNCH_LABEL + "campaigns/vit/sessions/small.yaml")
    write_receipt(receipts, "before", bridge_repository, manifest=None)

    assert set(listed(api, launched_file=MISSION)) == {"sweep-a"}
    # A session file launched by itself is its own mission.
    assert set(listed(api, launched_file="campaigns/vit/sessions/small.yaml")) == {"session"}
    assert set(listed(api)) == {"sweep-a", "other", "session", "before"}


def test_launches_of_the_same_file_content_have_the_same_version(api, bridge_repository, receipts):
    first = commit(bridge_repository, MISSION, FIRST)
    unrelated = commit(bridge_repository, "README.md", "a change elsewhere\n")
    edited = commit(bridge_repository, MISSION, EDITED)
    # Receipts from before launches recorded their version: looked up at their commit.
    write_receipt(receipts, "on-first", bridge_repository, sha=first)
    write_receipt(receipts, "on-unrelated", bridge_repository, sha=unrelated)
    write_receipt(receipts, "on-edited", bridge_repository, sha=edited)
    # One that recorded its version is taken at its word.
    write_receipt(receipts, "recorded", bridge_repository, sha=edited, mission_file_version="f" * 40)

    versions = {launch: item["mission_file_version"] for launch, item in listed(api).items()}

    assert versions["on-first"] == versions["on-unrelated"] == git(bridge_repository, "rev-parse", f"{first}:{MISSION}")
    assert versions["on-edited"] == git(bridge_repository, "rev-parse", f"{edited}:{MISSION}") != versions["on-first"]
    assert versions["recorded"] == "f" * 40


def test_a_version_that_cannot_be_known_is_none_and_says_why(api, bridge_repository, receipts, tmp_path):
    commit(bridge_repository, MISSION, FIRST)
    write_receipt(receipts, "gone-commit", bridge_repository, sha="0" * 40)
    write_receipt(receipts, "no-commit", bridge_repository)
    write_receipt(receipts, "no-file", bridge_repository, manifest=None, sha="0" * 40)
    write_receipt(receipts, "no-repository", tmp_path / "moved-away", sha="0" * 40)

    assert {launch: item["mission_file_version"] for launch, item in listed(api).items()} == {
        "gone-commit": None, "no-commit": None, "no-file": None, "no-repository": None}
    problems = {launch: api.get(f"/api/v1/missions/{launch}/mission-file").json()["problem"]
                for launch in ("gone-commit", "no-commit", "no-file", "no-repository")}
    assert "is the commit gone?" in problems["gone-commit"]
    assert "does not record its commit" in problems["no-commit"]
    assert "does not record the file" in problems["no-file"]
    assert "repository cannot be read" in problems["no-repository"]


def test_the_file_as_a_launch_ran_it_is_kept_after_it_is_edited(api, bridge_repository, receipts):
    first = commit(bridge_repository, MISSION, FIRST)
    write_receipt(receipts, "on-first", bridge_repository, sha=first)
    commit(bridge_repository, MISSION, EDITED)

    file = api.get("/api/v1/missions/on-first/mission-file").json()

    assert file == {"launch": "on-first", "path": MISSION, "commit": first,
                    "version": git(bridge_repository, "rev-parse", f"{first}:{MISSION}"),
                    "text": FIRST, "problem": None, "generated_from": None, "generated_mission_file": None}


def test_two_launches_files_are_compared(api, bridge_repository, receipts):
    first = commit(bridge_repository, MISSION, FIRST)
    again = commit(bridge_repository, "README.md", "elsewhere\n")
    edited = commit(bridge_repository, MISSION, EDITED)
    for launch, sha in (("on-first", first), ("on-again", again), ("on-edited", edited)):
        write_receipt(receipts, launch, bridge_repository, sha=sha)

    same = api.get("/api/v1/missions/on-first/mission-file/difference",
                   params={"compared_with": "on-again"}).json()
    changed = api.get("/api/v1/missions/on-first/mission-file/difference",
                      params={"compared_with": "on-edited"}).json()

    assert same["same"] is True and same["difference"] == ""
    assert changed["same"] is False
    assert changed["left"]["launch"] == "on-first" and changed["right"]["launch"] == "on-edited"
    assert "-seeds: [1, 2]\n+seeds: [1, 2, 3]\n" in changed["difference"]
    assert f"--- {MISSION} (on-first)" in changed["difference"]


def test_a_launchs_file_is_compared_with_the_file_as_it_is_now(api, bridge_repository, receipts):
    first = commit(bridge_repository, MISSION, FIRST)
    write_receipt(receipts, "on-first", bridge_repository, sha=first)

    unchanged = api.get("/api/v1/missions/on-first/mission-file/difference").json()
    (bridge_repository / MISSION).write_text(EDITED)              # edited, not committed
    edited = api.get("/api/v1/missions/on-first/mission-file/difference").json()
    (bridge_repository / MISSION).unlink()
    removed = api.get("/api/v1/missions/on-first/mission-file/difference").json()

    assert unchanged["same"] is True and unchanged["right"]["launch"] is None
    assert edited["same"] is False and edited["right"]["text"] == EDITED
    assert f"+++ {MISSION} (now)" in edited["difference"]
    assert removed["same"] is False and removed["difference"] == ""
    assert "not in the working tree" in removed["right"]["problem"]


def test_a_launch_that_records_no_file_cannot_be_compared_with_the_file_now(api, bridge_repository, receipts):
    write_receipt(receipts, "before", bridge_repository, manifest=None, sha="0" * 40)

    answer = api.get("/api/v1/missions/before/mission-file/difference")

    assert answer.status_code >= 400
    assert "cannot be compared with the file as it is now" in json.dumps(answer.json())


def test_a_launch_that_is_not_known_is_not_found(api, receipts):
    assert api.get("/api/v1/missions/nowhere/mission-file").status_code == 404


def test_a_launch_whose_repository_is_gone_is_compared_with_nothing_and_says_why(api, bridge_repository,
                                                                                    receipts, tmp_path):
    write_receipt(receipts, "moved", tmp_path / "moved-away", sha="0" * 40)

    answer = api.get("/api/v1/missions/moved/mission-file/difference").json()

    assert answer["same"] is False and answer["difference"] == ""
    assert "repository cannot be read" in answer["left"]["problem"]
    assert "repository cannot be read" in answer["right"]["problem"]


def test_each_launched_file_is_listed_with_its_launches_in_short(api, bridge_repository, receipts):
    from naavik.launcher.actions.missions import SESSION_LAUNCH_LABEL

    write_receipt(receipts, "sweep-old", bridge_repository, created="2026-12-01T09:00:00+00:00")
    write_receipt(receipts, "session", bridge_repository, created="2026-12-02T09:00:00+00:00",
                  manifest=SESSION_LAUNCH_LABEL + "campaigns/vit/sessions/small.yaml")
    write_receipt(receipts, "sweep-new", bridge_repository, created="2026-12-03T09:00:00+00:00")
    write_receipt(receipts, "before", bridge_repository, created="2026-12-04T09:00:00+00:00", manifest=None)

    items = api.get("/api/v1/launched-files").json()["items"]

    assert [(item["path"], item["launch_count"], item["newest"]["mission"]) for item in items] == [
        (MISSION, 2, "sweep-new"),
        ("campaigns/vit/sessions/small.yaml", 1, "session"),
    ]


def test_a_mission_file_has_the_version_a_launch_of_it_now_would_record(api, bridge_repository, receipts):
    first = commit(bridge_repository, MISSION, FIRST)
    write_receipt(receipts, "on-first", bridge_repository, sha=first)

    unchanged = api.get(f"/api/v1/mission-files/{MISSION}").json()["version"]
    (bridge_repository / MISSION).write_text(EDITED)
    edited = api.get(f"/api/v1/mission-files/{MISSION}").json()["version"]

    assert unchanged == listed(api)["on-first"]["mission_file_version"]
    assert edited == git(bridge_repository, "hash-object", MISSION) != unchanged


def test_a_launch_names_the_one_session_file_its_experiments_ran(api, bridge_repository, receipts):
    from naavik.launcher.actions.missions import SESSION_LAUNCH_LABEL

    one = commit(bridge_repository, "campaigns/vit/missions/one.yaml",
                 "format_version: 1\nname: one\nbase: {config_file: campaigns/vit/sessions/probe.yaml}\n"
                 "jobs: {eval: {recipes: [{name: a}, {name: b, vary: []}]}}\n")
    own = commit(bridge_repository, "campaigns/vit/missions/own.yaml",
                 "format_version: 1\nname: own\nbase: {config_file: campaigns/vit/sessions/probe.yaml}\n"
                 "jobs: {eval: {recipes: [{name: a}, {name: b, config_file: campaigns/vit/sessions/other.yaml}]}}\n")
    write_receipt(receipts, "one", bridge_repository, manifest="campaigns/vit/missions/one.yaml", sha=one)
    write_receipt(receipts, "own", bridge_repository, manifest="campaigns/vit/missions/own.yaml", sha=own)
    write_receipt(receipts, "session", bridge_repository,
                  manifest=SESSION_LAUNCH_LABEL + "campaigns/vit/sessions/small.yaml", sha=one)
    write_receipt(receipts, "gone", bridge_repository, manifest="campaigns/vit/missions/one.yaml", sha="0" * 40)
    write_receipt(receipts, "unrecorded", bridge_repository, manifest=None, sha=one)

    files = {launch: item["one_session_file"] for launch, item in listed(api).items()}
    assert files == {
        "one": "campaigns/vit/sessions/probe.yaml",
        "own": None,                                        # its recipes name their own: each experiment records it
        "session": "campaigns/vit/sessions/small.yaml",     # a session file launched by itself
        "gone": None,                                       # its commit cannot be read
        "unrecorded": None,                                 # its receipt names no file
    }
