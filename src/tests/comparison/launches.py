"""Launches for the comparison tests: a repository with a mission whose
recipe overrides, sweeps and includes, compiled and launched (submitted to
a fake scheduler), its receipt in `tmp_path/receipts`."""

from __future__ import annotations

import copy
import subprocess
from dataclasses import dataclass
from pathlib import Path

import yaml

from naavik.launcher.services.submit import submit
from tests.hpc.batch_repo import TRAINING_CONFIG, compile_repo, make_repo, manifest
from tests.hpc.fakes import FakeSubmitter
from tests.hpc.services.test_submission import FactsExecutor, FakeStager, LocalFilesystem, profile_for, run


@dataclass
class Launched:
    root: Path
    receipts: Path
    launch: str

    def experiment(self, name: str) -> str:
        return f"experiment:{self.launch}/{name}"


def session(*, flat: bool = False, **session_config) -> dict:
    """The test session: an optimizer, a model, and a dataset from an included file (`configs/data.yaml`);
    `flat`: its optimizer listed at the top level instead of under `resources`."""
    config = copy.deepcopy(TRAINING_CONFIG)
    (entry,) = config["sessions"]
    entry.pop("flowers102")
    entry["includes"] = ["data.yaml"]
    entry["session_config"].update(session_config)
    if flat:
        entry["optimizer"] = entry.pop("resources")["optimizer"]
    return config


DATA = {"flowers102": {"root": "${path:datasets}/flowers", "split": "train"}}


def recipe(name: str = "frozen", **changes) -> dict:
    made = {"name": name,
            "overrides": [{"component": "fine_tuned_model", "path": "frozen", "value": ["module.*"]}],
            "vary": [{"component": "optimizer", "path": "optimizer.kwargs.lr", "values": [0.001, 0.0001]},
                     {"path": "session_config.rng_seed", "values": [41, 42]}]}
    made.update(changes)
    return made


def launched(tmp_path: Path, *recipes: dict, files: dict | None = None, folder: str = "one",
             config: dict | None = None, datasets: str = "/scratch/datasets", root: Path | None = None,
             receipts: Path | None = None, keeps: bool = False, defaults: dict | None = None) -> Launched:
    """A launch of a mission running `recipes` (default: `recipe()`) on `config` (default: `session()`), from a
    new repository (or the one at `root`, its files written and committed), on a host whose named path
    `datasets` is `datasets`; its receipt in `receipts` (default: `tmp_path/receipts`). `keeps`: its receipt
    keeps what ran as a launch made now does (`receipt.what_ran`: where each value comes from; and, with
    `defaults`, what its code filled in, the same for every experiment); else it is as one made before receipts did."""
    data = manifest(environment={})
    data["groups"]["probes"]["experiments"] = list(recipes or (recipe(),))
    files = {"configs/data.yaml": yaml.safe_dump(DATA), **(files or {})}
    if root is None:
        root = make_repo(tmp_path / folder, manifest=data, config=config or session(), requirements=None,
                         extra_files=files)
    else:
        commit(root, {"batch.yaml": yaml.safe_dump(data), "configs/train.yaml": yaml.safe_dump(config or session()),
                      "my_project/__init__.py": "", **files})
    profile = profile_for(tmp_path)
    profile["profiles"]["cluster"]["paths"] = {"datasets": datasets}
    compiled = compile_repo(root, profile_data=profile)
    receipts = receipts or tmp_path / "receipts"
    kept = {}
    if keeps:
        from naavik.launcher.ports.repository import GitRepository
        from naavik.launcher.services.receipt import what_ran

        repository = GitRepository(root)
        kept = what_ran(compiled.plan, compiled.manifest, lambda path: repository.read(compiled.plan.sha, path),
                        mission="batch.yaml",
                        defaults=None if defaults is None else {task.name: defaults for task in compiled.plan.tasks})
    submit(compiled.plan, compiled.manifest.raw, stager=FakeStager(), filesystem=LocalFilesystem(),
           executor=FactsExecutor(compiled.plan), submitter=FakeSubmitter(), receipts_dir=str(receipts),
           receipt_info={"repository": str(root), "manifest": "batch.yaml", **kept})
    return Launched(root, receipts, compiled.plan.batch_id)


