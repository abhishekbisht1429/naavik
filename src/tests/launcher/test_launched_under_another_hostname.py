"""A launch made with `connection: local` under a hostname this machine no
longer has (a new container that uses the old one's volume again): its folder
is still here and names it, so whatever reads the launch answers as before;
the hostname it was launched under stays the one shown. A folder that cannot
be shown to be the launch's is not read, and that is said."""

from __future__ import annotations

import json
import socket
from pathlib import Path

import pytest

from naavik.cli import main as naavik_cli
from naavik.reporting.sources import session_roots
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.launcher.test_from_mission import SOURCE, hand_made_mission, read, write_receipt
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401 (fixture)
from tests.launcher.test_mission_chaining import TASK, after, job

EARLIER = "earlier-container"


def launched_under(hostname: str, receipt: Path) -> None:
    """Make `receipt` one of a launch made while this machine was called `hostname`."""
    data = json.loads(receipt.read_text())
    data["target"] = {"transport": "local", "host": hostname}
    receipt.write_text(json.dumps(data))


def test_every_command_reads_it_as_before_and_a_mission_can_run_after_it(tmp_path, here, capsys):  # noqa: F811
    config = session(max_iterations=40)
    config["checkpointer"] = {"checkpoint_every": 20}
    folder, receipt = launch(repo(tmp_path / "first", config, [1]), here, capsys)
    mission = receipt["batch_id"]
    _, its_job = job(receipt)
    wait_for(lambda: (record(folder, TASK) or {}).get("finished") and (its_job() or {}).get("final"), "the mission to end")
    run = record(folder, TASK)["run_id"]

    def answers():
        said = {}
        for command in (["status", mission], ["status", mission, "--host", "cluster", "--hosts-file", str(here)],
                        ["checkpoints", mission, "--json"], ["fetch", mission]):
            code = naavik_cli(command)
            printed = capsys.readouterr()
            said[" ".join(command)] = (code, printed.out, printed.err)
        return said

    before = answers()
    assert {code for code, _, _ in before.values()} == {0}, before
    its_sessions = session_roots(runs=[run])
    launched_under(EARLIER, tmp_path / "state" / "naavik" / "submissions" / f"{mission}.json")
    now = answers()
    assert f"{EARLIER}:{folder}" in now[f"status {mission}"][1]                 # where it ran, as recorded
    for command, (code, out, err) in now.items():
        assert (code, out.replace(EARLIER, socket.gethostname()), err) == before[command], command
    assert session_roots(runs=[run]) == its_sessions                            # its recorded runs are found

    second, _ = launch(after(repo(tmp_path / "second", session(), [1]), mission), here, capsys)
    wait_for(lambda: (record(second, TASK) or {}).get("finished"), "the mission that runs after it")
    assert record(second, TASK)["exit_status"] == 0


# An analysis of its checkpoints -------------------------------------------------------------------


def source(tmp_path, plan: object = None, hostname=EARLIER) -> tuple[Path, Path]:
    """(the receipts, the launch's folder): launched under `hostname`, the folder's plan.json holding
    `plan` (None: as its launch wrote it)."""
    folder = tmp_path / "missions" / SOURCE
    hand_made_mission(folder)
    path = folder / "plan.json"
    if plan is None:
        plan = json.dumps({**json.loads(path.read_text()), "batch_id": SOURCE})
    path.write_text(plan)
    receipts = write_receipt(tmp_path / "receipts", ssh_host=None, batch_dir=str(folder))
    launched_under(hostname, receipts / f"{SOURCE}.json")
    return receipts, folder


@pytest.mark.parametrize("host", ["here", "gpubox"])                  # on this machine, and on an SSH host
def test_its_checkpoints_are_analysed_as_those_of_a_launch_made_now(tmp_path, host):
    receipts, folder = source(tmp_path)
    found = read(tmp_path, host, receipts_dir=receipts, fetched=str(tmp_path / "hpc-results"))
    assert found.problems == [] and [item.iteration for item in found.experiments["cpu/seeds/000"]] == [4]
    launched_under(socket.gethostname(), receipts / f"{SOURCE}.json")
    assert read(tmp_path, host, receipts_dir=receipts, fetched=str(tmp_path / "hpc-results")) == found


def test_its_own_folder_is_read_before_a_fetched_copy(tmp_path):
    receipts, folder = source(tmp_path)
    hand_made_mission(tmp_path / "hpc-results" / SOURCE)
    found = read(tmp_path, "here", receipts_dir=receipts, fetched=str(tmp_path / "hpc-results"))
    assert found.mission_dir == str(folder)


NOT_ITS_FOLDER = {
    "no plan": (None, "has no plan.json, which names its launch"),
    "not json": ("{not json", "is not valid JSON"),
    "names none": (json.dumps({"tasks": []}), "does not name its launch"),
    "another launch": (json.dumps({"tasks": [], "batch_id": "sweep-9"}), "holds sweep-9"),
}


@pytest.mark.parametrize("plan, seen", NOT_ITS_FOLDER.values(), ids=NOT_ITS_FOLDER)
def test_a_folder_that_is_not_shown_to_be_its_own_is_not_read_and_a_fetched_copy_is(tmp_path, plan, seen):
    receipts, folder = source(tmp_path, plan=plan or "")
    if plan is None:
        (folder / "plan.json").unlink()
    refused = read(tmp_path, "here", receipts_dir=receipts, fetched=str(tmp_path / "hpc-results"))
    assert refused.experiments == {} and len(refused.problems) == 1
    assert SOURCE in refused.problems[0] and seen in refused.problems[0], refused.problems[0]

    hand_made_mission(tmp_path / "hpc-results" / SOURCE)
    found = read(tmp_path, "here", receipts_dir=receipts, fetched=str(tmp_path / "hpc-results"))
    assert found.problems == [] and found.where == f"from its fetched copy {tmp_path / 'hpc-results' / SOURCE}"


def test_a_folder_holding_another_launch_is_refused_under_the_same_hostname_too(tmp_path, monkeypatch, capsys):
    receipts, folder = source(tmp_path, plan=NOT_ITS_FOLDER["another launch"][0], hostname=socket.gethostname())
    refused = read(tmp_path, "here", receipts_dir=receipts, fetched=str(tmp_path / "hpc-results"))
    assert refused.experiments == {} and "holds sweep-9" in refused.problems[0]
    assert naavik_cli(["status", SOURCE, "--receipts", str(receipts)]) != 0
    assert "holds sweep-9" in capsys.readouterr().err


def test_fetching_a_launch_that_is_not_here_does_not_say_it_is(tmp_path, capsys):
    receipts = write_receipt(tmp_path / "receipts", ssh_host=None, batch_dir=str(tmp_path / "nowhere"))
    launched_under(EARLIER, receipts / f"{SOURCE}.json")
    assert naavik_cli(["fetch", SOURCE, "--receipts", str(receipts)]) != 0
    error = capsys.readouterr().err
    assert f"ran on the machine {EARLIER} itself" in error and f"{tmp_path / 'nowhere'} is not here" in error
