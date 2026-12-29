"""Each launch's receipt records its experiments' resolved sessions, and
gives each back as it was compiled (`receipt.recorded_sessions`)."""

from __future__ import annotations

import dataclasses
import json

import pytest

from naavik.launcher.services.receipt import Receipt, recorded_sessions
from tests.hpc.batch_repo import compile_repo, make_repo, manifest
from tests.hpc.fakes import FakeSubmitter
from tests.hpc.services.test_submission import profile_for, run


@pytest.fixture
def compiled(tmp_path):
    data = manifest(environment={})
    group = next(iter(data["groups"].values()))
    group["experiments"] = [{"name": "seeds", "matrix": [{"path": "session_config.rng_seed", "values": [1, 2, 3]}]}]
    root = make_repo(tmp_path, manifest=data, requirements=None)
    return compile_repo(root, profile_data=profile_for(tmp_path))


def test_a_launch_records_each_experiments_session_once_and_what_varies(compiled, tmp_path):
    plan = compiled.plan
    run(compiled, tmp_path, FakeSubmitter())
    receipt = json.loads((tmp_path / "receipts" / f"{plan.batch_id}.json").read_text())

    sessions = recorded_sessions(receipt)
    assert list(sessions) == [task.name for task in plan.tasks]
    for task in plan.tasks:
        (compiled_session,) = task.config["sessions"]
        # Each as it was compiled, but for the folder the launcher gives its sessions: not a setting of it.
        assert "sessions_dir" not in sessions[task.name]["session_config"]
        settings = {key: value for key, value in compiled_session["session_config"].items() if key != "sessions_dir"}
        assert sessions[task.name] == {**compiled_session, "session_config": settings}
    # The session is written once; each experiment adds only what it changes.
    recorded = receipt["experiment_sessions"]
    assert recorded["base"] == sessions[plan.tasks[0].name]
    assert [changes for changes in recorded["changes"].values()] == [
        [],
        [{"path": ["session_config", "rng_seed"], "value": 2}],
        [{"path": ["session_config", "rng_seed"], "value": 3}],
    ]


def test_every_kind_of_change_is_read_back_as_it_was(compiled, tmp_path):
    first, *_ = compiled.plan.tasks
    (session,) = first.config["sessions"]
    base = {**session, "flags": {"on": 1, "rate": 1, "gone": "x"}, "items": [{"name": "a", "lr": 0.1}], "sizes": [1, 2],
            "only_here": {"a": 1}}
    other = {**session, "flags": {"on": True, "rate": 1.0, "new": None}, "items": [{"name": "a", "lr": 0.2}], "sizes": [1, 2, 3]}
    tasks = (dataclasses.replace(first, config={"sessions": [base]}),
             dataclasses.replace(first, number=1, config={"sessions": [other]}))
    without_folder = {key: value for key, value in session["session_config"].items() if key != "sessions_dir"}
    base, other = ({**item, "session_config": without_folder} for item in (base, other))
    plan = dataclasses.replace(compiled.plan, tasks=tasks)

    receipt = Receipt.create(str(tmp_path / "receipts"), plan)
    read = recorded_sessions(json.loads(open(receipt.path).read()))

    assert read == {tasks[0].name: base, tasks[1].name: other}
    # 1 is not True, nor 1.0: each keeps its type.
    assert [type(read[tasks[1].name]["flags"][key]) for key in ("on", "rate")] == [bool, float]


def test_a_plan_without_experiments_records_no_sessions(compiled, tmp_path):
    plan = dataclasses.replace(compiled.plan, tasks=())
    receipt = Receipt.create(str(tmp_path / "receipts"), plan)
    assert recorded_sessions(receipt.data) is None