def commit(root: Path, files: dict[str, str]) -> None:
    for relative, text in files.items():
        (root / relative).parent.mkdir(parents=True, exist_ok=True)
        (root / relative).write_text(text)
    for argv in (["add", "-A"], ["commit", "-q", "--allow-empty", "-m", "later"]):
        subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", *argv], cwd=root, check=True)


def launched_from_checkpoints(tmp_path: Path) -> Launched:
    """A launch of analyses, one per checkpoint of another mission (`from_mission`, its checkpoints from a fake port)."""
    from naavik.launcher.compile.compiler import compile_plan
    from naavik.launcher.config.schema import parse_profiles
    from naavik.launcher.ports.repository import GitRepository
    from tests.hpc.batch_repo import CLOCK, FakeFacts
    from tests.launcher.test_from_mission import ANALYSIS, Port, mission

    root = make_repo(tmp_path / "analyses", manifest=mission(from_mission={"id": SOURCE, "experiments": ["short/*"]}),
                     extra_files={"configs/analysis.yaml": yaml.safe_dump(ANALYSIS)})
    compiled = compile_plan(manifest_path="batch.yaml", repository=GitRepository(root),
                            profile=parse_profiles(profile_for(tmp_path), None, "profiles.yaml"), facts=FakeFacts(root),
                            clock=CLOCK, checkpoint_facts=Port())
    run(compiled, tmp_path, FakeSubmitter(), receipt_info={"repository": str(root), "manifest": "batch.yaml"})
    return Launched(root, tmp_path / "receipts", compiled.plan.batch_id)


def launched_analysing(tmp_path: Path, trained: Launched, checkpoints: dict[str, int]) -> Launched:
    """A launch of analyses of `trained`'s checkpoints (`checkpoints`: the iteration of each experiment's, by
    its name), from a mission file of the same repository (`analysis.yaml`)."""
    from naavik.launcher.compile.compiler import compile_plan
    from naavik.launcher.config.schema import parse_profiles
    from naavik.launcher.ports.repository import GitRepository
    from naavik.launcher.services.source_mission import SourceCheckpoint
    from tests.hpc.batch_repo import CLOCK, REQUIREMENTS, FakeFacts
    from tests.launcher.test_from_mission import ANALYSIS, Port, mission

    commit(trained.root, {"analysis.yaml": yaml.safe_dump(mission(from_mission={"id": trained.launch})),
                          "configs/analysis.yaml": yaml.safe_dump(ANALYSIS), "requirements/hpc.txt": REQUIREMENTS})
    found = {name: (SourceCheckpoint(f"/m/{trained.launch}/tasks/{name}/sessions/s/checkpoints/{iteration}", iteration),)
             for name, iteration in checkpoints.items()}
    compiled = compile_plan(manifest_path="analysis.yaml", repository=GitRepository(trained.root),
                            profile=parse_profiles(profile_for(tmp_path), None, "profiles.yaml"),
                            facts=FakeFacts(trained.root), clock=CLOCK, checkpoint_facts=Port(found))
    submit(compiled.plan, compiled.manifest.raw, stager=FakeStager(), filesystem=LocalFilesystem(),
           executor=FactsExecutor(compiled.plan), submitter=FakeSubmitter(), receipts_dir=str(trained.receipts),
           receipt_info={"repository": str(trained.root), "manifest": "analysis.yaml"})
    return Launched(trained.root, trained.receipts, compiled.plan.batch_id)


#: The mission `launched_from_checkpoints` takes its checkpoints from.
SOURCE = "arch-20261118T090000Z-9e04101571a2"
