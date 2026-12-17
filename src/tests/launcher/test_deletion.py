"""Deleting files and launches, kept in the version history: a deletion is
listed nowhere but among the deletions, blocked by what depends on it, and
restored as a whole, byte for byte."""

from __future__ import annotations

import json
import os
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from naavik.config_files import versions
from naavik.config_files.graph import read_config_file_graph
from naavik.config_files.moves import rename_file
from naavik.config_files.new_files import new_campaign
from naavik.config_files.versions import History, HistoryUnavailable
from naavik.launcher.actions.annotations import annotate, annotated, target_of
from naavik.launcher.actions.deletion import (
    RUNNING,
    DeletionTargets,
    bring_back_as_launched,
    delete,
    deleted_file_text,
    deletion_named,
    deletions,
    plan_deletion,
    plan_restore,
    record_file_now,
    restore,
)
from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
from naavik.launcher.errors import NotFound, PlanError
from naavik.launcher.services.batches import load_receipts
from naavik.launcher.services.mission_lock import MissionLock, mission_files_dir

SETTINGS = "session_config: {rng_seed: 0, sessions_dir: runs, components_package: p, max_iterations: 1}\n"
MISSION = "jobs:\n  main:\n    recipes:\n      - config_file: configs/small.yaml\n"
SWEEP_1 = "sweep-20261217T000001Z-000000000001"
PROBE = "probe-20261217T000002Z-000000000002"


@pytest.fixture
def repository(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    root = tmp_path / "repository"
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    files = {"configs/small.yaml": "includes: [optimizer.yaml]\n" + SETTINGS, "configs/optimizer.yaml": "lr: 0.1\n",
             "missions/sweep.yaml": MISSION}
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    return root


@pytest.fixture
def receipts(tmp_path):
    folder = tmp_path / "records" / "submissions"
    folder.mkdir(parents=True)
    return folder


@pytest.fixture
def marks(tmp_path):
    return tmp_path / "annotations"


def _launch(receipts: Path, repository: Path, batch_id: str, path: str, *, minutes_ago: int = 5,
            analyses: tuple[str, ...] = (), status: str = "submitted", sha: str | None = None) -> Path:
    created = datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)
    receipt = {"batch_id": batch_id, "batch_dir": f"/runs/{batch_id}", "status": status, "nodes": {},
               "created": created.isoformat(), "manifest": path, "repository": str(repository),
               "source_missions": list(analyses), "profile": "gpu-box", **({"sha": sha} if sha else {})}
    receipt_path = receipts / f"{batch_id}.json"
    receipt_path.write_text(json.dumps(receipt, indent=1))
    own = mission_files_dir(receipt_path)
    own.mkdir(parents=True, exist_ok=True)
    (own / "states.jsonl").write_text(f'{{"launch": "{batch_id}"}}\n')
    return receipt_path


def _snapshot(paths: list[Path]) -> dict[Path, bytes | None]:
    return {path: path.read_bytes() if path.is_file() else None for path in paths}


def _listed(receipts: Path) -> list[str]:
    return [view.batch_id for view in load_receipts(str(receipts))]


# -- deleting --------------------------------------------------------------------------------------------------


