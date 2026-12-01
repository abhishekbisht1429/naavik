"""How a launch takes the code, chosen for one command over the host's
`run_code_from`: the commit you made, or the working tree as a snapshot."""

from __future__ import annotations

import pytest
import yaml

from naavik.launcher.__main__ import main
from naavik.launcher.actions.hosts import HostSelection, load_host
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.errors import HpcError
from tests.hpc.batch_repo import PROFILE, make_repo


@pytest.fixture
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    hosts = tmp_path / "hosts.yaml"
    hosts.write_text(yaml.safe_dump(PROFILE))
    return make_repo(tmp_path), hosts


def test_a_command_takes_the_code_as_it_says_over_the_host(setup):
    _, hosts = setup
    assert load_host(HostSelection(hosts), RecordingReporter()).worktree == "commit"
    chosen = load_host(HostSelection(hosts, code_from="working_tree"), RecordingReporter())
    assert chosen.worktree == "snapshot"
    with pytest.raises(HpcError, match="--code-from must be one of commit, working_tree"):
        load_host(HostSelection(hosts, code_from="branch"), RecordingReporter())


def test_uncommitted_work_runs_as_a_snapshot_when_the_command_asks(setup, capsys):
    root, hosts = setup
    (root / "notes.txt").write_text("not committed")
    command = ["validate", str(root / "batch.yaml"), "--profiles", str(hosts)]
    assert main(command) == 2
    assert "uncommitted changes" in capsys.readouterr().err
    assert main([*command, "--code-from", "working_tree"]) == 0
    assert "snapshot of the working tree" in capsys.readouterr().out
