"""A session whose settings mix numbers and texts as the keys of one mapping (`{3: a, name: b}`, which YAML reads
with 3 a number): launched, run and recorded, its launch read and its experiments compared, as any other."""

import shutil
import subprocess

import pytest
import yaml

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from naavik.bridge.api import BridgeSettings, create_app
from naavik.bridge.api.auth import new_token  # noqa: E402
from tests.bridge.conftest import PORT  # noqa: E402
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401,E402 (fixture)

STAGES = [{3: "warm", "name": "first"}, {3: "cold", "name": "first"}]
NAMES = ["cpu/seeds/000", "cpu/seeds/001"]


def staged_repository(tmp_path):
    """A project whose mission varies a component's `stages`, a mapping of mixed keys."""
    root = repo(tmp_path, {**session(), "staged": {"stages": STAGES[0]}}, [1])
    with (root / "my_project" / "components.py").open("a") as code:
        code.write("\n\nfrom naavik.components import Resource, resource\n\n\n@resource('staged')\nclass Staged(Resource):\n"
                   "    def __init__(self, config):\n"
                   "        assert set(config['stages']) == {3, 'name'}, config\n\n"
                   "    def setup(self, session):\n        pass\n\n    def teardown(self, session):\n        pass\n")
    mission = yaml.safe_load((root / "batch.yaml").read_text())
    mission["groups"]["cpu"]["experiments"][0]["matrix"] = [{"component": "staged", "path": "stages", "values": STAGES}]
    (root / "batch.yaml").write_text(yaml.safe_dump(mission))
    for command in (["add", "-A"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "stages"]):
        subprocess.run(["git", "-C", str(root), *command], check=True, capture_output=True)
    return root


def test_a_session_of_mixed_keys_is_launched_run_recorded_and_compared(tmp_path, here, capsys, monkeypatch):  # noqa: F811
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    root = staged_repository(tmp_path)
    batch_dir, _ = launch(root, here, capsys)
    wait_for(lambda: all(record(batch_dir, name) for name in NAMES), "both experiments")
    assert [record(batch_dir, name)["exit_status"] for name in NAMES] == [0, 0]
    given = [yaml.safe_load((batch_dir / "tasks" / name / "config.yaml").read_text())["sessions"][0]["staged"]["stages"]
             for name in NAMES]
    assert given == STAGES

    token, mission = new_token(), batch_dir.name
    api = TestClient(create_app(BridgeSettings(repository=root), token=token, port=PORT), base_url=f"http://127.0.0.1:{PORT}")
    api.headers.update({"Authorization": f"Bearer {token}", "Origin": f"http://127.0.0.1:{PORT}"})

    def read(path, **params):
        answer = api.get(f"/api/v1/{path}", params=params)
        assert answer.status_code == 200, (path, answer.text[:600])
        return answer.json()

    read(f"missions/{mission}")
    runs = [run["run_id"] for run in read(f"missions/{mission}/runs")["items"]]
    assert len(runs) == 2
    read(f"missions/{mission}/runs/{runs[0]}")
    (changed,) = read(f"missions/{mission}/runs/{runs[0]}/diff/{runs[1]}")["config"]
    assert changed["key"] == "staged.stages.3" and {changed["left"], changed["right"]} == {"warm", "cold"}
    # The launch's page, and its experiments compared.
    assert len(read("missions/overview", target=[f"launch:{mission}"])["launches"]) == 1
    assert len(read("comparisons/sides", side=[f"{name}=experiment:{mission}/{name}" for name in NAMES])["sides"]) == 2
    assert len(read("comparisons/config", target=[f"launch:{mission}"])["groups"]) == 2