def test_a_mission_and_its_launches_are_deleted_as_one_and_restored_byte_for_byte(repository, receipts, marks):
    receipt = _launch(receipts, repository, SWEEP_1, "missions/sweep.yaml")
    annotate(target_of(mission=SWEEP_1), "star", directory=marks)
    annotate(target_of(mission=SWEEP_1, experiment="run/000"), "note", "lr too high", directory=marks)
    kept = [repository / "missions/sweep.yaml", receipt, mission_files_dir(receipt) / "states.jsonl"]
    before = _snapshot(kept)

    plan = plan_deletion(repository, DeletionTargets(files=("missions/sweep.yaml",)), receipts_dir=str(receipts))
    assert (plan.files, plan.launches, plan.blocked_by, plan.deletable) == (("missions/sweep.yaml",), (SWEEP_1,), (),
                                                                            True)
    assert [(item.launch, item.host) for item in plan.kept] == [(SWEEP_1, "gpu-box")]

    deletion = delete(repository, DeletionTargets(files=("missions/sweep.yaml",)), receipts_dir=str(receipts),
                      annotations_dir=marks)

    assert all(data is None for data in _snapshot(kept).values())
    assert not (repository / "missions").exists() and not mission_files_dir(receipt).exists()
    assert _listed(receipts) == [] and annotated(directory=marks) == []
    assert read_config_file_graph(repository, REPOSITORY_KINDS).file("missions/sweep.yaml") is None
    assert [item.id for item in deletions(repository, receipts_dir=str(receipts))] == [deletion.id]
    assert [(item.path, item.back) for item in deletion.files] == [("missions/sweep.yaml", False)]
    assert [(item.launch, item.back) for item in deletion.launches] == [(SWEEP_1, False)]
    assert deletion.gone and deletion.summary == "delete missions/sweep.yaml, 1 launch"
    assert deleted_file_text(repository, deletion.id, "missions/sweep.yaml") == MISSION.encode()

    restored = restore(repository, deletion.id, receipts_dir=str(receipts), annotations_dir=marks)

    assert _snapshot(kept) == before
    assert _listed(receipts) == [SWEEP_1]
    assert [(item.target, item.starred, item.note) for item in annotated(directory=marks)] == [
        ({"mission": SWEEP_1}, True, None), ({"mission": SWEEP_1, "experiment": "run/000"}, False, "lr too high")]
    assert not restored.gone and restored.restored is not None


def test_a_file_never_recorded_is_kept_by_its_deletion(repository, receipts):
    deletion = delete(repository, DeletionTargets(files=("configs/small.yaml", "configs/optimizer.yaml",
                                                         "missions/sweep.yaml")), receipts_dir=str(receipts))
    assert deleted_file_text(repository, deletion.id, "configs/optimizer.yaml") == b"lr: 0.1\n"
    assert {item.history for item in deletion.files} == {versions.SESSION_CONFIGS, versions.MISSION_FILES}

    restore(repository, deletion.id, receipts_dir=str(receipts))

    assert (repository / "configs/optimizer.yaml").read_text() == "lr: 0.1\n"
    assert (repository / "missions/sweep.yaml").read_text() == MISSION


def test_what_depends_on_a_file_or_launch_blocks_its_deletion_and_nothing_is_removed(repository, receipts):
    _launch(receipts, repository, SWEEP_1, "missions/sweep.yaml", minutes_ago=10)
    _launch(receipts, repository, PROBE, "missions/sweep.yaml", analyses=(SWEEP_1,))

    used = plan_deletion(repository, DeletionTargets(files=("configs/optimizer.yaml",)), receipts_dir=str(receipts))
    analysed = plan_deletion(repository, DeletionTargets(launches=(SWEEP_1,)), receipts_dir=str(receipts))

    assert [(item.kind, item.name, item.reason, item.of) for item in used.blocked_by] == [
        ("file", "configs/small.yaml", "includes", "configs/optimizer.yaml")]
    assert [(item.kind, item.name, item.reason, item.of) for item in analysed.blocked_by] == [
        ("launch", PROBE, "analyses", SWEEP_1)]
    assert not used.deletable and not analysed.deletable
    with pytest.raises(PlanError, match="configs/small.yaml includes configs/optimizer.yaml"):
        delete(repository, DeletionTargets(files=("configs/optimizer.yaml",)), receipts_dir=str(receipts))
    assert (repository / "configs/optimizer.yaml").exists() and sorted(_listed(receipts)) == [PROBE, SWEEP_1]
    together = plan_deletion(repository, DeletionTargets(launches=(SWEEP_1, PROBE)), receipts_dir=str(receipts))
    assert together.deletable


def test_a_launch_still_running_blocks_its_deletion(repository, receipts):
    receipt = _launch(receipts, repository, SWEEP_1, "missions/sweep.yaml", status="submitting")
    with MissionLock(receipt, operation="launch"):
        plan = plan_deletion(repository, DeletionTargets(launches=(SWEEP_1,)), receipts_dir=str(receipts))
    assert [(item.name, item.reason) for item in plan.blocked_by] == [(SWEEP_1, RUNNING)]


