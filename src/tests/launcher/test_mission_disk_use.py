"""`naavik disk-use MISSION`: how much disk a mission takes on its host,
its directory and each experiment's, read there with one `du`."""

import json
import shutil

from naavik.cli import main as naavik_cli
from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401 (fixture)

NAMES = ["cpu/seeds/000", "cpu/seeds/001"]


def test_a_missions_disk_use_is_its_directory_and_each_experiments_largest_first(tmp_path, here, capsys):
    batch_dir, receipt = launch(repo(tmp_path, session(), [1, 2]), here, capsys)
    mission = receipt["batch_id"]
    wait_for(lambda: all((record(batch_dir, name) or {}).get("finished") for name in NAMES), "both records")
    (batch_dir / "tasks" / NAMES[1] / "large.bin").write_bytes(b"\1" * 4 * 1024 * 1024)

    capsys.readouterr()
    assert naavik_cli(["disk-use", mission, "--json"]) == 0
    found = json.loads(capsys.readouterr().out)
    assert (found["mission"], found["batch_dir"], found["problem"]) == (mission, str(batch_dir), None)
    assert [item["experiment"] for item in found["experiments"]] == [NAMES[1], NAMES[0]]
    assert found["experiments"][0]["kib"] >= 4096
    assert found["kib"] >= sum(item["kib"] for item in found["experiments"])

    capsys.readouterr()
    assert naavik_cli(["disk-use", mission]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert lines[0].startswith(f"{mission}: ") and "MiB" in lines[1] and lines[1].endswith(NAMES[1])

    shutil.rmtree(batch_dir)
    capsys.readouterr()
    assert naavik_cli(["disk-use", mission]) == 1
    assert "is not on" in capsys.readouterr().err
