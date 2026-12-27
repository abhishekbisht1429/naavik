"""A launch deleted is gone from every page that lists its mission's launches."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from tests.bridge.test_bridge_deletions import api, repository  # noqa: F401 (fixtures)

FILE = "missions/sweep.yaml"
FIRST, SECOND = "sweep-20261217T000001Z-000000000001", "sweep-20261218T000001Z-000000000002"


def launched(repository: Path, launch: str) -> Path:
    from naavik.launcher.services.receipt import default_receipts_dir

    receipts = Path(default_receipts_dir())
    receipts.mkdir(parents=True, exist_ok=True)
    receipt = receipts / f"{launch}.json"
    receipt.write_text(json.dumps({
        "batch_id": launch, "batch_dir": f"/scratch/{launch}", "status": "submitted", "nodes": {},
        "created": f"2026-12-{launch[12:14]}T09:00:00+00:00", "manifest": FILE, "repository": str(repository),
        "profile": "gpu-box"}))
    return receipt


def test_a_deleted_launch_is_on_no_page_of_its_mission(api, repository):
    for launch in (FIRST, SECOND):
        launched(repository, launch)

    def listings() -> dict[str, str]:
        """What lists the mission's launches: the launches of its file, its overview, and Home's graph."""
        asked = {"missions": ("/api/v1/missions", {"launched_file": FILE}),
                 "overview": ("/api/v1/missions/overview", {"file": FILE}),
                 "graph": ("/api/v1/graphs/file-and-launch", {})}
        answers = {name: api.get(path, params=params) for name, (path, params) in asked.items()}
        assert all(answer.status_code == 200 for answer in answers.values()), {n: a.text for n, a in answers.items()}
        return {name: answer.text for name, answer in answers.items()}

    def launches_counted() -> int:
        (file,) = api.get("/api/v1/launched-files").json()["items"]
        return file["launch_count"]

    assert all(FIRST in text and SECOND in text for text in listings().values()) and launches_counted() == 2
    made = api.post("/api/v1/deletions", json={"files": [], "launches": [FIRST], "campaigns": []})
    assert made.status_code == 201, made.text
    after = listings()
    assert {name: FIRST in text for name, text in after.items()} == dict.fromkeys(after, False)
    assert all(SECOND in text for text in after.values()) and launches_counted() == 1