def test_a_launch_not_seen_to_end_is_deleted_with_a_warning(repository, receipts):
    _launch(receipts, repository, SWEEP_1, "missions/sweep.yaml", status="submitting")
    plan = plan_deletion(repository, DeletionTargets(launches=(SWEEP_1,)), receipts_dir=str(receipts))
    assert plan.deletable and plan.warnings == (
        f"{SWEEP_1} was not seen to end here: if it still runs on its host, it runs on (cancel it first to stop it)",)


@pytest.mark.parametrize("targets, message", [
    (DeletionTargets(files=("naavik-project.yaml",)), "naavik-project.yaml is no config file"),
    (DeletionTargets(files=("configs/gone.yaml",)), "configs/gone.yaml is no config file"),
    (DeletionTargets(launches=("nowhere-1",)), "there is no launch nowhere-1 of this repository"),
    (DeletionTargets(campaigns=("vit",)), "there is no campaign vit"),
])
def test_what_cannot_be_deleted_says_why(repository, receipts, targets, message):
    plan = plan_deletion(repository, targets, receipts_dir=str(receipts))
    assert not plan.deletable and any(message in problem.message for problem in plan.problems)


def test_a_deletion_is_refused_before_anything_is_removed_when_the_history_cannot_record(repository, receipts,
                                                                                          monkeypatch, tmp_path):
    receipt = _launch(receipts, repository, SWEEP_1, "missions/sweep.yaml")
    blocked = tmp_path / "not-a-folder"
    blocked.write_text("")
    monkeypatch.setenv("XDG_STATE_HOME", str(blocked))

    with pytest.raises(HistoryUnavailable):
        delete(repository, DeletionTargets(files=("missions/sweep.yaml",)), receipts_dir=str(receipts))

    assert (repository / "missions/sweep.yaml").read_text() == MISSION
    assert receipt.exists() and (mission_files_dir(receipt) / "states.jsonl").exists()


def test_launches_are_put_back_when_their_files_cannot_be_deleted(repository, receipts, marks):
    receipt = _launch(receipts, repository, SWEEP_1, "missions/sweep.yaml")
    annotate(target_of(mission=SWEEP_1), "tag", "baseline", directory=marks)
    before = _snapshot([receipt, mission_files_dir(receipt) / "states.jsonl"])
    asked: list[str] = []

    def may_write(path: str) -> None:            # allowed when planned, refused when the files are removed
        asked.append(path)
        if len(asked) > 1:
            raise PlanError(["read only"])

    with pytest.raises(PlanError, match="read only"):
        delete(repository, DeletionTargets(files=("missions/sweep.yaml",)), receipts_dir=str(receipts),
               may_write=may_write, annotations_dir=marks)

    assert _snapshot([receipt, mission_files_dir(receipt) / "states.jsonl"]) == before
    assert (repository / "missions/sweep.yaml").read_text() == MISSION
    assert [item.tags for item in annotated(directory=marks)] == [("baseline",)]


def test_a_renamed_missions_earlier_launches_go_with_it(repository, receipts):
    _launch(receipts, repository, SWEEP_1, "missions/sweep.yaml", minutes_ago=10)
    rename_file(repository, "missions/sweep.yaml", "grid", history=History("editor"))

    plan = plan_deletion(repository, DeletionTargets(files=("missions/grid.yaml",)), receipts_dir=str(receipts))

    assert plan.launches == (SWEEP_1,)


def test_a_whole_campaign_is_deleted_and_restored(repository, receipts):
    new_campaign(repository, "vit", "how ViTs scale")
    (repository / "campaigns/vit/sessions").mkdir(parents=True)
    (repository / "campaigns/vit/sessions/tiny.yaml").write_text(SETTINGS)

    deletion = delete(repository, DeletionTargets(campaigns=("vit",)), receipts_dir=str(receipts))

    assert not (repository / "campaigns").exists()
    assert sorted(item.path for item in deletion.files) == ["campaigns/vit/campaign.yaml",
                                                             "campaigns/vit/sessions/tiny.yaml"]
    restore(repository, deletion.id, receipts_dir=str(receipts))
    assert (repository / "campaigns/vit/sessions/tiny.yaml").read_text() == SETTINGS
    assert "how ViTs scale" in (repository / "campaigns/vit/campaign.yaml").read_text()


