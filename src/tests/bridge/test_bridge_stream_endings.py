"""How a followed stream ends when it is not the client that leaves: a read
that fails ends it with the error, and a bridge told to stop (Ctrl-C) stops
while a stream is open."""

import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time

import pytest

import naavik

pytest.importorskip("fastapi")
httpx = pytest.importorskip("httpx")

from tests.bridge.test_bridge_command import held  # noqa: E402
from tests.bridge.test_bridge_operations import on_a_cluster  # noqa: F401,E402 (fixture)
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401,E402 (fixture)
from tests.launcher.test_local_target import launched  # noqa: F401,E402 (fixture)
from naavik.bridge.api.v1 import routing  # noqa: E402


def message_of(block: str) -> dict:
    """One server-sent event's fields, its data read as JSON."""
    fields = dict(line.split(": ", 1) for line in block.splitlines() if not line.startswith(":"))
    return {**fields, "data": json.loads(fields["data"])}


def test_a_followed_stream_whose_host_stops_answering_ends_with_the_error(on_a_cluster, api,
                                                                          monkeypatch):
    monkeypatch.setattr(routing, "STREAM_WAIT", 0.2)
    mission = on_a_cluster.name
    experiment = sorted(path.parent.relative_to(on_a_cluster / "tasks").as_posix()
                        for path in on_a_cluster.glob("tasks/*/*/*/config.yaml"))[0]
    with api.stream("GET", f"/api/v1/missions/{mission}/experiments/{experiment}/events") as response:
        assert response.status_code == 200
        text = ""
        for chunk in response.iter_text():       # ends with the stream
            text += chunk
            monkeypatch.setenv("FAKE_SSH_DOWN", "1")     # open: the host stops answering
        blocks = [block for block in text.strip().split("\n\n") if not block.startswith(":")]
    last = message_of(blocks[-1])
    assert last["event"] == "error" and "id" not in last
    assert last["data"]["status"] == 502 and last["data"]["code"] == "host_unreachable"
    assert "cannot reach" in last["data"]["message"]
    assert last["data"]["problems"]


def test_one_interrupt_stops_a_bridge_while_a_stream_is_followed(launched, tmp_path):
    batch_dir, targets, *_ = launched
    repository = tmp_path / "bridge-repo"
    repository.mkdir()
    subprocess.run(["git", "init", "-q", str(repository)], check=True)
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(targets, tmp_path / "config" / "naavik" / "hosts.yaml")
    source = os.path.dirname(os.path.dirname(naavik.__file__))
    environment = {**os.environ, "XDG_CONFIG_HOME": str(tmp_path / "config"),
                   "PYTHONPATH": os.pathsep.join(filter(None, [source, os.environ.get("PYTHONPATH")]))}
    bridge = subprocess.Popen([sys.executable, "-m", "naavik.cli", "bridge", "--no-browser", "--port", "0"],
                              cwd=repository, env=environment, stdout=subprocess.DEVNULL,
                              stderr=subprocess.PIPE, text=True)
    try:
        _, entry = held(environment)
        opened = threading.Event()

        def follow():
            url = f"http://127.0.0.1:{entry['port']}/api/v1/missions/{batch_dir.name}/events"
            try:
                with httpx.stream("GET", url, headers={"Authorization": f"Bearer {entry['token']}"},
                                  timeout=None) as response:
                    for _ in response.iter_text():
                        opened.set()
            except httpx.HTTPError:
                pass

        threading.Thread(target=follow, daemon=True).start()
        assert opened.wait(30), "the stream did not open"
        started = time.monotonic()
        bridge.send_signal(signal.SIGINT)
        _, errors = bridge.communicate(timeout=20)
        assert bridge.returncode == 0, errors
        assert time.monotonic() - started < 15
    finally:
        if bridge.poll() is None:
            bridge.kill()
            bridge.communicate()
