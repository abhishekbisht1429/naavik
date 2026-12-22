"""A launch's progress stream (`/missions/{mission}/progress/events`): how far
each run is, read from the runs' session events on their host."""

import json

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("httpx")

from tests.bridge.test_bridge_operations import on_a_cluster  # noqa: F401,E402 (fixture)
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401,E402 (fixture)


def progress_of(api, mission: str) -> list[dict]:
    with api.stream("GET", f"/api/v1/missions/{mission}/progress/events", params={"follow": False}) as response:
        assert response.status_code == 200, response.read()
        text = "".join(response.iter_text())
    blocks = [block for block in text.strip().split("\n\n") if block and not block.startswith(":")]
    messages = [dict(line.split(": ", 1) for line in block.splitlines()) for block in blocks]
    return [event["data"] for message in messages if message.get("event") == "events"
            for event in json.loads(message["data"])["events"] if event["type"] == "launch.run_progress"]


def test_a_launch_s_progress_starts_with_every_started_run_s_state(on_a_cluster, api):
    from naavik import events
    from naavik.components.builtin.checkpointing import CheckpointSaved
    from naavik.components.builtin.observability import SessionMetrics
    from naavik.engine.session_events import SessionProgress

    experiments = sorted(path.parent.relative_to(on_a_cluster / "tasks").as_posix()
                         for path in on_a_cluster.glob("tasks/*/*/*/config.yaml"))
    session = max((on_a_cluster / "tasks" / experiments[0] / "sessions").glob("session_*"))   # its latest
    with events.EventWriter(events.FileStore(session / "events.jsonl")) as writer:
        for each in (SessionMetrics(4, max_iterations=8), CheckpointSaved("ckpt", 4), SessionProgress(5)):
            writer.emit(each)
    found = {each["experiment"]: each for each in progress_of(api, on_a_cluster.name)}
    assert sorted(found) == experiments                         # every run with a session
    assert {key: found[experiments[0]][key] for key in ("iteration", "max_iterations", "checkpoints")} == {
        "iteration": 5, "max_iterations": 8, "checkpoints": [4]}
    assert found[experiments[1]]["iteration"] is None           # no session events yet


def test_the_progress_of_a_launch_not_known_here_is_not_found(api):
    response = api.get("/api/v1/missions/no-such-launch/progress/events", params={"follow": False})
    assert response.status_code == 404, response.text
