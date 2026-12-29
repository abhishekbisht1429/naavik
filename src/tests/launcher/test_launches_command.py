"""`naavik launches` lists launches; `naavik missions`, its earlier name, lists
them too and says that in a later release it lists missions."""

from __future__ import annotations

import json

import pytest

from tests.launcher.test_command_and_flag_names import receipt
from naavik.cli import main as naavik


@pytest.fixture
def receipts(tmp_path):
    directory = tmp_path / "receipts"
    directory.mkdir()
    for launch in ("arch-1", "arch-2"):
        (directory / f"{launch}.json").write_text(json.dumps(receipt(launch)))
    return directory


def listed(capsys, command, receipts):
    assert naavik([command, "--json", "--receipts", str(receipts)]) == 0
    said = capsys.readouterr()
    return sorted(entry["batch_id"] for entry in json.loads(said.out)), said.err


def test_launches_lists_every_launch_and_says_nothing_more(receipts, capsys):
    launches, said = listed(capsys, "launches", receipts)

    assert launches == ["arch-1", "arch-2"]
    assert "later release" not in said


def test_missions_lists_the_same_launches_and_says_it_will_list_missions(receipts, capsys):
    launches, said = listed(capsys, "missions", receipts)

    # The notice goes to stderr, so the JSON printed stays whole.
    assert launches == ["arch-1", "arch-2"]
    assert "`naavik launches`" in said and "in a later release it lists missions" in said


@pytest.mark.parametrize("command", ["status", "resume", "extend", "fetch", "cancel", "logs", "checkpoints",
                                     "failures", "gpu-hours", "disk-use"])
def test_commands_on_one_launch_name_it_launch(command, capsys):
    with pytest.raises(SystemExit):
        naavik([command, "--help"])

    usage = capsys.readouterr().out
    assert " LAUNCH" in usage and "MISSION " not in usage
