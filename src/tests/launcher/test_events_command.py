"""`naavik events`: a session's events, one JSON line each, read where the
session ran: an experiment of a mission on its host (here, or over SSH), or
a session directory on this machine."""

from __future__ import annotations

import json

import pytest
import yaml

from naavik.cli import main as naavik_cli
from tests.events.helpers import Step as StepEvent
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401
from tests.test_utils import build_session, resource_named

TASK = "cpu/seeds/000"


def printed(capsys) -> list[dict]:
    return [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.startswith("{")]


def over_ssh(targets) -> None:
    """Make the target an SSH host (the fake `ssh` runs the commands here)."""
    loaded = yaml.safe_load(targets.read_text())
    entry = loaded["profiles"]["cluster"]
    del entry["local"]
    entry["ssh_host"] = "box"
    targets.write_text(yaml.safe_dump(loaded))


@pytest.mark.parametrize("transport", ["local", "ssh"])
def test_an_experiments_events_are_read_on_its_host(tmp_path, here, fake_cluster, transport,
                                                    capsys):
    if transport == "ssh":
        over_ssh(here)
    batch_dir, _ = launch(repo(tmp_path, session(), [1]), here, capsys)
    wait_for(lambda: record(batch_dir, TASK), "the task's record")

    assert naavik_cli(["events", batch_dir.name, TASK]) == 0
    found = printed(capsys)
    assert found[0]["type"] == "writer.opened"
    assert [e["seq"] for e in found] == list(range(1, len(found) + 1))
    assert found[-1]["type"] == "writer.closed" and found[-1]["data"]["outcome"] == "ok"

    # Following a session that has ended prints it all and returns.
    assert naavik_cli(["events", batch_dir.name, TASK, "--follow", "--type", "writer.*"]) == 0
    assert [e["type"] for e in printed(capsys)] == ["writer.opened", "writer.closed"]


def test_a_session_directory_here_is_read_directly(tmp_path, capsys):
    session_ = build_session(tmp_path, {"event_emitter": {}})
    with session_:
        resource_named(session_, "event_emitter").emit(StepEvent(7))
    directory = session_.session_config.session_dir

    assert naavik_cli(["events", str(directory), "--type", "test.*"]) == 0
    (step,) = printed(capsys)
    assert step["type"] == "test.step" and step["data"]["index"] == 7


def test_one_argument_must_be_a_session_directory(tmp_path, capsys):
    assert naavik_cli(["events", str(tmp_path / "missing")]) != 0
    assert "is not a session directory" in capsys.readouterr().err
