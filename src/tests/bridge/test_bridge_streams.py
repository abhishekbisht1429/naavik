"""The streams of a mission launched on this machine: the mission's own
events, an experiment's session events and its raw output, served as
server-sent events (and, for events, as a snapshot)."""

import json
import threading

import pytest

pytest.importorskip("fastapi")

from tests.hpc.fake_cluster import fake_cluster  # noqa: F401,E402 (fixture)
from tests.launcher.test_local_target import launched  # noqa: F401,E402 (fixture)
from naavik import events  # noqa: E402
from naavik.bridge.api.v1 import routing  # noqa: E402
from naavik.launcher.services.mission_events import MissionAttemptStarted, MissionSubmitted  # noqa: E402
from naavik.session.session_events import SESSION_EVENTS_FILE  # noqa: E402

EXPERIMENT = "probes/frozen/001"


def messages(text: str) -> list[tuple[str, str, dict]]:
    """(id, kind, data) of each server-sent event; comments left out."""
    found = []
    for block in text.strip().split("\n\n"):
        fields = dict(line.split(": ", 1) for line in block.splitlines() if not line.startswith(":"))
        if fields:
            found.append((fields["id"], fields["event"], json.loads(fields["data"])))
    return found


def read(api, path, **params):
    with api.stream("GET", path, params={"follow": False, **params}) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        assert response.headers["x-content-type-options"] == "nosniff"
        return messages(response.read().decode())


def types_of(found) -> list[str]:
    return [event["type"] for _, kind, data in found if kind == "events" for event in data["events"]]


@pytest.fixture
def session(launched):
    """The experiment's session, its events written there as its run would."""
    batch_dir, *_ = launched
    directory = batch_dir / "tasks" / EXPERIMENT / "sessions" / "session_1"
    directory.mkdir(parents=True)
    writer = events.EventWriter(events.FileStore(directory / SESSION_EVENTS_FILE))
    writer.emit(MissionSubmitted(experiments=("first",)))
    writer.emit(MissionAttemptStarted(attempt=2, experiments=("second",)))
    writer.flush()
    yield writer
    writer.close()


def experiment_path(batch_dir, kind):
    return f"/api/v1/missions/{batch_dir.name}/experiments/{EXPERIMENT}/{kind}"


def test_the_missions_own_events_are_streamed_and_end_when_caught_up(launched, api):
    batch_dir, *_ = launched
    found = read(api, f"/api/v1/missions/{batch_dir.name}/events")
    assert "mission.submitted" in types_of(found) and found[-1][1] == "end"


def test_a_stream_resumes_after_its_last_id_without_repeating(launched, api, session):
    batch_dir, *_ = launched
    path = experiment_path(batch_dir, "events")
    first = read(api, path)
    assert types_of(first)[-2:] == ["mission.submitted", "mission.attempt_started"]
    session.emit(MissionSubmitted(experiments=("third",)))
    session.flush()
    last_id = [message for message in first if message[1] == "events"][-1][0]
    with api.stream("GET", path, params={"follow": False},
                    headers={"Last-Event-ID": last_id}) as response:
        resumed = messages(response.read().decode())
    assert types_of(resumed) == ["mission.submitted"]
    assert resumed[0][2]["events"][0]["data"]["experiments"] == ["third"]
    assert types_of(read(api, path, cursor=last_id)) == ["mission.submitted"]


def test_a_stream_keeps_only_the_types_asked_for(launched, api, session):
    batch_dir, *_ = launched
    assert types_of(read(api, experiment_path(batch_dir, "events"), types="mission.attempt_*")) == [
        "mission.attempt_started"]
    assert types_of(read(api, experiment_path(batch_dir, "events"), types="no.such, writer.*")) == [
        "writer.opened"]


def test_a_stream_of_whole_type_names_keeps_only_them_and_ends(launched, api, session):
    batch_dir, *_ = launched
    path = experiment_path(batch_dir, "events")
    assert types_of(read(api, path, types="mission.submitted, writer.opened")) == [
        "writer.opened", "mission.submitted"]
    assert types_of(read(api, path, types="no.such")) == []


