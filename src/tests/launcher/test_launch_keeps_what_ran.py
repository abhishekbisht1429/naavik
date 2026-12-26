"""A launch keeps in its receipt what tells later what ran: where each value
of its experiments' sessions comes from, with each session file as written,
and (when its code is checked) what the code fills in."""

from __future__ import annotations

import importlib

import pytest
import yaml

from naavik import comparison
from naavik.launcher.compile.compiler import compile_plan
from naavik.launcher.config.schema import parse_profiles
from naavik.launcher.ports.repository import GitRepository
from naavik.launcher.services.origins import EXPERIMENT_ORIGINS, recorded_origins
from naavik.launcher.services.receipt import default_receipts_dir
from tests.data import data_components
from tests.hpc.batch_repo import CLOCK, FakeFacts
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.hpc.test_end_to_end import environment  # noqa: F401 (fixture)
from tests.launcher.test_actions import _launch, host  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401 (fixture)


def test_a_launchs_receipt_keeps_where_its_experiments_values_come_from(host):  # noqa: F811
    result, _ = _launch(host)
    receipt = result.receipt.data

    kept = recorded_origins(receipt)
    names = list(receipt["experiment_sessions"]["changes"])
    assert kept is not None and set(kept.session_files) == set(names) and set(kept.written) == {"configs/train.yaml"}

    launch = receipt["batch_id"]
    configs = comparison.effective_configs([f"experiment:{launch}/{name}" for name in names],
                                           receipts_dir=default_receipts_dir())
    assert all(config.as_written is not None and config.session_file == "configs/train.yaml" and not config.problems
               for config in configs)
    swept = configs[0].origin_of(("resources", "optimizer", "optimizer", "kwargs", "lr"))
    assert (swept.kind, swept.file) == (comparison.VARY, "batch.yaml")
    assert configs[0].origin_of(("session_config", "max_iterations")).kind == comparison.SESSION


def test_the_batchs_own_code_says_what_it_fills_in(tmp_path, here):  # noqa: F811
    from naavik.launcher.services.evaluation import evaluate_batch
    from naavik.launcher.services.receipt import EXPERIMENT_DEFAULTS, recorded_defaults, what_ran
    from naavik.session.config import describe_session_config
    from tests.launcher.test_code_check import project

    importlib.reload(data_components)       # registered again for each test (the suite resets registrations)
    config = {"session_config": {"rng_seed": 1, "sessions_dir": str(tmp_path), "max_iterations": 1,
                                 "components_package": "tests.data.data_components", "show_execution_graph": False},
              "fake_data": {"root": "/d/x", "version": "3"}}
    root = project(tmp_path / "repo", config)
    profile = parse_profiles(yaml.safe_load(here.read_text()), None, "targets.yaml")
    repository = GitRepository(root)

    compiled = compile_plan(
        manifest_path="batch.yaml", repository=repository, profile=profile, facts=FakeFacts(root), clock=CLOCK,
        code_facts=lambda sha, manifest, managed, tasks: evaluate_batch(sha, manifest, managed, tasks, repository, profile))

    assert compiled.code_facts.problems == []
    (name,) = [task.name for task in compiled.plan.tasks]
    said = compiled.code_facts.defaults[name]
    # What the session says is not a default; what it leaves out is.
    assert said["components"]["fake_data"]["version"] == "1" and "root" not in said["components"]["fake_data"]
    assert said["session_config"]["show_execution_graph"] == describe_session_config().optional["show_execution_graph"]

    kept = what_ran(compiled.plan, compiled.manifest, lambda path: repository.read(compiled.plan.sha, path),
                    mission="batch.yaml", defaults=compiled.code_facts.defaults)
    assert recorded_defaults(kept) == {name: said} and EXPERIMENT_DEFAULTS in kept and EXPERIMENT_ORIGINS in kept
