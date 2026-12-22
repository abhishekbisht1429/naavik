"""An experiment's session files, listed and read on its host through the
bridge: only files inside its session directory, served as their type or
as a download, never more than is read at once."""

from __future__ import annotations

import os

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_operations import on_a_cluster  # noqa: F401,E402 (fixture)
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401,E402 (fixture)
from naavik.launcher.actions import experiments  # noqa: E402


@pytest.fixture
def session(on_a_cluster):  # noqa: F811
    """(mission, experiment, its session directory) with files a session writes."""
    task = sorted(path.parent for path in on_a_cluster.glob("tasks/*/*/*/config.yaml"))[0]
    session_dir = sorted((task / "sessions").glob("session_*"))[-1]      # its latest
    (session_dir / "data" / "attention").mkdir(parents=True)
    (session_dir / "data" / "attention" / "1.npy").write_bytes(b"\x93NUMPY data")
    (session_dir / "data" / "attention" / "2.npy.partial").write_bytes(b"half")
    (session_dir / "data" / "layers.csv").write_text("layer,norm\nfc1,0.5\n")
    (session_dir / "diagram.png").write_bytes(b"\x89PNG picture")
    (session_dir / "drawing.svg").write_text("<svg><script>alert(1)</script></svg>")
    (session_dir / "checkpoints").mkdir(exist_ok=True)
    (session_dir / "checkpoints" / "weights.pt").write_bytes(b"weights")
    outside = on_a_cluster.parent / "secret.txt"
    outside.write_text("not the session's")
    os.symlink(outside, session_dir / "leak.txt")
    return on_a_cluster.name, task.relative_to(on_a_cluster / "tasks").as_posix(), session_dir


def _url(mission, experiment, what):
    return f"/api/v1/missions/{mission}/experiments/{experiment}/{what}"


def test_an_experiments_session_files_are_listed_without_checkpoints_unfinished_files_or_links(session, api):
    mission, experiment, session_dir = session
    listed = api.get(_url(mission, experiment, "files"))
    assert listed.status_code == 200, listed.text
    body = listed.json()
    assert body["session_dir"] == str(session_dir)
    paths = [file["path"] for file in body["files"]]
    assert {"data/attention/1.npy", "data/layers.csv", "diagram.png", "drawing.svg"} <= set(paths)
    assert paths == sorted(paths)
    assert not [path for path in paths if path.startswith("checkpoints") or path.endswith(".partial")
                or path == "leak.txt"]
    (png,) = [file for file in body["files"] if file["path"] == "diagram.png"]
    assert png["size"] == len(b"\x89PNG picture") and png["modified"] > 0


@pytest.mark.parametrize("path, content_type, content, download", [
    ("diagram.png", "image/png", b"\x89PNG picture", False),
    ("data/layers.csv", "text/csv; charset=utf-8", b"layer,norm\nfc1,0.5\n", False),
    ("drawing.svg", "image/svg+xml", b"<svg><script>alert(1)</script></svg>", False),
    ("data/attention/1.npy", "application/octet-stream", b"\x93NUMPY data", True),
])
def test_a_session_file_is_served_as_its_type_or_downloaded_and_runs_nothing(session, api, path,
                                                                           content_type, content, download):
    mission, experiment, _ = session
    served = api.get(_url(mission, experiment, "file"), params={"path": path})
    assert served.status_code == 200, served.text
    assert served.content == content
    assert served.headers["content-type"] == content_type
    assert served.headers["x-content-type-options"] == "nosniff"
    assert served.headers["content-security-policy"] == "sandbox"
    assert ("attachment" in served.headers.get("content-disposition", "")) is download


@pytest.mark.parametrize("path, status, code", [
    ("../config.yaml", 400, "failed"),
    ("/etc/passwd", 400, "failed"),
    ("data//layers.csv", 400, "failed"),
    ("leak.txt", 400, "failed"),                           # a link leading outside
    ("checkpoints/weights.pt", 404, "not_found"),
    ("data/attention/2.npy.partial", 404, "not_found"),
    ("data/nothing.npy", 404, "not_found"),
])
def test_a_file_outside_the_session_files_is_refused(session, api, path, status, code):
    mission, experiment, _ = session
    refused = api.get(_url(mission, experiment, "file"), params={"path": path})
    assert (refused.status_code, refused.json()["code"]) == (status, code), refused.text
    assert b"not the session's" not in refused.content


def test_a_file_larger_than_what_is_read_at_once_is_refused_saying_to_fetch_it(session, api, monkeypatch):
    mission, experiment, _ = session
    monkeypatch.setattr(experiments, "MAX_SESSION_FILE_BYTES", 5)
    refused = api.get(_url(mission, experiment, "file"), params={"path": "diagram.png"})
    assert (refused.status_code, refused.json()["code"]) == (413, "too_large"), refused.text
    assert "fetch the mission" in refused.json()["message"]


def test_an_experiment_not_of_the_mission_has_no_files(session, api):
    mission, _, _ = session
    missing = api.get(_url(mission, "no/such/000", "files"))
    assert (missing.status_code, missing.json()["code"]) == (404, "not_found")
