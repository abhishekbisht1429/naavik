"""`naavik extend MISSION --override PATH=VALUE`: finished experiments of a
mission continue from their latest checkpoint with changed settings, as a
new attempt, by the engine's extension rules."""

from __future__ import annotations

import json
import shutil

import pytest

from naavik.cli import main as naavik_cli
from naavik.launcher.errors import HpcError
from naavik.launcher.services import resume as resuming
from tests.hpc.services.test_resume import FS, PreflightExecutor, plan_json
from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401 (fixture)

NAMES = ["cpu/seeds/000", "cpu/seeds/001"]


def left_the_queue(mission) -> bool:
    from tests.launcher.test_mission_failures import left_the_queue as left

    return left(mission)


def finished_mission(tmp_path, here, capsys):
    config = session(max_iterations=40)
    config["checkpointer"] = {"checkpoint_every": 20}
    batch_dir, receipt = launch(repo(tmp_path, config, [1, 2]), here, capsys)
    mission = receipt["batch_id"]
    wait_for(lambda: all((record(batch_dir, name) or {}).get("exit_status") == 0 for name in NAMES), "both records")
    wait_for(lambda: left_the_queue(mission), "the jobs to end")
    return batch_dir, mission


def extend(capsys, mission, *options):
    capsys.readouterr()
    code = naavik_cli(["extend", mission, "--yes", *options])
    out = capsys.readouterr()
    return code, out.out + out.err


def test_a_finished_experiment_is_extended_from_its_checkpoint_as_a_new_attempt(tmp_path, here, capsys):
    batch_dir, mission = finished_mission(tmp_path, here, capsys)

    code, said = extend(capsys, mission, "--override", "session_config.max_iterations=40")
    assert code != 0 and "would not extend it" in said and "nothing can be extended" in said
    code, said = extend(capsys, mission, "--override", "max_iterations")
    assert code != 0 and "'max_iterations' is not PATH=VALUE" in said
    code, said = extend(capsys, mission, "--experiment", "cpu/seeds/009",
                        "--override", "session_config.max_iterations=80")
    assert code != 0 and "'cpu/seeds/009' is not an experiment of this mission" in said

    code, said = extend(capsys, mission, "--experiment", NAMES[0], "--override", "session_config.max_iterations=80")
    assert code == 0, said
    assert "extended: attempt 2" in said and "with session_config.max_iterations=80" in said
    attempt = json.loads((batch_dir / "receipt.json").read_text())["attempts"][-1]
    assert (attempt["attempt"], attempt["kind"], attempt["overrides"], list(attempt["tasks"])) == (
        2, "extend", ["session_config.max_iterations=80"], [NAMES[0]])
    wait_for(lambda: (record(batch_dir, NAMES[0]) or {}).get("attempt") == 2
             and "exit_status" in record(batch_dir, NAMES[0]), "attempt 2's record")
    extended = record(batch_dir, NAMES[0])
    assert extended["exit_status"] == 0, extended.get("error")
    assert extended["extended_with"] == ["session_config.max_iterations=80"] and extended["resumed_from"]
    wait_for(lambda: left_the_queue(mission), "attempt 2 to end")
    capsys.readouterr()
    assert naavik_cli(["checkpoints", mission, "--json"]) == 0
    found = json.loads(capsys.readouterr().out)
    iterations = {item["experiment"]: max(c["iteration"] for c in item["checkpoints"]) for item in found["experiments"]}
    assert iterations == {NAMES[0]: 80, NAMES[1]: 40}

    from naavik import events
    from naavik.launcher.actions.listing import mission_events

    result = events.EventReader(mission_events(mission, receipts_dir=None)).read(None)
    started = [event for event in result.events if event.type == "mission.attempt_started"]
    assert started[-1].data["overrides"] == ["session_config.max_iterations=80"]


def test_an_override_the_engine_refuses_fails_the_experiment_with_its_reason(tmp_path, here, capsys):
    batch_dir, mission = finished_mission(tmp_path, here, capsys)
    code, said = extend(capsys, mission, "--experiment", NAMES[1], "--override", "session_config.max_iterations=80",
                        "--override", "session_config.rng_seed=99")
    assert code == 0, said
    wait_for(lambda: (record(batch_dir, NAMES[1]) or {}).get("attempt") == 2
             and "exit_status" in record(batch_dir, NAMES[1]), "attempt 2's record")
    refused = record(batch_dir, NAMES[1])
    assert refused["exit_status"] != 0 and "rng_seed" in (refused.get("error") or "")
    wait_for(lambda: left_the_queue(mission), "attempt 2 to end")
    capsys.readouterr()
    assert naavik_cli(["failures", mission, "--json"]) == 0
    (group,) = json.loads(capsys.readouterr().out)["groups"]
    assert [item["experiment"] for item in group["experiments"]] == [NAMES[1]]


def test_an_unfinished_experiment_is_resumed_not_extended(tmp_path, here, capsys):
    batch_dir, mission = finished_mission(tmp_path, here, capsys)
    rewritten = record(batch_dir, NAMES[1])
    rewritten.update(exit_status=75, interrupted=True)
    (batch_dir / "tasks" / NAMES[1] / "record.json").write_text(json.dumps(rewritten))
    code, said = extend(capsys, mission, "--experiment", NAMES[1], "--override", "session_config.max_iterations=80")
    assert code != 0 and f"'{NAMES[1]}' has not finished (interrupted)" in said


def test_a_mission_whose_framework_predates_extend_is_refused(tmp_path):
    batch_dir = tmp_path / "b"
    (batch_dir / "source").mkdir(parents=True)
    plan = dict(plan_json(str(batch_dir)), environment={"managed": False},
                preflight={"protocol_version": 1, "framework": {"location": "environment", "distribution": "0.5.0"}})
    with pytest.raises(HpcError, match="predates extending a finished experiment"):
        resuming.check_cluster(plan, FS, PreflightExecutor(["resume", "restart"]), extend=True)
    resuming.check_cluster(plan, FS, PreflightExecutor(["resume", "restart"]))          # resume still can
    resuming.check_cluster(plan, FS, PreflightExecutor(["resume", "restart", "extend"]), extend=True)
    shutil.rmtree(batch_dir / "source")