def test_a_followed_stream_sends_what_is_written_while_it_is_open(launched, api, session,
                                                                 monkeypatch):
    monkeypatch.setattr(routing, "STREAM_WAIT", 0.2)
    batch_dir, *_ = launched
    with api.stream("GET", experiment_path(batch_dir, "events")) as response:
        lines = response.iter_lines()
        seen: list[str] = []
        while "mission.attempt_started" not in " ".join(seen):
            seen.append(next(lines))
        threading.Timer(0.3, lambda: (session.emit(MissionSubmitted(experiments=("live",))),
                                      session.flush())).start()
        while '"live"' not in " ".join(seen):
            seen.append(next(lines))


def test_a_snapshot_says_where_the_events_stand(launched, api, session):
    batch_dir, *_ = launched
    body = api.get(experiment_path(batch_dir, "events") + "/snapshot").json()
    assert body["latest"]["mission.attempt_started"]["data"]["attempt"] == 2
    assert body["closed"] is None and body["abandoned"] is False and body["reset"] is False
    continued = read(api, experiment_path(batch_dir, "events"), cursor=body["cursor"])
    assert types_of(continued) == [] and continued[-1][1] == "end"
    session.close("failed")
    assert api.get(experiment_path(batch_dir, "events") + "/snapshot").json()["closed"] == "failed"


def test_the_raw_output_is_streamed_as_written(launched, api):
    batch_dir, *_ = launched
    detail = api.get(f"/api/v1/missions/{batch_dir.name}/experiments/{EXPERIMENT}").json()
    log = batch_dir / detail["attempts"][-1]["log"]
    log.parent.mkdir(parents=True, exist_ok=True)
    log.write_bytes(b"step 1\r\x1b[32mstep 2\x1b[0m\n")
    found = read(api, experiment_path(batch_dir, "output"))
    text = "".join(event["data"]["text"] for _, kind, data in found if kind == "events"
                   for event in data["events"])
    assert text == "step 1\r\x1b[32mstep 2\x1b[0m\n"
    assert api.get(experiment_path(batch_dir, "output") + "/snapshot").status_code == 404


def test_a_stream_of_what_does_not_exist_is_not_found(launched, api):
    batch_dir, *_ = launched
    for path in ("/api/v1/missions/nowhere/events", experiment_path(batch_dir, "events")):
        response = api.get(path, params={"follow": False})
        assert response.status_code == 404 and response.json()["code"] == "not_found"


@pytest.mark.parametrize("cursor", ["%%%", "bm90LWpzb24", "eyJhIjogMX0="])
def test_a_cursor_the_bridge_did_not_give_is_refused(launched, api, cursor):
    batch_dir, *_ = launched
    response = api.get(f"/api/v1/missions/{batch_dir.name}/events", params={"cursor": cursor})
    assert response.status_code == 400 and response.json()["code"] == "invalid_cursor"


def test_the_raw_output_can_start_near_its_end(launched, api):
    batch_dir, *_ = launched
    detail = api.get(f"/api/v1/missions/{batch_dir.name}/experiments/{EXPERIMENT}").json()
    log = batch_dir / detail["attempts"][-1]["log"]
    log.parent.mkdir(parents=True, exist_ok=True)
    log.write_bytes(b"".join(b"line %d\n" % number for number in range(1000)))

    def text(found):
        return "".join(event["data"]["text"] for _, kind, data in found if kind == "events"
                       for event in data["events"])

    tail = read(api, experiment_path(batch_dir, "output"), tail=20)
    assert text(tail) == "line 998\nline 999\n"
    with log.open("ab") as handle:
        handle.write(b"line 1000\n")
    resumed = read(api, experiment_path(batch_dir, "output"), tail=20, cursor=tail[-1][0])
    assert text(resumed) == "line 1000\n"
    assert api.get(experiment_path(batch_dir, "output"), params={"tail": -1}).status_code == 422
