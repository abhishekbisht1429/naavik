"""`naavik failures MISSION`: a mission's failed experiments grouped by how
they failed (the last line of the exception each record holds, with
numbers, paths and hex ids masked; without one, by state), read from the
mission's status on a host on this machine."""

from __future__ import annotations

import json

from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401 (fixture)
from naavik.cli import main as naavik_cli

NAMES = [f"cpu/seeds/{index:03d}" for index in range(4)]


def left_the_queue(mission) -> bool:
    """Every experiment's job element has ended (its wrapper runs on a while
    after the record is written)."""
    from naavik.launcher.actions.hosts import HostSelection
    from naavik.launcher.actions.listing import mission_status
    from naavik.launcher.actions.reporting import OperationReporter

    rows = mission_status(mission, receipts_dir=None, selection=HostSelection(), report=OperationReporter()).rows
    return rows is not None and not any(row.in_queue for row in rows)


def failures(mission, capsys, *options):
    capsys.readouterr()
    assert naavik_cli(["failures", mission, *options]) == 0
    out = capsys.readouterr().out
    return json.loads(out) if "--json" in options else out


def test_experiments_failing_the_same_way_are_one_group(tmp_path, here, capsys):
    config = session()
    config["integration_dataset"] = {"dataset_size": "four"}          # int("four") raises when it starts
    batch_dir, receipt = launch(repo(tmp_path, config, [1, 2]), here, capsys)
    wait_for(lambda: all(record(batch_dir, name) for name in NAMES[:2]), "both records")
    found = failures(receipt["batch_id"], capsys, "--json")
    assert found["problem"] is None
    (group,) = found["groups"]
    assert group["signature"].startswith("ValueError: invalid literal for int()")
    assert [item["experiment"] for item in group["experiments"]] == NAMES[:2]
    assert all("Traceback" in item["error"] and item["state"].startswith("failed") for item in group["experiments"])


def test_numbers_paths_and_ids_are_masked_and_one_without_an_error_is_grouped_by_its_state(tmp_path, here, capsys):
    batch_dir, receipt = launch(repo(tmp_path, session(), [1, 2, 3, 4]), here, capsys)
    wait_for(lambda: all(record(batch_dir, name) for name in NAMES), "the records")
    mission = receipt["batch_id"]
    wait_for(lambda: left_the_queue(mission), "the jobs to leave the queue")
    assert failures(mission, capsys).strip() == f"{mission}: no experiment failed"

    for name, size, path in ((NAMES[0], "2.00", "/scratch/a/model.pt"), (NAMES[1], "3.50", "/scratch/b/model.pt")):
        written = batch_dir / "tasks" / name / "record.json"
        failed = {**json.loads(written.read_text()), "exit_status": 1, "error": (
            "Traceback (most recent call last):\n  File \"x.py\", line 7, in <module>\n"
            f"RuntimeError: CUDA out of memory. Tried to allocate {size} GiB writing {path} (run 0123abcd{size[0]}f)\n")}
        written.write_text(json.dumps(failed))
    killed = batch_dir / "tasks" / NAMES[2] / "record.json"            # as the kernel's OOM killer leaves it
    killed.write_text(json.dumps({**json.loads(killed.read_text()), "exit_status": 137, "error": None}))
    (batch_dir / "tasks" / NAMES[3] / "record.json").unlink()           # a wrapper killed before writing it

    found = failures(mission, capsys, "--json")
    assert [(group["signature"], [item["experiment"] for item in group["experiments"]]) for group in found["groups"]] == [
        ("RuntimeError: CUDA out of memory. Tried to allocate <n> GiB writing <path> (run <hex>)", NAMES[:2]),
        ("failed (exit 137)", [NAMES[2]]), ("ended without a record", [NAMES[3]])]
    (lost,) = found["groups"][1]["experiments"]
    assert lost["error"] is None and lost["attempt"] == 1

    text = failures(mission, capsys)
    assert "2 experiments: RuntimeError: CUDA out of memory." in text
    assert f"1 experiment: failed (exit 137)\n  {NAMES[2]}  failed (exit 137)" in text
