"""A mission that runs after others (`after:` in its mission file, or
`naavik launch --session ... --after MISSION`): its jobs wait for theirs,
on the same host, and run only once they succeeded."""

from __future__ import annotations

import json
import subprocess

import yaml

from naavik.cli import main as naavik_cli
from naavik.launcher.ports.local import LocalExecutor
from naavik.launcher.remote import host_runner
from naavik.launcher.scheduler.host_submitter import HostSubmitter
from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401 (fixture)

TASK = "cpu/seeds/000"


def after(root, *missions):
    """The repository's mission file, made to run after `missions` (committed)."""
    path = root / "batch.yaml"
    data = yaml.safe_load(path.read_text())
    data["after"] = list(missions)
    path.write_text(yaml.safe_dump(data))
    for command in (["add", "-A"], ["commit", "-q", "-m", "after"]):
        subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", *command], cwd=root, check=True)
    return root


def job(receipt):
    ref = receipt["nodes"]["group-cpu"]["job_ref"]
    return ref, (lambda: host_runner.read_job(host_runner.state_dir(), ref))


def test_a_mission_waits_for_the_one_it_runs_after_and_does_not_run_when_that_one_did_not_succeed(
        tmp_path, here, capsys):
    first_dir, first = launch(repo(tmp_path / "first", session(tmp_path / "progress", max_iterations=1_000_000), [1]),
                              here, capsys)
    first_ref, _ = job(first)
    wait_for(lambda: (tmp_path / "progress" / "rank_0.progress").exists(), "the first mission to run")

    second_dir, second = launch(after(repo(tmp_path / "second", session(), [1]), first["batch_id"]), here, capsys)
    assert second["after"] == [{"mission": first["batch_id"], "jobs": [first_ref]}]
    _, second_job = job(second)
    wait_for(lambda: "waiting for job" in json.dumps(second_job() or {}), "the second mission to wait")
    assert record(second_dir, TASK) is None

    assert HostSubmitter(LocalExecutor()).cancel(first_ref).ok          # it ends interrupted, not completed
    wait_for(lambda: (second_job() or {}).get("final"), "the second mission's job to end")
    assert "a job it runs after did not complete" in json.dumps(second_job())
    assert record(second_dir, TASK) is None                              # it never ran

    wait_for(lambda: not host_runner.ref_alive(first_ref), "the first runner to exit")
    capsys.readouterr()                                   # interrupted: not succeeded, so none runs after it
    code = naavik_cli(["launch", str(after(repo(tmp_path / "third", session(), [1]), first["batch_id"]) / "batch.yaml"),
                       "--targets", str(here), "--yes"])
    assert code != 0
    assert f"after: 1 experiment(s) of {first['batch_id']} ended without succeeding ({TASK}: interrupted)" in \
        capsys.readouterr().err


def test_a_mission_after_one_that_succeeded_runs_after_it(tmp_path, here, capsys):
    first_dir, first = launch(repo(tmp_path / "first", session(max_iterations=40), [1]), here, capsys)
    second_dir, second = launch(after(repo(tmp_path / "second", session(), [1]), first["batch_id"]), here, capsys)
    wait_for(lambda: (record(second_dir, TASK) or {}).get("finished"), "the second mission's record")
    assert record(second_dir, TASK)["exit_status"] == 0
    assert record(second_dir, TASK)["started"] >= record(first_dir, TASK)["finished"]


def test_a_mission_after_a_failed_unknown_or_elsewhere_mission_is_refused(tmp_path, here, capsys):
    failing = session()
    failing["integration_dataset"] = {"dataset_size": "four"}
    failed_dir, failed = launch(repo(tmp_path / "failed", failing, [1]), here, capsys)
    wait_for(lambda: (record(failed_dir, TASK) or {}).get("exit_status") not in (None,), "the failure")
    _, failed_job = job(failed)
    wait_for(lambda: (failed_job() or {}).get("final"), "its job to end")

    def refused(*missions):
        capsys.readouterr()
        root = after(repo(tmp_path / f"after-{len(list(tmp_path.iterdir()))}", session(), [1]), *missions)
        assert naavik_cli(["launch", str(root / "batch.yaml"), "--targets", str(here), "--yes"]) != 0
        return capsys.readouterr().err

    assert f"after: 1 experiment(s) of {failed['batch_id']} ended without succeeding ({TASK}: failed" in \
        refused(failed["batch_id"])
    assert "has no receipt on this machine" in refused("train-20261129T090000Z-0123456789ab")

    receipt = json.loads((failed_dir / "receipt.json").read_text())
    receipt.pop("target", None)
    receipt["ssh_host"] = "elsewhere"
    from naavik.launcher.actions.receipts import load_receipt

    path, _ = load_receipt(failed["batch_id"], None)
    path.write_text(json.dumps(receipt))
    assert "was launched on another host" in refused(failed["batch_id"])

    capsys.readouterr()
    assert naavik_cli(["launch", str(failed_dir), "--after", failed["batch_id"], "--targets", str(here)]) != 0
    assert "--after is for --session" in capsys.readouterr().err
    capsys.readouterr()
    assert naavik_cli(["validate", str(after(repo(tmp_path / "twice", session(), [1]), "x", "x") / "batch.yaml"),
                       "--targets", str(here)]) != 0
    said = capsys.readouterr().err
    assert "after[0]" in said and "x" in said


def test_a_session_launched_after_a_mission_waits_for_it(tmp_path, here, capsys, monkeypatch):
    from tests.launcher.test_launch_session import batch_dir_of, project, run

    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    first_dir, first = launch(repo(tmp_path / "first", session(max_iterations=40), [1]), here, capsys)
    assert run(project(tmp_path / "second"), here, "--yes", "--after", first["batch_id"],
               "--override", "session_config.max_iterations=2") == 0
    second_dir = batch_dir_of(capsys.readouterr().out)
    receipt = json.loads((second_dir / "receipt.json").read_text())
    assert receipt["after"][0]["mission"] == first["batch_id"]
    second = record(second_dir, "run/base/000")
    assert second["exit_status"] == 0 and second["started"] >= record(first_dir, TASK)["finished"]