# -- restoring -------------------------------------------------------------------------------------------------


def test_a_restore_is_refused_when_a_file_is_at_its_path_and_writes_nothing(repository, receipts):
    receipt = _launch(receipts, repository, SWEEP_1, "missions/sweep.yaml")
    deletion = delete(repository, DeletionTargets(files=("missions/sweep.yaml",)), receipts_dir=str(receipts))
    (repository / "missions").mkdir()
    (repository / "missions/sweep.yaml").write_text("jobs: {}\n")

    plan = plan_restore(repository, deletion.id, receipts_dir=str(receipts))
    assert not plan.restorable and "missions/sweep.yaml is a file again" in plan.problems[0].message
    with pytest.raises(PlanError, match="is a file again"):
        restore(repository, deletion.id, receipts_dir=str(receipts))
    assert (repository / "missions/sweep.yaml").read_text() == "jobs: {}\n" and not receipt.exists()


def test_a_restored_file_can_be_undone_from_its_history(repository, receipts):
    deletion = delete(repository, DeletionTargets(files=("configs/small.yaml", "missions/sweep.yaml")),
                      receipts_dir=str(receipts))
    restore(repository, deletion.id, receipts_dir=str(receipts))

    versions.undo(repository, versions.SESSION_CONFIGS, "configs/small.yaml")

    assert not (repository / "configs/small.yaml").exists()
    again = deletion_named(repository, deletion.id, receipts_dir=str(receipts))
    assert [(item.path, item.back) for item in again.files] == [("configs/small.yaml", False),
                                                                 ("missions/sweep.yaml", True)]


def test_deletions_are_listed_newest_first_and_an_unknown_one_is_refused(repository, receipts):
    first = delete(repository, DeletionTargets(files=("missions/sweep.yaml",)), receipts_dir=str(receipts))
    second = delete(repository, DeletionTargets(files=("configs/small.yaml",)), receipts_dir=str(receipts))
    assert [item.id for item in deletions(repository, receipts_dir=str(receipts))][:2] in (
        [second.id, first.id], [first.id, second.id])
    assert deletions(repository, receipts_dir=str(receipts))[0].time >= first.time
    with pytest.raises(NotFound, match="there is no deletion nope"):
        deletion_named(repository, "nope", receipts_dir=str(receipts))


# -- a launch's file gone some other way -----------------------------------------------------------------------


def _commit(repository: Path) -> str:
    environment = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
                   "GIT_COMMITTER_EMAIL": "t@t"}
    subprocess.run(["git", "-C", str(repository), "add", "-A"], check=True, env=environment)
    subprocess.run(["git", "-C", str(repository), "commit", "-q", "-m", "files"], check=True, env=environment)
    return subprocess.run(["git", "-C", str(repository), "rev-parse", "HEAD"], check=True, capture_output=True,
                          text=True, env=environment).stdout.strip()


def test_a_gone_file_is_brought_back_as_its_launch_ran_it(repository, receipts):
    _launch(receipts, repository, SWEEP_1, "missions/sweep.yaml", sha=_commit(repository))
    os.remove(repository / "missions/sweep.yaml")

    path = bring_back_as_launched(repository, SWEEP_1, receipts_dir=str(receipts), history=History("launch page"))

    assert path == "missions/sweep.yaml" and (repository / path).read_text() == MISSION
    with pytest.raises(PlanError, match="missions/sweep.yaml is a file"):
        bring_back_as_launched(repository, SWEEP_1, receipts_dir=str(receipts))


def test_a_file_renamed_outside_naavik_is_followed_once_told(repository, receipts):
    _launch(receipts, repository, SWEEP_1, "missions/sweep.yaml", minutes_ago=10)
    os.rename(repository / "missions/sweep.yaml", repository / "missions/grid.yaml")
    assert load_receipts(str(receipts))[0].file_now is None

    record_file_now(repository, "missions/sweep.yaml", "missions/grid.yaml", history=History("launch page"))

    assert load_receipts(str(receipts))[0].file_now == "missions/grid.yaml"
    with pytest.raises(PlanError, match="missions/nope.yaml is no config file"):
        record_file_now(repository, "missions/sweep.yaml", "missions/nope.yaml", history=History("launch page"))
