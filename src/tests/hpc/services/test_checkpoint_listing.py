"""Listing a mission's checkpoints on its host (`find_checkpoints`): every
complete checkpoint with what its manifest says, in one command; configs and
the mission's plan only when asked."""

from __future__ import annotations

import json

from naavik.launcher.ports.local import LocalExecutor
from naavik.launcher.services.checkpoints import FoundCheckpoint, find_checkpoints


def checkpoint(mission, task, name, manifest=None, *, session="session_20261201_120000", folder="checkpoints"):
    """A checkpoint folder of `task`; `manifest` its manifest.json text (None: none, as one being written)."""
    directory = mission / "tasks" / task / "sessions" / session / folder / name
    directory.mkdir(parents=True)
    if manifest is not None:
        (directory / "manifest.json").write_text(manifest if isinstance(manifest, str) else json.dumps(manifest, indent=2))
    return directory


def test_every_complete_checkpoint_is_listed_with_what_its_manifest_says(tmp_path):
    written = checkpoint(tmp_path, "g/e/000", "iter_10", {"iteration": 10, "total_iterations": 40, "created_at": "2026-12-01T10:00:00Z"})
    compact = checkpoint(tmp_path, "g/e/000", "iter_20", '{"iteration":20,"state":{"iteration":7}}', session="session_20261202_120000")
    checkpoint(tmp_path, "g/e/000", "iter_30.tmp", {"iteration": 30})                     # still being written
    checkpoint(tmp_path, "g/e/000", "iter_40")                                               # no manifest yet
    other = checkpoint(tmp_path, "g/e/001", "best", {"note": "no iteration recorded"}, folder="checkpoints_best")
    found, configs, plan, problem = find_checkpoints(LocalExecutor(), str(tmp_path), ["g/e/000", "g/e/001", "g/e/002"], configs=False)
    assert sorted(found["g/e/000"]) == [
        FoundCheckpoint(str(written), 10, 40, "2026-12-01T10:00:00Z"),
        FoundCheckpoint(str(compact), 20, None, None),                                       # the first iteration it names
    ]
    assert found["g/e/001"] == [FoundCheckpoint(str(other), None, None, None)]
    assert found["g/e/002"] == []
    assert (dict(configs), plan, problem) == ({}, None, "")


def test_configs_and_the_plan_are_read_only_when_asked(tmp_path):
    checkpoint(tmp_path, "g/e/000", "iter_10", {"iteration": 10})
    (tmp_path / "tasks" / "g" / "e" / "000" / "config.yaml").write_text("session_config:\n  rng_seed: 3  # kept\n")
    (tmp_path / "plan.json").write_text(json.dumps({"tasks": [{"name": "g/e/000", "variant": []}]}))
    listed = find_checkpoints(LocalExecutor(), str(tmp_path), ["g/e/000"], configs=True, plan=True)
    assert listed.configs == {"g/e/000": {"session_config": {"rng_seed": 3}}}
    assert listed.configs.texts["g/e/000"].endswith("# kept\n")
    assert listed.plan == {"tasks": [{"name": "g/e/000", "variant": []}]} and listed.plan_problem == ""
    assert [each.iteration for each in listed.checkpoints["g/e/000"]] == [10]


def test_a_plan_that_cannot_be_read_says_why(tmp_path):
    checkpoint(tmp_path, "g/e/000", "iter_10", {"iteration": 10})
    missing = find_checkpoints(LocalExecutor(), str(tmp_path), ["g/e/000"], configs=False, plan=True)
    assert missing.plan is None and "No such file or directory" in missing.plan_problem
    (tmp_path / "plan.json").write_text("[1, 2]")
    assert find_checkpoints(LocalExecutor(), str(tmp_path), [], configs=False, plan=True).plan_problem == "it is not a plan"


def test_an_experiment_with_many_checkpoints_is_listed_whole(tmp_path):
    for k in range(1, 401):
        checkpoint(tmp_path, "g/e/000", f"iteration_{k:06d}_with_a_long_name_as_some_checkpointers_write", {"iteration": k})
    found = find_checkpoints(LocalExecutor(), str(tmp_path), ["g/e/000"], configs=False).checkpoints
    assert sorted(each.iteration for each in found["g/e/000"]) == list(range(1, 401))
