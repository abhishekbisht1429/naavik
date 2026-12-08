"""Annotations through `naavik annotate` and `naavik annotations`: a star,
tags and a note on a mission, an experiment or a run, kept on this machine
as an event store read by folding (the latest change wins), written by
more than one process at a time without losing a change."""

from __future__ import annotations

import json
import os
import subprocess
import sys

import pytest

from naavik.cli import main as naavik_cli
from naavik.runs.ids import new_run_id

MISSION = "train-20261129T090000Z-0123456789ab"
OTHER = "eval-20261129T100000Z-abcdef012345"


@pytest.fixture
def state(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    return tmp_path / "state"


def listed(capsys, *options) -> list[dict]:
    capsys.readouterr()
    assert naavik_cli(["annotations", "--json", *options]) == 0
    return json.loads(capsys.readouterr().out)


def test_the_latest_change_of_each_annotation_wins(state, capsys):
    run = new_run_id()
    for change in (["--star"], ["--tag", "baseline"], ["--tag", "good lr"], ["--note", "first look"],
                   ["--note", "lr too high after 2k"], ["--untag", "baseline"]):
        assert naavik_cli(["annotate", MISSION, *change]) == 0
    assert naavik_cli(["annotate", MISSION, "run/seeds/001", "--tag", "diverged"]) == 0
    assert naavik_cli(["annotate", run, "--star"]) == 0
    assert naavik_cli(["annotate", OTHER, "--star"]) == 0
    assert naavik_cli(["annotate", OTHER, "--unstar"]) == 0             # left with nothing: not listed

    found = listed(capsys)
    assert [(item["target"], item["starred"], item["tags"], item["note"]) for item in found] == [
        ({"mission": MISSION}, True, ["good lr"], "lr too high after 2k"),
        ({"mission": MISSION, "experiment": "run/seeds/001"}, False, ["diverged"], None),
        ({"run": run}, True, [], None)]
    assert all(item["changed"] for item in found)
    assert [item["target"] for item in listed(capsys, "--starred")] == [{"mission": MISSION}, {"run": run}]
    assert [item["target"] for item in listed(capsys, "--tag", "diverged")] == [
        {"mission": MISSION, "experiment": "run/seeds/001"}]

    assert naavik_cli(["annotate", MISSION, "--clear-note"]) == 0
    assert f"{MISSION}  * #good lr" in capsys.readouterr().out
    assert listed(capsys)[0]["note"] is None
    assert naavik_cli(["annotations"]) == 0
    assert f"{MISSION} run/seeds/001  #diverged" in capsys.readouterr().out
    assert (state / "naavik" / "annotations" / "events.jsonl").is_file()


@pytest.mark.parametrize("arguments, message", [
    (["arch", "--star"], "must be a launch's ID"),
    ([MISSION, "run/../x", "--star"], "is not an experiment name"),
    ([MISSION, "--tag", " spaced "], "without surrounding spaces"),
    ([MISSION, "--note", "  "], "a note needs its text"),
])
def test_what_does_not_read_is_refused_and_nothing_written(state, capsys, arguments, message):
    assert naavik_cli(["annotate", *arguments]) != 0
    assert message in capsys.readouterr().err
    assert listed(capsys) == []


def test_two_processes_annotating_at_once_lose_nothing(state, tmp_path):
    source = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    environment = {**os.environ, "PYTHONPATH": source}
    writers = [subprocess.Popen(
        [sys.executable, "-c",
         "import sys\nfrom naavik.cli import main\n"
         f"for n in range(15): assert main(['annotate', '{MISSION}', '--tag', f'w{writer}-{{n}}']) == 0"],
        env=environment, stdout=subprocess.DEVNULL) for writer in (1, 2)]
    assert [writer.wait(timeout=120) for writer in writers] == [0, 0]
    from naavik.launcher.actions.annotations import annotated

    (item,) = annotated()
    assert sorted(item.tags) == sorted(f"w{writer}-{n}" for writer in (1, 2) for n in range(15))
