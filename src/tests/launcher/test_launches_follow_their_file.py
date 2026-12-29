"""Launches follow the file they were made from through the renames and
moves naavik recorded since (`BatchView.file_now`): listed under it, in its
campaign, and selected by its path now."""

from __future__ import annotations

import json
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from naavik.config_files import versions
from naavik.config_files.moves import move_into_campaign, rename_file
from naavik.config_files.new_files import new_campaign
from naavik.config_files.versions import History
from naavik.launcher.services.batches import launched_files, load_receipts, select

SETTINGS = "session_config: {rng_seed: 0, sessions_dir: runs, components_package: p, max_iterations: 1}\n"
MISSION = "jobs:\n  main:\n    recipes:\n      - config_files: [configs/small.yaml]\n"


@pytest.fixture
def repository(tmp_path):
    root = tmp_path / "repository"
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    for name, text in {"configs/small.yaml": SETTINGS, "missions/sweep.yaml": MISSION}.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    return root


@pytest.fixture
def receipts(tmp_path):
    folder = tmp_path / "receipts"
    folder.mkdir()
    return folder


def _launch(receipts: Path, repository: Path, batch_id: str, path: str, *, at: datetime) -> None:
    receipt = {"batch_id": batch_id, "batch_dir": f"/runs/{batch_id}", "status": "submitted", "nodes": {},
               "manifest": path, "repository": str(repository), "created": at.isoformat()}
    (receipts / f"{batch_id}.json").write_text(json.dumps(receipt))


def _now(minutes: int = 0) -> datetime:
    return datetime.now(timezone.utc) + timedelta(minutes=minutes)


def _views(receipts: Path) -> dict:
    return {view.batch_id: view for view in load_receipts(str(receipts))}


def test_launches_made_before_a_rename_are_listed_under_the_renamed_file(repository, receipts):
    _launch(receipts, repository, "sweep-1", "missions/sweep.yaml", at=_now(-10))
    _launch(receipts, repository, "sweep-2", "missions/sweep.yaml", at=_now(-5))

    rename_file(repository, "missions/sweep.yaml", "grid", history=History("editor"))

    views = _views(receipts)
    assert {view.file_now for view in views.values()} == {"missions/grid.yaml"}
    assert views["sweep-1"].launched_file == "missions/sweep.yaml"         # as launched
    assert [(item.path, item.launch_count) for item in launched_files(list(views.values()))] == [
        ("missions/grid.yaml", 2)]
    chosen = select(list(views.values()), launched_file="missions/grid.yaml", repository=repository)
    assert {view.batch_id for view in chosen} == {"sweep-1", "sweep-2"}
    assert select(list(views.values()), launched_file="missions/sweep.yaml", repository=repository) == []


def test_launches_follow_their_file_into_a_campaign_and_through_renames_undone_and_redone(repository, receipts):
    _launch(receipts, repository, "sweep-1", "missions/sweep.yaml", at=_now(-10))
    new_campaign(repository, "vit")
    move_into_campaign(repository, ["missions/sweep.yaml", "configs/small.yaml"], "vit", history=History("campaigns"))
    view = _views(receipts)["sweep-1"]
    assert (view.file_now, view.campaign) == ("campaigns/vit/missions/sweep.yaml", "vit")

    rename_file(repository, "campaigns/vit/missions/sweep.yaml", "grid", history=History("editor"))
    rename_file(repository, "campaigns/vit/missions/grid.yaml", "grid-wide", history=History("editor"))
    assert _views(receipts)["sweep-1"].file_now == "campaigns/vit/missions/grid-wide.yaml"

    versions.undo(repository, versions.MISSION_FILES, "campaigns/vit/missions/grid-wide.yaml")
    assert _views(receipts)["sweep-1"].file_now == "campaigns/vit/missions/grid.yaml"
    versions.redo(repository, versions.MISSION_FILES, "campaigns/vit/missions/grid.yaml")
    assert _views(receipts)["sweep-1"].file_now == "campaigns/vit/missions/grid-wide.yaml"


def test_a_new_file_at_the_old_path_takes_only_the_launches_made_from_it(repository, receipts):
    _launch(receipts, repository, "before", "missions/sweep.yaml", at=_now(-10))
    rename_file(repository, "missions/sweep.yaml", "grid", history=History("editor"))
    (repository / "missions/sweep.yaml").write_text(MISSION)
    _launch(receipts, repository, "after", "missions/sweep.yaml", at=_now(5))

    views = _views(receipts)
    assert (views["before"].file_now, views["after"].file_now) == ("missions/grid.yaml", "missions/sweep.yaml")


def test_where_the_renamed_file_is_not_its_launches_keep_their_path_or_say_it_is_gone(repository, receipts):
    _launch(receipts, repository, "sweep-1", "missions/sweep.yaml", at=_now(-10))
    rename_file(repository, "missions/sweep.yaml", "grid", history=History("editor"))
    # As on a branch where it was never renamed.
    (repository / "missions/grid.yaml").rename(repository / "missions/sweep.yaml")
    assert _views(receipts)["sweep-1"].file_now == "missions/sweep.yaml"

    (repository / "missions/sweep.yaml").unlink()
    view = _views(receipts)["sweep-1"]
    assert view.file_now is None
    assert view.listed_file == "missions/sweep.yaml"       # gone: listed under the path it was launched from
    assert [item.path for item in launched_files([view])] == ["missions/sweep.yaml"]


def test_a_move_recorded_without_history_is_not_followed(repository, receipts):
    _launch(receipts, repository, "sweep-1", "missions/sweep.yaml", at=_now(-10))
    new_campaign(repository, "vit")

    move_into_campaign(repository, ["missions/sweep.yaml", "configs/small.yaml"], "vit", history=None)

    assert versions.moves(repository) == []
    assert _views(receipts)["sweep-1"].file_now is None
