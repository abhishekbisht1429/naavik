"""`naavik checkpoints MISSION`: every complete checkpoint of a mission's
experiments, from their manifests (no tensor read), with what each
experiment varied; read where the mission ran, or from its fetched copy."""

from __future__ import annotations

import json

from tests.launcher.test_from_mission import SOURCE, hand_made_mission, local_receipt
from naavik.cli import main as naavik_cli


def written(checkpoint_dir, iteration, total, at):
    (checkpoint_dir / "manifest.json").write_text(json.dumps(
        {"iteration": iteration, "total_iterations": total, "created_at": at}))


def test_a_missions_checkpoints_are_listed_where_it_ran(tmp_path, capsys):
    mission_dir = tmp_path / "missions" / SOURCE
    latest = hand_made_mission(mission_dir)
    written(latest, 4, 8, "2026-11-29T10:00:00+00:00")
    earlier = latest.parent / "iteration_2"
    earlier.mkdir()
    written(earlier, 2, 8, "2026-11-29T09:00:00+00:00")
    (latest.parent / "iteration_6.tmp").mkdir()                    # still being written: not listed
    receipts = local_receipt(tmp_path, mission_dir)

    assert naavik_cli(["checkpoints", SOURCE, "--receipts", str(receipts), "--json"]) == 0
    listed = json.loads(capsys.readouterr().out)
    assert listed["mission"] == SOURCE and "read-only" in listed["where"]
    (experiment,) = listed["experiments"]
    assert experiment["experiment"] == "cpu/seeds/000"
    assert experiment["variant"] == [{"address": {"path": ["session_config", "rng_seed"]}, "value": 41}]
    assert [(item["iteration"], item["total_iterations"], item["created_at"], item["path"])
            for item in experiment["checkpoints"]] == [
        (2, 8, "2026-11-29T09:00:00+00:00", str(earlier)), (4, 8, "2026-11-29T10:00:00+00:00", str(latest))]

    assert naavik_cli(["checkpoints", SOURCE, "--receipts", str(receipts)]) == 0
    text = capsys.readouterr().out
    assert "cpu/seeds/000  (session_config.rng_seed=41): 2 checkpoints" in text
    assert f"  4/8  2026-11-29T10:00:00+00:00  {latest}" in text


def test_only_the_experiments_asked_for_and_a_manifest_without_the_newer_fields(tmp_path, capsys):
    mission_dir = tmp_path / "missions" / SOURCE
    hand_made_mission(mission_dir)                                 # {"iteration": 4} only
    receipts = local_receipt(tmp_path, mission_dir)
    assert naavik_cli(["checkpoints", SOURCE, "--receipts", str(receipts), "--json"]) == 0
    (experiment,) = json.loads(capsys.readouterr().out)["experiments"]
    assert [(item["iteration"], item["total_iterations"], item["created_at"])
            for item in experiment["checkpoints"]] == [(4, None, None)]
    assert naavik_cli(["checkpoints", SOURCE, "--receipts", str(receipts), "--json",
                       "--experiment", "other/*"]) == 0
    assert json.loads(capsys.readouterr().out)["experiments"] == []


def test_a_fetched_copy_is_read_without_asking_its_host(tmp_path, capsys, monkeypatch):
    copy = tmp_path / "hpc-results" / SOURCE
    checkpoint_dir = hand_made_mission(copy)
    monkeypatch.chdir(tmp_path)
    assert naavik_cli(["checkpoints", SOURCE, "--fetched-copy", "--json"]) == 0
    listed = json.loads(capsys.readouterr().out)
    assert listed["where"] == f"from its fetched copy {copy}"
    assert listed["experiments"][0]["checkpoints"][0]["path"] == str(checkpoint_dir)
    assert naavik_cli(["checkpoints", "no-such-mission", "--fetched-copy", str(tmp_path / "elsewhere")]) != 0
    assert "has no fetched copy here" in capsys.readouterr().err
