"""Where the checkpoints a session names are on this machine, no host asked:
what a drawing of the session reads (`launch_checkpoints_here`)."""

import json

import pytest

from naavik.launcher.services.source_mission import launch_checkpoints_here
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.launcher.test_from_mission import SOURCE, hand_made_mission, local_receipt, write_receipt


def text(which=4, experiment="cpu/seeds/000"):
    return f"launch:{SOURCE}/{experiment}@{which}"


def found(tmp_path, receipts, *texts):
    return launch_checkpoints_here({"a": [{"checkpoint": item} for item in texts]}, receipts_dir=receipts,
                                   fetched=tmp_path / "fetched")


def test_a_launch_on_this_machine_is_read_in_its_own_folder(tmp_path):
    folder = tmp_path / "launches" / SOURCE
    earlier = hand_made_mission(folder)
    newer = earlier.parent / "iteration_10"
    newer.mkdir()
    (newer / "manifest.json").write_text(json.dumps({"iteration": 10}))
    (earlier.parent / "iteration_12.tmp").mkdir()                       # still being written
    receipts = local_receipt(tmp_path, folder)

    assert found(tmp_path, receipts, text(4), text("latest"), "runs/a/path") == {
        text(4): {"path": str(earlier)}, text("latest"): {"path": str(newer)}}
    missing = found(tmp_path, receipts, text(6), text(4, "cpu/seeds/001"))
    assert all("no complete checkpoint" in item["problem"] for item in missing.values()) and len(missing) == 2


def test_a_launch_on_another_host_is_read_from_its_fetched_copy_or_left_to_the_launch(tmp_path, fake_cluster, monkeypatch):
    monkeypatch.setenv("FAKE_SSH_DOWN", "1")                            # no host is asked
    receipts = write_receipt(tmp_path / "receipts")
    assert found(tmp_path, receipts, text(4)) == {}
    copy = hand_made_mission(tmp_path / "fetched" / SOURCE)
    assert found(tmp_path, receipts, text(4), text(6)) == {text(4): {"path": str(copy)}}


@pytest.mark.parametrize("name, said", [
    (text(), "no receipt for"),
    ("launch:not/one", "is not a checkpoint reference"),
])
def test_one_that_names_nothing_says_why(tmp_path, name, said):
    assert said in found(tmp_path, tmp_path / "receipts", name)[name]["problem"]
