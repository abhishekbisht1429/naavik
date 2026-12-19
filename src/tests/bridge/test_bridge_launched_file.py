"""The file each listed launch was launched from (`Mission.launched_file`)."""

import json
from pathlib import Path

import pytest

pytest.importorskip("fastapi")


def test_each_launch_is_listed_with_the_file_it_was_launched_from(api, bridge_repository, tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    from naavik.launcher.actions.missions import SESSION_LAUNCH_LABEL
    from naavik.launcher.services.receipt import default_receipts_dir

    receipts = Path(default_receipts_dir())
    receipts.mkdir(parents=True)
    manifests = {
        "from-a-mission": "campaigns/vit/missions/sweep.yaml",
        # A session launched as a mission records its file after the command that launched it.
        "from-a-session": SESSION_LAUNCH_LABEL + "campaigns/vit/sessions/small.yaml",
        # A receipt from before receipts recorded their file.
        "from-before": None,
    }
    for batch_id, manifest in manifests.items():
        receipt = {"batch_id": batch_id, "batch_dir": f"/scratch/{batch_id}", "status": "submitted", "staged": True,
                   "nodes": {}, "profile": "cluster", "created": "2026-12-01T09:00:00+00:00", "task_count": 1,
                   "ssh_host": "cluster", "repository": str(bridge_repository)}
        if manifest is not None:
            receipt["manifest"] = manifest
        (receipts / f"{batch_id}.json").write_text(json.dumps(receipt))

    listed = api.get("/api/v1/missions").json()["items"]

    assert {item["mission"]: item["launched_file"] for item in listed} == {
        "from-a-mission": "campaigns/vit/missions/sweep.yaml",
        "from-a-session": "campaigns/vit/sessions/small.yaml",
        "from-before": None,
    }
