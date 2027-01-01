"""The pure compiler: manifest + profile + dialect + repository snapshot +
local facts + clock -> `ExecutionPlan`.

Every offline check (building block B8) happens here; problems are collected
and raised together as one `PlanError`.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping

import dataclasses
import json
import posixpath
import re
import shlex
import tomllib
from datetime import datetime, timezone
from dataclasses import dataclass, field
from typing import Any

import yaml
from packaging.utils import canonicalize_name

from naavik.config_files import (
    SESSIONS_KEY,
    ConfigFileError,
    RepositoryFiles,
    UnfilledPathError,
    check_no_interpolation,
    fill_paths,
    load_session,
    path_placeholders,
    read_yaml,
    shared_settings_problem,
)
from naavik.launcher import (
    CHOOSE_CHECKPOINT_AT_START,
    CHOSEN_AT_START,
    EXECUTION_PROTOCOL_VERSION,
    framework,
    task_module,
)
from naavik.config_files import address as addresses
from naavik.config_files.interpolation import dataset_name, dataset_references, fill_dataset_paths
from naavik.data import DataRequirement
from naavik.launcher.compile import data as data_module
from naavik.launcher.compile.data import LocalFacts
from naavik.launcher.errors import HpcError, Item, Location, Problem, ProblemKind, Problems
from naavik.launcher.names import hash_bytes, hash_value
from naavik.launcher.compile.plan import (
    Artifact,
    ExecutionContext,
    ExecutionPlan,
    JobNode,
    Task,
)
from naavik.launcher.config.python_rules import (
    interpreter_expectation,
    parse_requires_python,
)
from naavik.launcher.ports.repository import RepositoryReader, Snapshot
from naavik.launcher.config.generated_requirements import COMMAND, PYPROJECT, out_of_date
from naavik.launcher.config.selection_rules import EVERY_COMBINATION, SelectionRules, combinations
from naavik.launcher.config.requirements import (
    Requirements,
    RequirementsError,
    parse_requirements,
)
from naavik.launcher.config.names import mission_file_from_earlier
from naavik.launcher.config.torch_builds import TORCH_BUILD, TORCH_BUILDS, pins_problem
from naavik.launcher.config.schema import (
    WHOLE_POOL,
    CodeSource,
    CheckpointRule,
    CodeToRun,
    DatasetDownload,
    DatasetPreparation,
    MissionFile,
    PROJECT_FILE,
    PreparationRecipe,
    Profile,
    code_source,
    declared_code,
    parse_mission_file,
    parse_project,
    with_project,
)
from naavik.launcher.ports.shell import exec_script
from naavik.launcher.scheduler import get_scheduler
from naavik.launcher.config.topology import check_topology, ddp_notes, gpus_needed, parse_engine_options

UNSET_VARIABLES = ("WORLD_SIZE", "MASTER_ADDR", "MASTER_PORT")
SET_VARIABLES = (("PYTHONNOUSERSITE", "1"),)
#: The framework's distribution name (its earlier one is read too:
#: `naavik.distribution`).
FRAMEWORK_DISTRIBUTION = "naavik"


@dataclasses.dataclass(frozen=True)
class Compiled:
    plan: ExecutionPlan
    manifest: MissionFile
    suggestions: list[dict]
    #: What the batch's own code said about its tasks; None: not asked.
    code_facts: "CodeFacts | None" = None
    #: Earlier names the mission and project files were written with
    #: (`file: old -> new`), for one warning.
    renamed: tuple[str, ...] = ()
    #: The working tree taken as a commit; None: HEAD runs.
    snapshot: Snapshot | None = None
    #: How the code is taken, and who says so.
    code: CodeSource | None = None
    data_migration: dict | None = None


@dataclass(frozen=True)
class TaskRequirement:
    """Data one component of one task declares (`naavik.data`)."""

    session: int
    component: str
    #: The component class, dotted.
    class_path: str
    #: `DataRequirement.as_json()`.
    requirement: dict
    #: The value of the requirement's config field, as the config has it.
    path: str
    location: str


@dataclass(frozen=True)
class TaskDistribution:
    """An optional Python distribution one component of one task needs
    (`Component.optional_distributions`)."""

    session: int
    component: str
    #: As a requirements file pins it.
    name: str
    #: naavik's extra that brings it.
    extra: str


@dataclass
class CodeFacts:
    """The answer of the `code_facts` port of `compile_plan`."""

    problems: list[str] = field(default_factory=list)
    #: Printed once by the caller; not part of the plan.
    notes: list[str] = field(default_factory=list)
    #: Task name -> its data requirements.
    requirements: dict[str, tuple[TaskRequirement, ...]] = field(default_factory=dict)
    #: Task name -> the optional distributions its components need.
    distributions: dict[str, tuple[TaskDistribution, ...]] = field(default_factory=dict)
    #: Task name -> what its code fills in where its session says nothing (`launcher.evaluate`:
    #: `{"session_config": {...}, "components": {implementation: {...}}}`); a task whose code did not say: left out.
    defaults: dict[str, dict] = field(default_factory=dict)


@dataclass(frozen=True)
class Selection:
    """Part of a mission file: whole jobs, and `JOB/RECIPE`s."""

    jobs: tuple[str, ...] = ()
    recipes: tuple[str, ...] = ()

    def __bool__(self) -> bool:
        return bool(self.jobs or self.recipes)

    def as_json(self) -> dict:
        return {key: list(value) for key, value in
                (("jobs", self.jobs), ("recipes", self.recipes)) if value}


def _select(manifest: MissionFile, selection: Selection | None, problems: Problems) -> MissionFile:
    """The mission file with only the chosen jobs and recipes (experiment
    names and numbers stay as the whole mission file makes them)."""
    import dataclasses as _dataclasses

    if not selection:
        return manifest
    groups = {group.name: group for group in manifest.groups}
    for name in selection.jobs:
        if name not in groups:
            problems.add(f"--job {name}: the mission file has no such job "
                         f"(it has: {', '.join(groups)})")
    chosen: dict[str, set[str] | None] = {name: None for name in selection.jobs if name in groups}
    for item in selection.recipes:
        group, slash, recipe = item.partition("/")
        if not slash or not recipe:
            problems.add(f"--recipe {item}: name it JOB/RECIPE")
            continue
        if group not in groups:
            problems.add(f"--recipe {item}: the mission file has no job '{group}' "
                         f"(it has: {', '.join(groups)})")
            continue
        names = [e.name for e in groups[group].experiments]
        if recipe not in names:
            problems.add(f"--recipe {item}: job '{group}' has no recipe "
                         f"'{recipe}' (it has: {', '.join(names)})")
            continue
        if chosen.get(group, set()) is not None:            # not already the whole job
            chosen.setdefault(group, set()).add(recipe)
    kept = []
    for group in manifest.groups:
        if group.name not in chosen:
            continue
        wanted = chosen[group.name]
        experiments = tuple(e for e in group.experiments if wanted is None or e.name in wanted)
        kept.append(_dataclasses.replace(group, experiments=experiments))
    return _dataclasses.replace(manifest, groups=tuple(kept))


@dataclass(frozen=True)
class SourceCheckpoint:
    """One complete checkpoint of another mission's experiment."""

    #: Where the task reads it: on the host this mission runs on (its
    #: checkpoint copy there when `copied_from` says where it is).
    path: str
    iteration: int
    #: The iterations its run was resolved to (its manifest's); None when the manifest does not say.
    total_iterations: int | None = None
    #: Set on a checkpoint held on another host: {host: that host
    #: (`Target.as_json()`), checkpoint: its path there}; `path` is then its
    #: checkpoint copy, made when this mission is launched.
    copied_from: Mapping[str, Any] | None = None


@dataclass(frozen=True)
class HeldOn:
    """Where a source mission's checkpoints are when that is not the host
    this mission runs on: each one chosen is copied to the host this
    mission runs on when it is launched (a checkpoint copy,
    `compile.data.plan_checkpoint_copy`)."""

    #: That host (`Target.as_json()`): how it is reached.
    host: Mapping[str, str]
    #: That host as messages name it (its name in the hosts file, as the
    #: mission's receipt has it).
    name: str
    #: The mission's folder on that host.
    mission_dir: str
    #: The mission's fetched copy on this machine (as `naavik fetch` makes
    #: it), which each copy passes through (for a mission on this machine:
    #: which is the copy); None when `host` is this machine: each is copied
    #: from where it is.
    fetched_copy: str | None


@dataclass(frozen=True)
class CheckpointChosenAtStart:
    """A checkpoint of a mission this one runs after (`after`): it does not
    exist yet, so the task chooses it when it starts, once that mission has
    succeeded: the experiment's newest complete checkpoint, or the one at
    `iteration`."""

    #: The source mission's folder on the host (where the task looks).
    mission_dir: str
    iteration: int | None = None


@dataclass
class SourceMission:
    """The answer of the `checkpoint_facts` port of `compile_plan`: a
    mission's experiments, each with its complete checkpoints."""

    #: Experiment name -> its complete checkpoints (any order), in the
    #: mission's own order of experiments.
    experiments: dict[str, tuple[SourceCheckpoint, ...]] = field(default_factory=dict)
    #: Problems reading it (no receipt, unreachable host...): they stop the compile.
    problems: list[str] = field(default_factory=list)
    #: Where it was read, for the note: "on workstation", "from a fetched copy".
    where: str = ""
    #: Experiment name -> its varied values, as its plan has them
    #: ([{address, value}]), so summaries compare what trained each checkpoint.
    variants: dict[str, tuple[dict, ...]] = field(default_factory=dict)
    #: Its folder on the host this mission runs on; None when it is read
    #: elsewhere (a fetched copy, or another host: `held_on`).
    mission_dir: str | None = None
    #: Where its checkpoints are when that is another host than the one this
    #: mission runs on (each chosen one is copied); None: they are read
    #: where this mission runs.
    held_on: HeldOn | None = None
    #: Why it was read from its fetched copy alone (`where`) and not where it
    #: ran ("it could not be read on host 'cluster' (...)"); empty: it was
    #: read where it ran. A checkpoint missing then may only be missing here.
    not_read_where_it_ran: str = ""

    @property
    def only_here(self) -> str:
        """What a problem with a checkpoint it lacks adds when it was read
        from its fetched copy alone: where it was listed, and why."""
        if not self.not_read_where_it_ran:
            return ""
        return (f"; its checkpoints were listed {self.where} alone, since {self.not_read_where_it_ran}: "
                "one not fetched there may still be where it ran")


#: `checkpoint_facts(mission_id)`: another mission's complete checkpoints,
#: asked once per mission a recipe's `from_mission` names.
CheckpointFactsPort = Callable[[str], SourceMission]


#: `code_facts(sha, manifest, managed, tasks)`, tasks being (name, config) in
#: order: the batch's own code asked about its expanded task configs (as the
#: manifest makes them, before data paths are rewritten for the target).
CodeFactsPort = Callable[[str, MissionFile, bool, list[tuple[str, dict]]], CodeFacts]
#: `fetch_data_here(sha, manifest, tasks, facts)`: the same tasks, and what
#: `code_facts` answered.
FetchDataPort = Callable[[str, MissionFile, list[tuple[str, dict]], CodeFacts], None]


def _load_yaml(data: bytes, source: str, problems: Problems, *, as_session_file: bool = False) -> Any:
    """`as_session_file`: read as session files are (`3e-4` is a float), for
    the mission file, whose overrides hold session values."""
    try:
        if as_session_file:
            return read_yaml(data)
        return yaml.safe_load(data)
    except yaml.YAMLError as error:
        problems.add(f"{source} is not valid YAML ({error})")
        return None


def repository_problem(repository: RepositoryReader, code: CodeSource) -> str | None:
    """Why a mission cannot run the repository as it is now: uncommitted
    changes, unless the working tree runs."""
    if code.mode == "snapshot" or repository.is_clean():
        return None
    return ("the repository has uncommitted changes or untracked files; "
            "commit or ignore them (missions run an exact commit), or launch the working tree: "
            "--code-from working_tree (code_to_run says what runs without it)")


def _on_disk(repository: RepositoryReader, path: str) -> str:
    """Said after a file is missing from the commit that runs: that it is
    there on disk, when it is."""
    if repository.read_working_tree(path) is None:
        return ""
    return "; it is on disk, but not in that commit (not committed, or ignored by git)"


def declared_on_disk(repository: RepositoryReader, manifest_path: str,
                     manifest_data: bytes | None = None) -> CodeToRun | None:
    """The `code_to_run` the mission file and its project file declare, as
    they are on disk (`manifest_data`: a mission given as data). It decides
    which commit is made or taken, so it cannot be read from that commit."""
    data = manifest_data if manifest_data is not None else repository.read_working_tree(manifest_path)
    mission = _tolerant(data, lambda raw: mission_file_from_earlier(raw, manifest_path)[0])
    path = mission.get("project_file") if isinstance(mission, Mapping) else None
    project = _tolerant(repository.read_working_tree(path), lambda raw: raw) if isinstance(path, str) and path else None
    return declared_code(mission, project)


def _tolerant(data: bytes | None, read) -> Any:
    """`data` as YAML through `read`; None when it is not YAML (compiling
    the file says so)."""
    if data is None:
        return None
    try:
        return read(yaml.safe_load(data))
    except (yaml.YAMLError, UnicodeDecodeError):
        return None


def compile_plan(
        *,
        manifest_path: str,
        repository: RepositoryReader,
        profile: Profile,
        facts: LocalFacts,
        clock: datetime,
        fresh_env: bool = False,
        manifest_data: bytes | None = None,
        code_facts: CodeFactsPort | None = None,
        fetch_data_here: FetchDataPort | None = None,
        selection: Selection | None = None,
        checkpoint_facts: CheckpointFactsPort | None = None,
        preview: bool = False,
        whole_gpu_pool: bool = False,
        preview_data_migration: bool = False,
) -> Compiled:
    """`manifest_data`: a manifest given as data rather than read from the
    repository (`naavik run` builds one); `manifest_path` then only names
    it in messages, and everything else is still read at the batch's
    commit. `code_facts`: asked once the tasks are expanded (problems it
    reports stop the compile there); None: not asked. `fetch_data_here`:
    gets the data the host has copied from this machine onto it, asked once
    nothing is known to be wrong (None: it must be here). `selection`: only
    these groups and experiments become tasks (None: all).
    `checkpoint_facts`: lists the checkpoints of the missions recipes take
    theirs from (`from_mission`); needed only when one does. `preview`:
    what only a launch needs is not checked (`repository_problem`; the
    caller says it, as `actions.missions.preview_mission` does).
    `whole_gpu_pool`: each experiment gets every GPU of the builtin host's
    pool (a session launched directly), whatever its job says."""
    problems = Problems()

    # The batch runs one exact tree: HEAD (which must then be clean), or the
    # working tree made into a commit on HEAD (snapshot).
    declared = declared_on_disk(repository, manifest_path, manifest_data)
    code = code_source(profile, declared)
    snapshot = None
    if code.mode == "snapshot":
        try:
            snapshot = repository.snapshot(code.limit)
        except HpcError as error:
            problems.add(str(error))
            problems.raise_if_any()
        head = snapshot.sha
    else:
        if not preview and (problem := repository_problem(repository, code)):
            problems.add(problem)
        head = repository.resolve("HEAD")
    head_bytes = manifest_data if manifest_data is not None else repository.read(head, manifest_path)
    if head_bytes is None:
        problems.add(f"{manifest_path} is not committed")
        problems.raise_if_any()
    raw_manifest = _load_yaml(head_bytes, manifest_path, problems, as_session_file=True)
    problems.raise_if_any()
    # Earlier names become current ones first: the project file is named by
    # `project_file` (earlier: `project`).
    raw_manifest, renamed, renaming_problems = mission_file_from_earlier(raw_manifest, manifest_path)
    for problem in renaming_problems:
        problems.add(problem)
    problems.raise_if_any()
    renamed = [f"{manifest_path}: {item}" for item in renamed]
    # A project file the mission file names adds the keys a project's
    # missions share; read at the same commit as the mission file.
    project_path = project_bytes = None
    data_sources_file = manifest_path
    recipes: Mapping[str, PreparationRecipe] = {}
    if isinstance(raw_manifest, Mapping) and raw_manifest.get("project_file") is not None:
        project_path = raw_manifest["project_file"]
        if not isinstance(project_path, str) or not project_path:
            problems.add(f"{manifest_path}.project_file must be a path in the repository")
        else:
            project_bytes = repository.read(head, project_path)
            if project_bytes is None:
                problems.add(f"project file '{project_path}' does not exist at {head[:12]} "
                             f"(named by {manifest_path}.project_file){_on_disk(repository, project_path)}")
        problems.raise_if_any()
        project_raw = _load_yaml(project_bytes, project_path, problems)
        problems.raise_if_any()
        project = parse_project(project_raw, project_path)
        if "data_sources" in project.mission_file_keys:
            data_sources_file = project_path
        recipes = project.dataset_preparations
        renamed += [f"{project_path}: {item}" for item in project.renamed]
        raw_manifest = with_project(raw_manifest, project, manifest_path, project_path)
    manifest = parse_mission_file(raw_manifest, manifest_path)
    early_notes: list[str] = list(manifest.advice)
    if whole_gpu_pool:
        manifest = dataclasses.replace(manifest, groups=with_whole_pool(manifest.groups))

    # Before any `--code-from`: what is declared must be what the commit that
    # runs declares, so a change of it is never half used. (A preview's
    # commit is not the one a launch would run while files are uncommitted.)
    if manifest.code_to_run != declared and not (preview and snapshot is None):
        problems.add(
            f"code_to_run is {_code_written(declared)} on disk, but {_code_written(manifest.code_to_run)} in "
            f"the commit that would run ({head[:12]}); commit the change (or undo it) and launch again")
    if profile.host_worktree is not None and declared is not None and declared.mode != profile.host_worktree:
        early_notes.append(f"host '{profile.name}' says run_code_from: {_written(profile.host_worktree)}, an "
                           f"earlier key that is not used: code_to_run says {declared.written}")
    if manifest.code_to_run is not None and manifest.code_to_run.mode != code.mode:
        # The command chose the other way of taking the code: that one has its defaults.
        manifest = dataclasses.replace(manifest, source_ref="HEAD", source_strategy="bundle", source_url=None)
    if manifest.code_to_run is None and snapshot is not None:
        if manifest.source_ref != "HEAD":
            problems.add(f"code_transfer.commit '{manifest.source_ref}' cannot be used with "
                         "the working tree (it is taken on HEAD)")
        if manifest.source_strategy == "fetch":
            problems.add("code_transfer.method 'git_clone' cannot stage a working tree (it "
                         "exists only in this repository); use 'git_bundle'")
    if snapshot is not None:
        sha = head
    else:
        sha = repository.resolve(manifest.source_ref)
    if manifest_data is None and sha != head and repository.read(sha, manifest_path) != head_bytes:
        problems.add(
            f"{manifest_path} differs between HEAD and code_transfer.commit "
            f"'{manifest.source_ref}'; check out that ref first"
        )
    if project_path and sha != head and repository.read(sha, project_path) != project_bytes:
        problems.add(
            f"{project_path} differs between HEAD and code_transfer.commit "
            f"'{manifest.source_ref}'; check out that ref first"
        )

    dialect = get_scheduler(profile.scheduler).dialect(profile.scheduler_settings)
    for problem in dialect.check_profile():
        problems.add(problem)

    # Each session config once: `base.config_file`, and every recipe's own
    # (`config_file`, or each of its `config_files`). path -> (its session,
    # the earlier form's other top-level keys); `earlier_form`: notes for the
    # files written as `sessions: [entry]`.
    earlier_form: list[str] = []
    configs = {manifest.training_config: _training_config(
        manifest.training_config, repository, sha, problems, earlier_form)}
    for group in manifest.groups:
        for experiment in group.experiments:
            recipe = f"jobs.{group.name}.recipes[{experiment.name}]"
            named = ([(experiment.config, f"{recipe}.config_file")] if experiment.config is not None
                     else [(path, f"{recipe}.config_files[{index}]")
                           for index, path in enumerate(experiment.configs)])
            for path, where in named:
                if path not in configs:
                    configs[path] = _training_config(path, repository, sha, problems,
                                                     earlier_form, where=where)

    def files_of(experiment) -> tuple[str, ...]:
        """A recipe's session config files: its `config_files`, its
        `config_file`, or `base.config_file`."""
        return experiment.configs or (experiment.config or manifest.training_config,)

    # Only now: what is recorded (config files) is the whole manifest's, so
    # the parts of one manifest launched apart compare as one batch.
    manifest = _select(manifest, selection, problems)
    problems.raise_if_any()

    for path in manifest.code_paths:
        if not repository.exists(sha, path):
            problems.add(f"code.python_paths: '{path}' does not exist at {sha[:12]}")
        elif not repository.is_directory(sha, path):
            problems.add(f"code.python_paths: '{path}' is a file at {sha[:12]}; code.python_paths are "
                         "directories put on PYTHONPATH")
    problems.raise_if_any()

    # Environment, Python, code layout ------------------------------------
    managed = profile.env.existing is None
    requires_python, problem = _requires_python(repository, sha)
    notes: list[str] = [snapshot.note()] if snapshot is not None and snapshot.snapshot else []
    notes += early_notes
    if problem:
        problems.add(problem)
    if requires_python is None and not problem:
        notes.append("pyproject.toml declares no requires-python; the interpreter version is not checked against it")
    notes += earlier_form
    limited = sorted({key for group in manifest.groups if group.resources is not None
                      for key in ("cpus", "memory") if getattr(group.resources, key) is not None})
    if dialect.name == "host" and limited:
        notes.append(f"host '{profile.name}' (builtin scheduler) does not limit "
                     f"{' or '.join(limited)}: the values are recorded, not enforced")
    if manifest.session_index_given:
        notes.append("base.session_index is no longer needed: a config file is one "
                     "session; remove it")
    requirements = _requirements(manifest, repository, sha, managed, profile, problems, notes)
    conda_packages = _conda_packages(manifest, profile, managed, problems, notes)
    requirements_file = manifest.requirements_file(profile.env.torch_build)
    if not managed and (requirements_file or manifest.python_pin):
        notes.append(f"host '{profile.name}' uses an existing environment: python_packages is checked, "
                     "and nothing of it is installed")
    expectation, python_problems = interpreter_expectation(
        profile.env, manifest.python_pin, requires_python, managed,
    )
    for problem in python_problems:
        problems.add(problem)
    framework_expectation = _framework_expectation(manifest, requirements, managed, problems)

    clock = clock.astimezone(timezone.utc)
    batch_id = f"{manifest.name}-{clock:%Y%m%dT%H%M%SZ}-{sha[:12]}"
    batch_dir = f"{profile.roots['batches']}/{batch_id}"
    source_dir = f"{batch_dir}/source"

    if profile.env.conda_run and profile.env.existing is None and profile.env.backend != "conda":
        problems.add(
            "python_environment.activate_with_conda_run needs a conda environment "
            "(python_environment.conda, or existing pointing to one); with a "
            "venv it would have no effect"
        )
    environment, setup_context = _environment(
        manifest, profile, requirements, requirements_file, expectation, batch_id, batch_dir, fresh_env,
        conda_packages,
    )
    timeout, option_problems = parse_engine_options(manifest.engine_options)
    for problem in option_problems:
        problems.add(problem)

    # Tasks ------------------------------------------------------------------
    # Source mission -> (where its checkpoints are, the copies of those chosen).
    checkpoint_copies: dict[str, tuple[HeldOn, list[Artifact]]] = {}

    def copied(mission, held_on, experiment, checkpoint):
        artifact = data_module.plan_checkpoint_copy(mission, experiment, checkpoint.iteration, checkpoint.path,
                                                    held_on, profile)
        checkpoint_copies.setdefault(mission, (held_on, []))[1].append(artifact)
        return dataclasses.replace(checkpoint, path=artifact.location,
                                   copied_from=artifact.details[data_module.COPIED_FROM])

    if checkpoint_facts is not None:
        checkpoint_facts = _listed_once(checkpoint_facts)
    chosen = _choose_checkpoints(manifest, checkpoint_facts, problems, notes, copied)
    problems.raise_if_any()
    named_uploads: dict[str, Artifact | None] = {}
    missing_copies = {}
    # Each experiment's checkpoints named by reference (`launch:<id>/<experiment>@<iteration>`), by task name.
    taken: dict[str, list[dict]] = {}
    tasks_raw = _expand(manifest, lambda path: configs[path][0], dialect, problems,
                        _host_paths_filler(profile, facts, problems, named_uploads, missing_copies), chosen, files_of,
                        _reference_resolver(manifest, checkpoint_facts, problems, notes, copied), taken)
    problems.raise_if_any()
    for mission, (held_on, made) in checkpoint_copies.items():
        count = len({artifact.location for artifact in made})
        if profile.local:
            notes.append(f"the {count} chosen checkpoint(s) of {mission} are fetched from host '{held_on.name}' "
                         f"into its fetched copy {held_on.fetched_copy} when it is launched, which is then read")
            continue
        via = "from this machine" if held_on.fetched_copy is None else f"from host '{held_on.name}' through this machine"
        notes.append(f"the {count} chosen checkpoint(s) of {mission} are copied to "
                     f"host '{profile.name}' {via} when it is launched, unless the host has them already "
                     f"(in {profile.roots['checkpoint_copies']})")
    notes.extend(dict.fromkeys(note for _, _, _, _, session, *_ in tasks_raw for note in ddp_notes(session)))

    facts_found = None
    if code_facts is not None:
        checked = [
            (name, _experiment_config(
                _with_sessions_dir(session, f"{batch_dir}/tasks/{name}/sessions"),
                configs[path][1]))
            for name, path, session in (
                (f"{group.name}/{experiment.name}/{number:03d}", path, session)
                for group, experiment, number, _, session, _, _, path, _ in tasks_raw)]
        facts_found = code_facts(sha, manifest, bool(environment["managed"]), checked)
        for problem in facts_found.problems:
            problems.add(problem)
        _check_distributions(facts_found.distributions, environment, requirements, conda_packages,
                             requirements_file, profile, problems, notes)
        problems.raise_if_any()

    sessions = [session for _, _, _, _, session, *_ in tasks_raw]
    # As written: with the path placeholders still in them.
    written = [raw[-1] for raw in tasks_raw]

    def placed_by_host(index, address):
        return bool(path_placeholders(addresses.read(written[index], address)))

    sources = data_module.parse_sources(manifest.data_sources, problems, profile, notes)
    for source in sources:
        for session in written:
            if dataset := dataset_name(addresses.read(session, source.address)):
                problems.add(f"data source '{source.name}': {source.address.describe()} also references "
                             f"hosts.{profile.name}.datasets.{dataset}; remove the legacy data source",
                             kind=ProblemKind.CONFLICT)
                break
    problems.raise_if_any()

    if missing_copies:
        from naavik.launcher.compile.workstation_data import WorkstationDownloadsRequired

        pending_downloads = _missing_workstation_downloads(tasks_raw, profile, facts_found, missing_copies, problems)
        problems.raise_if_any()
        if not preview:
            raise WorkstationDownloadsRequired(pending_downloads, sha, manifest, repository, profile)

    def code_identity(inputs, *, where="prepare inputs"):
        if not inputs:
            return {"sha": sha}
        identity = {}
        for path in inputs:
            object_id = repository.object_id(sha, path)
            if object_id is None:
                problems.add(f"{where}: '{path}' does not exist at {sha[:12]}")
            identity[path] = object_id
        return identity

    data = data_module.compile_sources(
        sources, sessions, profile, facts, environment.get("key"), code_identity, problems, placed_by_host,
    )
    copies = [artifact for artifact in named_uploads.values() if artifact is not None]
    for artifact in copies:
        data_module.record_upload(data, artifact, problems)
    for artifact in (artifact for _, made in checkpoint_copies.values() for artifact in made):
        data_module.record_upload(data, artifact, problems)
    downloads: dict[str, data_module.PlannedDownload] = {}
    legacy_facts, preparations = _compile_named_datasets(tasks_raw, profile, facts_found, data, copies,
                                                         downloads, problems, missing_copies)
    if preparations and project_path is None:
        problems.add(f"{manifest_path}.project_file is required for named prepare_on_host recipes")
        problems.raise_if_any()
    prepared_paths = data_module.record_named_preparations(
        preparations, profile, recipes, project_path or PROJECT_FILE,
        environment.get("key"), code_identity, data, problems,
    )
    per_task = _data_requirements(tasks_raw, profile, legacy_facts, problems)
    if per_task is not None:
        data_module.refuse_copies_placed_by_host(per_task, profile, problems, placed_by_host)
        problems.raise_if_any()
        if fetch_data_here is not None and any(per_task):
            fetch_data_here(sha, manifest, checked, legacy_facts)
        data_module.compile_requirements(per_task, sessions, sources, profile, facts, problems, data,
                                         placed_by_host, downloads)
    data_module.record_downloads(downloads, sources, data)
    data_module.refuse_named_destination_conflicts(data.artifacts, (
        *(("upload", artifact.location) for artifact in copies),
        *(("prepare", location) for location, download in downloads.items() if download.named),
        *(("prepare", location) for location in prepared_paths),
    ), problems)
    # A path the host gives is no path of this machine to suggest.
    suggestions = data_module.suggest_sources(written, sources, facts, [
        addresses.parse_address(experiment.from_mission.into, "")[0]
        if experiment.from_mission is not None else None
        for _, experiment, *_ in tasks_raw])
    if suggestions:
        notes.append(
            f"{len(suggestions)} absolute local path(s) in the experiment configs are "
            "not data sources; `validate --suggest-data` prints entries for them"
        )
    problems.raise_if_any()

    tasks: list[Task] = []
    task_sessions: list[dict] = []
    seen_hashes: dict[str, str] = {}
    for index, (group, experiment, number, array_index, session, variant, source, config_file,
                _) in enumerate(tasks_raw):
        for target, path in data.rewrites.get(index, {}).items():
            session = addresses.write(session, target, path)
        name = f"{group.name}/{experiment.name}/{number:03d}"
        identity_hash = hash_value(session)
        if identity_hash in seen_hashes:
            problems.add(
                f"experiments {seen_hashes[identity_hash]} and {name} resolve to the same config"
            )
        seen_hashes[identity_hash] = name
        session = _with_sessions_dir(session, f"{batch_dir}/tasks/{name}/sessions")
        config = _experiment_config(session, configs[config_file][1])
        tasks.append(Task(
            group.name, experiment.name, number, array_index, tuple(variant),
            config, hash_value(config),
            config_file,
            source,
            checkpoints=tuple(taken.get(name, ())),
        ))
        task_sessions.append(session)
    problems.raise_if_any()
    tasks = with_fixed_settings(tasks, task_sessions)

    # Job graph and scripts -----------------------------------------------
    task_context = _context("task", environment, source_dir, manifest, profile)
    prepare_context = _context("prepare", environment, source_dir, manifest, profile)
    plan_file = f"{batch_dir}/plan.json"
    nodes: list[JobNode] = []
    if environment["managed"]:
        nodes.append(JobNode(
            id="setup", kind="setup", location=profile.setup_location,
            depends_on=(), context=setup_context, artifact="environment",
            resources=profile.setup_resources if profile.setup_location == "job" else None,
        ))
    setup_dep = ("setup",) if environment["managed"] else ()
    for step in data.prepare_nodes:
        nodes.append(JobNode(
            id=step.id, kind="prepare", location=step.runs_on,
            depends_on=setup_dep, context=prepare_context,
            resources=step.resources, artifact=step.artifact.key,
        ))
    for group in manifest.groups:
        if group.resources is not None and group.resources.gpus == WHOLE_POOL:
            group = dataclasses.replace(group, resources=dataclasses.replace(
                group.resources, min_gpus=max((gpus_needed(raw[4]) for raw in tasks_raw if raw[0].name == group.name),
                                              default=0)))
        indices = {i for i, raw in enumerate(tasks_raw) if raw[0].name == group.name}
        prepares = tuple(
            node_id for node_id, users in sorted(data.users.items()) if users & indices
        )
        nodes.append(JobNode(
            id=f"group-{group.name}", kind="task_set", location="job",
            depends_on=setup_dep + prepares, context=task_context,
            resources=group.resources, group=group.name,
            task_count=len(indices), max_parallel=group.max_parallel,
            stop_grace_seconds=group.stop_grace_seconds,
        ))

    for node in nodes:
        if node.kind != "task_set" and node.resources is not None:
            where = (f"python_environment.{profile.env.backend}.build_on.compute_node" if node.kind == "setup"
                     else f"data preparation step {node.id}")
            for problem in dialect.check_resources(node.resources, where):
                problems.add(problem, kind=ProblemKind.LAUNCH_SETTING)

    rendered = []
    for node in nodes:
        if node.kind == "task_set":
            command = [
                node.context.interpreter, "-m", task_module(EXECUTION_PROTOCOL_VERSION),
                "--config", "{config}", "--record", "{record}",
                "--plan", plan_file, *manifest.engine_options,
            ]
            lead = dialect.signal_lead(timeout, node.stop_grace_seconds)
            # Without a walltime (builtin hosts) nothing is stopped early.
            if (node.resources.walltime_seconds is not None
                    and lead >= node.resources.walltime_seconds):
                problems.add(
                    f"job '{node.group}': the shutdown signal lead ({lead}s "
                    "= process_timeout_on_join + stop_grace_period) is not shorter "
                    f"than the walltime ({node.resources.walltime})", kind=ProblemKind.LAUNCH_SETTING
                )
        elif node.kind == "prepare":
            command = [
                node.context.interpreter, "-m", task_module(EXECUTION_PROTOCOL_VERSION),
                "--prepare", node.id, "--plan", plan_file,
            ]
            lead = None
        else:
            command = [node.context.interpreter, f"{batch_dir}/bootstrap.py", "--plan", plan_file]
            lead = None
        script = dialect.render(node, batch_id, batch_dir, command, lead)
        rendered.append(dataclasses.replace(node, script=script))
    problems.raise_if_any()

    if environment["managed"]:
        environment["preflight_script"] = exec_script(task_context)
        if profile.env.bootstrap_python and any(node.kind == "prepare" and node.location == "login"
                                                for node in nodes):
            environment["login_supervisor_python"] = profile.env.bootstrap_python
    components_packages = sorted({
        task.config["sessions"][0]["session_config"]["components_package"]
        for task in tasks
    })
    artifacts = list(data.artifacts)
    if environment["managed"]:
        artifacts.insert(0, Artifact(
            "environment", "environment", environment["key"],
            environment["location"], "key-derived",
            {"backend": profile.env.backend, "requirements": requirements.key()},
        ))
    plan = ExecutionPlan(
        protocol_version=EXECUTION_PROTOCOL_VERSION,
        batch_id=batch_id,
        batch_dir=batch_dir,
        sha=sha,
        # With a project file, both files make the manifest.
        manifest_hash=hash_bytes(head_bytes + (b"\0" + project_bytes if project_bytes else b"")),
        profile=profile.name,
        scheduler=dialect.name,
        code_mode=manifest.code_framework,
        tasks=tuple(tasks),
        artifacts=tuple(artifacts),
        nodes=tuple(rendered),
        environment=environment,
        preflight={
            "protocol_version": EXECUTION_PROTOCOL_VERSION,
            "interpreter": expectation.as_json(),
            "framework": framework_expectation,
            "components_packages": components_packages,
            "cluster_paths": sorted({*data.cluster_paths, *(
                profile.paths[item.name] for item in path_placeholders(written))}),
            "requires_python": str(requires_python) if requires_python else None,
            # What the host's task entry point must be able to do for this plan.
            **({"capabilities": [CHOOSE_CHECKPOINT_AT_START]}
               if any(task.source and CHOSEN_AT_START in task.source for task in tasks) else {}),
        },
        engine_options=manifest.engine_options,
        scheduler_settings=_settings_json(profile.scheduler_settings),
        notes=tuple(notes),
        base_sha=snapshot.base if snapshot is not None and snapshot.snapshot else None,
        description=manifest.description,
        selection=selection.as_json() if selection else None,
    )
    from naavik.launcher.compile.data_migration import preview as migration_preview

    migration = migration_preview(data.legacy, profile, recipes, data_sources_file) if preview_data_migration else None
    return Compiled(plan, manifest, suggestions, facts_found, tuple(renamed), snapshot, code, migration)


# Helpers -----------------------------------------------------------------------


def _experiment_config(session: dict, rest: dict) -> dict:
    """An experiment's config file as the launcher writes it: the earlier
    form `sessions: [session]`, on purpose. The mission's own framework reads
    it, and that may be a version from before a file was the session itself;
    every version reads this form (the task wrapper silences the warning).
    `rest`: an earlier-form file's other top-level keys, kept as they were."""
    return {**rest, SESSIONS_KEY: [session]}


def _training_config(path, repository, sha, problems, earlier_form, where="base.config_file"):
    """(session, other top-level keys) of the config file at `path` (({}, {})
    when it cannot be used). A file in the earlier `sessions: [entry]` form
    adds a note to `earlier_form`."""
    if repository.read(sha, path) is None:
        problems.add(f"{where} '{path}' does not exist at {sha[:12]}{_on_disk(repository, path)}")
        return {}, {}
    # Includes are read at the same commit: the commit is the whole config.
    try:
        loaded = load_session(
            path,
            reader=RepositoryFiles(lambda included: repository.read(sha, included)),
            allow_path_placeholders=True,
        )
        # Not part of the session: nothing fills these.
        check_no_interpolation(loaded.rest, f"{path}: a key beside '{SESSIONS_KEY}'")
    except ConfigFileError as error:
        problems.add(f"{where} at {sha[:12]}: {error}")
        return {}, {}
    if loaded.wrapped:
        earlier_form.append(loaded.unwrap_advice(path))
    for source in loaded.shared_settings:
        for key in source.keys:
            problems.add(shared_settings_problem(source, key), at=Location(file=source.path, path=(key,)))
    session = loaded.session
    session_config = session.get("session_config")
    if not isinstance(session_config, dict) or not isinstance(
            session_config.get("components_package"), str):
        problems.add(
            "the session needs session_config.components_package "
            "(the package that registers its components)"
            + (f" ({path})" if where != "base.config_file" else "")
        )
    return session, loaded.rest


def _requires_python(repository, sha):
    raw = repository.read(sha, "pyproject.toml")
    if raw is None:
        return None, None
    try:
        project = tomllib.loads(raw.decode()).get("project", {})
    except tomllib.TOMLDecodeError as error:
        return None, f"pyproject.toml cannot be read ({error})"
    return parse_requires_python(project.get("requires-python"))


def _code_written(code: CodeToRun | None) -> str:
    return "not set" if code is None else code.written


def _written(mode: str) -> str:
    return "working_tree" if mode == "snapshot" else "commit"


def _builds(profile) -> str:
    return (f"host '{profile.name}' builds its environment (hosts.yaml: "
            f"hosts.{profile.name}.python_environment.{profile.env.backend})")


def _requirements(manifest, repository, sha, managed, profile, problems, notes) -> Requirements | None:
    if managed and profile.roots["envs"] is None:
        problems.add(f"host '{profile.name}' has no python_environment (hosts.yaml): set existing, venv or "
                     "conda there to launch on it")
        return None
    build = profile.env.torch_build
    file = manifest.requirements_file(build)
    if file is None and build is not None:
        having = ", ".join(sorted(manifest.torch_builds)) or "none"
        problems.add(
            f"host '{profile.name}' needs the torch build {build} (python_environment's {TORCH_BUILD}), and the "
            f"project has no requirements file for it (python_packages.{TORCH_BUILDS}: {having}); "
            f"`{COMMAND} --torch-build {build}` makes it and names it in naavik-project.yaml")
        return None
    if file is None:
        if managed:
            problems.add(
                f"{_builds(profile)}, which needs python_packages.requirements_file and "
                "python_packages.python_version in naavik-project.yaml (or the mission file); set them, or "
                "use an existing environment on the host (python_environment.existing). "
                f"`{COMMAND}` makes the file and names it in naavik-project.yaml"
            )
        return None
    setting = "requirements_file" if build is None else f"{TORCH_BUILDS}.{build}"
    raw = repository.read(sha, file)
    if raw is None:
        remedy = _on_disk(repository, file) or f"; `{COMMAND}` makes it"
        problems.add(f"python_packages.{setting} '{file}' does not exist at {sha[:12]}{remedy}")
        return None
    if reason := out_of_date(raw.decode(), repository.read(sha, PYPROJECT), manifest.python_pin):
        stale = f"{file} is out of date at {sha[:12]}: {reason}; run: {COMMAND}"
        if managed:
            problems.add(stale)
            return None
        notes.append(stale)
    try:
        requirements = parse_requirements(raw.decode(), file)
    except RequirementsError as error:
        for problem in error.problems:
            problems.add(problem)
        return None
    if build is not None and (reason := pins_problem(requirements, build)):
        problems.add(f"{file} (python_packages.{setting}) does not install the torch build {build}: {reason}")
        return None
    return requirements


def _framework_expectation(manifest, requirements, managed, problems) -> dict:
    from naavik.distribution import DESCRIBED, framework_pins

    pins = framework_pins(requirements) if requirements else []
    if manifest.code_framework == "checkout":
        if pins:
            pinned = " and ".join(sorted({pin.name for pin in pins}))
            problems.add(
                "code.framework is 'checkout', so the requirements must not "
                f"contain {pinned} (it comes from the checkout)"
            )
        return {"location": "checkout", "distribution": None}
    if requirements is not None and len({pin.name for pin in pins}) > 1:
        problems.add(
            "the requirements pin both naavik and training-framework: they are the same "
            "framework under its current and earlier name; keep one"
        )
        return {"location": "environment", "distribution": None}
    if requirements is not None and len(pins) != 1:
        problems.add(
            "code.framework is 'dependency', so the requirements must pin "
            f"{DESCRIBED} exactly once"
        )
        return {"location": "environment", "distribution": None}
    version = pins[0].version if pins and managed else None
    return {"location": "environment", "distribution": version}


def _check_distributions(needed: dict[str, tuple[TaskDistribution, ...]], environment, requirements,
                         conda_packages, requirements_file, profile, problems, notes) -> None:
    """Refuse tasks whose components need an optional distribution the
    environment built for them would not install (only its requirements
    file's pins are installed, and its conda packages); an existing
    environment's are not known here, so that is said."""
    by_distribution: dict[TaskDistribution, list[str]] = {}
    for task, found in needed.items():
        for item in found:
            by_distribution.setdefault(dataclasses.replace(item, session=0), []).append(task)
    if not by_distribution:
        return
    installed = {pin.name for pin in requirements.pins} if requirements is not None else set()
    installed |= {_conda_name(spec) for spec in conda_packages}
    for item, tasks in by_distribution.items():
        users = (f"{item.component} of task {tasks[0]}" if len(tasks) == 1
                 else f"{item.component} of {len(tasks)} tasks (first: {tasks[0]})")
        if not environment["managed"]:
            notes.append(f"{users} needs the Python distribution '{item.name}': host '{profile.name}' uses an "
                         "existing environment, which is not checked for it")
        elif requirements is not None and canonicalize_name(item.name) not in installed:
            problems.add(
                f"{users} needs the Python distribution '{item.name}', which the environment built for it "
                f"would not have: requirements file '{requirements_file}' does not pin it. "
                f"Depend on naavik[{item.extra}] in pyproject.toml, then run: {COMMAND}")


def _conda_name(spec: str) -> str:
    """The package a conda spec names (`conda-forge::tensorboard>=2.15`)."""
    name = spec.split("::")[-1].strip()
    return canonicalize_name(re.split(r"[\s=<>!~\[]", name, maxsplit=1)[0])


def _conda_packages(manifest, profile, managed, problems, notes) -> tuple[str, ...]:
    """What a conda environment is created with: the project's (or
    mission's) `python_packages.conda_packages`, else the host's earlier one."""
    wanted = manifest.conda_packages
    if wanted and profile.env.conda_packages:
        problems.add("python_packages.conda_packages and the earlier python_environment.conda_packages of host "
                     f"'{profile.name}' are the same setting; keep python_packages.conda_packages")
    if wanted and not managed:
        notes.append(f"host '{profile.name}' uses an existing environment: python_packages.conda_packages "
                     "are not installed")
    elif wanted and profile.env.backend != "conda":
        problems.add(f"python_packages.conda_packages needs a conda environment, but {_builds(profile)}")
    return wanted or profile.env.conda_packages


def _environment(manifest, profile, requirements, requirements_file, expectation, batch_id, batch_dir, fresh_env,
                 conda_packages):
    env = profile.env
    hooks_setup = tuple(profile.hooks["common"]) + tuple(profile.hooks["setup"])
    if env.existing is not None:
        environment = {
            "managed": False, "key": None, "location": env.existing,
            "interpreter": f"{env.existing}/bin/python",
        }
        return environment, None
    key_parts = {
        "requirements": requirements.normalized() if requirements else None,
        "backend": env.backend,
        "interpreter": expectation.key_part(),
        "hooks": list(hooks_setup),
    }
    if env.backend == "conda":
        key_parts["conda"] = {"packages": list(conda_packages), "python": manifest.python_pin}
    key = hash_value(key_parts)
    name = f"{key}-{batch_id}" if fresh_env else key
    location = f"{profile.roots['envs']}/{name}"
    environment = {
        "managed": True, "key": key, "location": location,
        "interpreter": f"{location}/bin/python", "fresh": fresh_env,
        "backend": env.backend, "python_source": env.python_source,
        "python": manifest.python_pin, "conda_packages": list(conda_packages),
        "requirements": requirements_file,
    }
    if env.torch_build is not None:
        environment[TORCH_BUILD] = env.torch_build
    if env.backend == "conda":      # not in its key: it does not change what is built
        environment["conda_executable"] = env.conda
    bootstrap, resolve_hooks = bootstrap_interpreter(env, manifest.python_pin, batch_dir)
    setup_context = ExecutionContext(
        phase="setup", interpreter=bootstrap, environment=location,
        working_directory=batch_dir, pythonpath=(), set_variables=SET_VARIABLES,
        unset_variables=UNSET_VARIABLES, hooks=hooks_setup + resolve_hooks,
    )
    return environment, setup_context


def _settings_json(settings) -> dict:
    """The scheduler settings as plain data for plan.json (what `resume`
    renders a later attempt with). Settings that are neither a dataclass nor
    a mapping are not recorded; such batches cannot be resumed."""
    if dataclasses.is_dataclass(settings) and not isinstance(settings, type):
        return dataclasses.asdict(settings)
    if isinstance(settings, Mapping):
        return dict(settings)
    return {}


def bootstrap_interpreter(env, pin: str | None, batch_dir: str) -> tuple[str, tuple[str, ...]]:
    """The interpreter the setup node runs the bootstrap with, and the hook
    lines that provide it. Commands are always quoted argument vectors, so an
    interpreter found at run time (`uv`, `conda`) is linked to a fixed path in
    the batch directory by a hook instead of being a shell expression."""
    if env.bootstrap_python:
        return env.bootstrap_python, ()
    if env.python_source == "site":
        return "python3", ()
    link = f"{batch_dir}/nodes/setup/python"
    folder = link.rsplit("/", 1)[0]
    if env.python_source == "uv":
        tool, what = "uv", f"uv could not provide Python {pin}"
        find = [f"uv python install {shlex.quote(pin)}", f"uv python find {shlex.quote(pin)}"]
    else:
        tool, what = env.conda, f"{env.conda} could not say which Python its base environment has"
        find = [f"{shlex.quote(tool)} run -n base python -c 'import sys; print(sys.executable)'"]
    unfound = _setup_failed(folder, f"{what}; its output is in this log")
    return link, (
        f"mkdir -p {shlex.quote(folder)}",
        f"command -v {shlex.quote(tool)} >/dev/null 2>&1 || {_setup_failed(folder, missing_build_tool(tool))}",
        *(f"{command} || {unfound}" for command in find[:-1]),
        f"found_python=$({find[-1]}) || {unfound}",
        f"ln -sfn \"$found_python\" {shlex.quote(link)}",
    )


def missing_build_tool(tool: str) -> str:
    """What to tell when `tool` (conda, or its path, or uv) is not there."""
    if "/" in tool:
        return f"{tool} is not a program on this host; correct the host's conda_executable"
    remedy = ("set the host's python_environment.conda.conda_executable, or add it to PATH with "
              "shell_commands_before" if tool == "conda" else "install it, or add it to PATH with shell_commands_before")
    return f"{tool} is not on this host's PATH; {remedy}"


def _setup_failed(folder: str, message: str) -> str:
    """Shell: say `message`, record setup as failed (its program, which
    records the rest, cannot start), and stop."""
    record = shlex.quote(json.dumps({"node": "setup", "status": "failed", "error": message}, sort_keys=True))
    return (f"{{ echo {shlex.quote('FAILED: ' + message)} >&2; "
            f"printf '%s\\n' {record} > {shlex.quote(folder + '/record.json')}; exit 1; }}")


def _context(phase, environment, source_dir, manifest, profile) -> ExecutionContext:
    location = environment["location"]
    launcher = ((profile.env.conda, "run", "--no-capture-output", "-p", location)
                if profile.env.conda_run else ())
    return ExecutionContext(
        path_prepend=(f"{location}/bin",),
        launcher=launcher,
        phase=phase,
        interpreter=environment["interpreter"],
        environment=environment["location"],
        working_directory=source_dir,
        pythonpath=tuple(
            source_dir if path == "." else f"{source_dir}/{path}"
            for path in manifest.code_paths
        ),
        set_variables=SET_VARIABLES,
        unset_variables=UNSET_VARIABLES,
        hooks=tuple(profile.hooks["common"]) + tuple(profile.hooks[phase]),
    )


def _code_check_switch() -> str:
    from naavik.launcher.services.evaluation import switch_name

    return switch_name()


def _compile_named_datasets(tasks_raw, profile, code_facts, result, copies, downloads,
                            problems, missing_copies) -> tuple[CodeFacts | None, dict[str, set[int]]]:
    """Record resolved host data and leave other requirements to legacy delivery."""
    if not profile.datasets:
        return code_facts, {}
    requirements = dict(code_facts.requirements) if code_facts is not None else {}
    paths_to_check = {artifact.location for artifact in copies}
    preparations: dict[str, set[int]] = {}
    for index, (group, experiment, number, _, session, *_, written) in enumerate(tasks_raw):
        refs = dataset_references(written)
        if not refs:
            continue
        unresolved = {}
        for ref in refs:
            location = profile.datasets[ref.name]
            if isinstance(location, str):
                data_module.record_existing_dataset(result, ref.name, location, location)
            elif isinstance(location, DatasetDownload):
                unresolved[ref.path] = ref
            elif isinstance(location, DatasetPreparation):
                preparations.setdefault(ref.name, set()).add(index)
        task = f"{group.name}/{experiment.name}/{number:03d}"
        legacy = []
        for item in requirements.get(task, ()):
            address = addresses.Address(item.component, (item.requirement["path"],))
            dataset = dataset_name(addresses.read(written, address))
            if dataset is None:
                legacy.append(item)
            elif isinstance(placement := profile.datasets[dataset], DatasetDownload):
                field = (*(framework.find_entry_path(written, item.component) or ()), item.requirement["path"])
                unresolved.pop(field, None)
                requirement = DataRequirement(**item.requirement)
                where = f"{task}: {address.describe()} (hosts.{profile.name}.datasets.{dataset}.download_on_host)"
                if not requirement.fetchable:
                    problems.add(f"{where}: data '{requirement.name}' cannot be fetched; use already_on_host "
                                 "or copy_from_here", kind=ProblemKind.INVALID_VALUE)
                    continue
                entry = framework.component_entry_of(session, item.component)
                data_module.queue_download(downloads, data_module.PlannedDownload(
                    dataset, requirement, item.class_path, entry, placement.root,
                    placement.runs_on, placement.resources, named=True,
                ), address, index, problems)
            elif (dataset not in missing_copies and not isinstance(placement, DatasetPreparation)
                  and item.requirement.get("subpath")):
                paths_to_check.add(item.location)
        for ref in unresolved.values():
            reason = (f"needs the code check ({_code_check_switch()} is off)" if code_facts is None
                      else "needs a component data requirement declared for this field")
            problems.add(f"{task}: {ref.where} uses hosts.{profile.name}.datasets.{ref.name}.download_on_host "
                         f"and {reason}", kind=ProblemKind.INVALID_VALUE)
        requirements[task] = tuple(legacy)
    result.cluster_paths.extend(sorted(paths_to_check.difference(result.cluster_paths)))
    filtered = dataclasses.replace(code_facts, requirements=requirements) if code_facts is not None else None
    return filtered, preparations


def _data_requirements(tasks_raw, profile, code_facts, problems) -> list[tuple] | None:
    """Declared data (step 4), per task, when the target's profile has
    `data_modes`; None, said once (a note), when it does not."""
    names = [f"{group.name}/{experiment.name}/{number:03d}"
             for group, experiment, number, *_ in tasks_raw]
    if code_facts is None:
        if profile.data is not None:
            problems.add(f"host '{profile.name}' manages data (dataset_delivery), which "
                         "needs the data requirements the code check finds; the code check "
                         f"is off ({_code_check_switch()}=0)")
        return None
    per_task = [code_facts.requirements.get(name, ()) for name in names]
    if profile.data is None:
        found = sorted({item.requirement["name"] for items in per_task for item in items})
        if found:
            code_facts.notes.append(
                f"data requirement(s) {', '.join(found)} are not managed on host "
                f"'{profile.name}' (it has no dataset_delivery); each experiment reads what is at "
                "its config's path")
        return None
    return per_task


def _missing_workstation_downloads(tasks_raw, profile, code_facts, missing, problems):
    from naavik.data import requirement_key
    from naavik.launcher.compile.workstation_data import WorkstationDownload

    by_location = {}
    for group, experiment, number, _, session, *_, written in tasks_raw:
        task = f"{group.name}/{experiment.name}/{number:03d}"
        needed = {ref.path: ref for ref in dataset_references(written) if ref.name in missing}
        matched = set()
        for item in code_facts.requirements.get(task, ()) if code_facts is not None else ():
            field = (*(framework.find_entry_path(written, item.component) or ()), item.requirement["path"])
            ref = needed.get(field)
            if ref is None:
                continue
            matched.add(field)
            dataset = missing[ref.name]
            where = f"{task}: {ref.where} (hosts.{profile.name}.datasets.{ref.name}.copy_from_here)"
            spec = DataRequirement(**item.requirement)
            expected = posixpath.join(dataset.source, spec.subpath) if spec.subpath else dataset.source
            if not spec.fetchable or item.path != dataset.source or item.location != expected:
                problems.add(f"{where} needs a fetchable data requirement at {dataset.source}")
                continue
            fetch = WorkstationDownload(ref.name, dataset, item,
                                        dict(framework.component_entry_of(session, item.component)))
            key = (dataset.source, requirement_key(spec))
            previous = by_location.setdefault(expected, (key, fetch))
            if previous[0] != key:
                problems.add(f"{where} requests different data at the shared workstation path {expected}")
        for field, ref in needed.items():
            if field not in matched:
                problems.add(f"{task}: {ref.where} uses fetch_if_missing for {ref.name}, which needs "
                             "a fetchable data requirement from the code check")
    # Each source is installed as a unit once every split has finished.
    sources = {fetch.copy.source for _, fetch in by_location.values()}
    for source in sorted(sources):
        if any(other != source and posixpath.commonpath((source, other)) == other for other in sources):
            problems.add(f"fetch_if_missing source {source} overlaps another workstation source")
    return [fetch for _, (_, fetch) in sorted(by_location.items())]


def _host_paths_filler(profile, facts, problems, uploads: dict[str, Artifact | None], missing_copies):
    """Fill host paths and dataset roots after task expansion."""
    said = set()
    missing_datasets = set()

    def fill(session: dict, name: str) -> dict:
        session_config = session.get("session_config")
        sessions_dir = session_config.get("sessions_dir") if isinstance(session_config, dict) else None
        if path_placeholders(sessions_dir):
            problems.add(f"{name}: session_config.sessions_dir cannot have path placeholders: a "
                         f"mission's sessions are kept with the mission; got {sessions_dir!r}")
            return session
        if dataset_name(sessions_dir):
            problems.add(f"{name}: session_config.sessions_dir cannot have a dataset reference")
            return session
        refs = dataset_references(session)
        missing = [ref for ref in refs if ref.name not in profile.datasets]
        for ref in missing:
            if ref not in missing_datasets:
                missing_datasets.add(ref)
                problems.add(f"{name}: {ref.where} references a missing dataset entry "
                             f"hosts.{profile.name}.datasets.{ref.name}",
                             kind=ProblemKind.MISSING_REFERENCE)
        if missing:
            return session
        roots = {}
        for ref in refs:
            dataset = profile.datasets[ref.name]
            if isinstance(dataset, str):
                roots[ref.name] = dataset
                continue
            if isinstance(dataset, (DatasetDownload, DatasetPreparation)):
                roots[ref.name] = dataset.root
                continue
            if dataset.fetch_if_missing and not facts.exists(dataset.source):
                if reason := data_module.refused_upload(dataset.source, facts):
                    problems.add(f"hosts.{profile.name}.datasets.{ref.name}.copy_from_here: "
                                 f"{dataset.source} {reason}; refused")
                missing_copies[ref.name] = dataset
                roots[ref.name] = dataset.source
                continue
            if ref.name not in uploads:
                uploads[ref.name] = data_module.plan_dataset_copy(ref.name, dataset, profile, facts, problems)
            if artifact := uploads[ref.name]:
                roots[ref.name] = artifact.location
        if any(ref.name not in roots for ref in refs):
            return session
        if refs:
            for component in framework.component_names(session):
                entry = framework.component_entry_of(session, component)
                if isinstance(entry, Mapping) and entry.get("download") is True:
                    for ref in dataset_references(entry):
                        problems.add(f"{name}: {component}.download: true conflicts with "
                                     f"hosts.{profile.name}.datasets.{ref.name}; remove download or set it to false",
                                     kind=ProblemKind.CONFLICT)
        try:
            filled = fill_paths(session, profile.paths, name)
            if roots:
                filled = fill_dataset_paths(filled, roots)
        except UnfilledPathError as error:
            if error.unfilled not in said:
                said.add(error.unfilled)
                defined = ", ".join(sorted(profile.paths)) or "none"
                problems.add(f"{error}; host '{profile.name}' does not define "
                             f"{', '.join(error.names)} in its paths (it has: {defined})",
                             kind=ProblemKind.MISSING_REFERENCE)
            filled = session
        try:
            # Overrides and matrix values can bring one in too.
            check_no_interpolation(filled, name, allow_path_placeholders=filled is session)
        except ConfigFileError as error:
            problems.add(str(error))
        return filled

    return fill


def _with_sessions_dir(session: dict, path: str) -> dict:
    session_config = dict(session.get("session_config") or {})
    session_config["sessions_dir"] = path
    return {**session, "session_config": session_config}


def _parse_entries(entries, field, where, base, problems, at: Location | None = None, *, applied_to=None):
    """Parse and check recipe entries; each problem located at its entry
    under `at` (the list's place in the mission file), when given.
    `applied_to`: the session they are applied to, when it is not `base`
    (`base` with the recipe's overrides). An entry setting a value inside an
    import that session does not have is refused and left out."""
    parsed, found = addresses.parse_entries(entries, field, where, base)
    missing = _entries_of_missing_imports(entries, where, base if applied_to is None else applied_to)
    for problem in [*found, *missing.values()]:
        problems.add(str(problem), kind=ProblemKind.INVALID_VALUE if at is not None else ProblemKind.OTHER,
                     at=None if at is None else at / Item(problem.index))
    return [(target, value) for target, value in parsed if target not in missing]


def _entries_of_missing_imports(entries, where, session) -> dict:
    """Address -> problem, for each of a recipe's `entries` that sets a value
    inside an import neither `session` nor an entry before it has. Writing it
    would create the import with that value alone: one taken out of the
    session would come back in every experiment."""
    from naavik.session.imports import IMPORT_COMPONENTS_KEY

    def names(imports) -> set:
        return set(imports) if isinstance(imports, Mapping) else set()

    imported = names(session.get(IMPORT_COMPONENTS_KEY))
    problems = {}
    for index, entry in enumerate(entries):
        target, _ = addresses.parse_address(entry, where)
        if target is None or target.component is not None or target.path[0] != IMPORT_COMPONENTS_KEY:
            continue
        if entry.get("remove") is True:             # nothing is created; an import taken out is gone
            if len(target.path) <= 2:
                imported -= {target.path[1]} if len(target.path) == 2 else set(imported)
        elif len(target.path) == 1:                 # every import, given whole
            imported = set().union(*map(names, entry.get("values") or [entry.get("value")]))
        elif len(target.path) == 2:                 # one import, given whole
            imported.add(target.path[1])
        elif target.path[1] not in imported:
            name = target.path[1]
            has = f"it imports {', '.join(sorted(map(str, imported)))}" if imported else "it has no imports"
            problems[target] = addresses.EntryProblem(
                f"{where}[{index}]: {target.describe()} is set, but the session does not import '{name}' ({has}). "
                f"Remove this entry if the import was taken out of the session; to add the import here, set "
                f"{IMPORT_COMPONENTS_KEY}.{name} whole ({{checkpoint: ...}})", index)
    return problems


def _overridden(session, overrides, refused: Callable[[ValueError], None]):
    """`session` with a recipe's parsed `overrides` applied, in their order;
    one that cannot be applied is `refused` and left out."""
    for target, value in overrides:
        try:
            session = addresses.apply(session, target, value)
        except ValueError as error:
            refused(error)
    return session


def _combinations(matrix, rules: SelectionRules) -> Iterator[tuple]:
    """Each combination of a recipe's parsed `vary` values that runs (its
    `selection_rules` select it), one at a time in the order its experiments
    are numbered; the one of no value when it varies nothing."""
    return (each.values for each in combinations(matrix, rules) if each.runs)


def _varied(session, matrix, combination, refused: Callable[[ValueError], None]):
    """`session` with `combination` (one value per row of a recipe's parsed
    `vary`) written; a value that cannot be written is `refused` and left out."""
    for (target, _), value in zip(matrix, combination):
        try:
            session = addresses.write(session, target, value)
        except ValueError as error:
            refused(error)
    return session


def recipe_sessions(base_session: Mapping, overrides, vary,
                    selection_rules: SelectionRules = EVERY_COMBINATION) -> Iterator[Mapping]:
    """The session each experiment of a recipe runs (its `overrides` and
    `vary`, as the mission file holds them, and its `selection_rules`, read),
    made of the session its file makes as compiling the recipe makes it: the same entries read, applied
    and combined by the same code, so what is checked before a launch is
    what the launch runs. Without what only compiling knows (the checkpoint
    a `from_mission` recipe reads, the host's paths); an entry that cannot
    be read or applied is left out (compiling says why). Made one at a time:
    a caller takes as many as it needs."""
    found = Problems()

    def left_out(error) -> None:
        return None

    parsed = _parse_entries(overrides, "value", "overrides", base_session, found)
    session = _overridden(base_session, parsed, left_out)
    matrix = _parse_entries(vary, "values", "vary", base_session, found, applied_to=session)
    for combination in _combinations(matrix, selection_rules):
        yield _varied(session, matrix, combination, left_out)


def with_whole_pool(groups) -> tuple:
    """A mission's jobs (`groups`) with each experiment given every GPU of the host's pool."""
    return tuple(dataclasses.replace(group, resources=dataclasses.replace(group.resources, gpus=WHOLE_POOL))
                 for group in groups)


def _choose_checkpoints(manifest, checkpoint_facts, problems, notes, copied):
    """(job, recipe) -> [(source experiment, SourceCheckpoint, its variant)] for every
    recipe with `from_mission`, in the source's order of experiments, then
    by iteration. Each mission is asked for once. A checkpoint held on
    another host (`SourceMission.held_on`) is chosen as its checkpoint copy:
    `copied(mission, held_on, experiment, checkpoint)`."""
    import fnmatch

    wanted = [(group, index, experiment) for group in manifest.groups
              for index, experiment in enumerate(group.experiments) if experiment.from_mission is not None]
    if not wanted:
        return {}
    if checkpoint_facts is None:
        for group, _, experiment in wanted:
            problems.add(f"jobs.{group.name}.recipes[{experiment.name}].from_mission: this "
                         "command cannot list another mission's checkpoints")
        return {}
    missions: dict[str, SourceMission] = {}
    chosen = {}
    for group, recipe_index, experiment in wanted:
        origin = experiment.from_mission
        where = f"jobs.{group.name}.recipes[{experiment.name}].from_mission"
        # A mission this one runs after has no checkpoints yet: each task
        # chooses its own when it starts (`CheckpointChosenAtStart`).
        at_start = origin.id in manifest.after
        if at_start and origin.checkpoint == "all":
            problems.add(
                f"{where}.checkpoint: {origin.id} is a mission this one runs after (`after`), so how "
                "many checkpoints it will have is not known now, and `all` would make one experiment "
                "per checkpoint; choose `latest` or a list of iterations, or launch this analysis "
                "once it has ended",
                kind=ProblemKind.CONFLICT,
                at=Location(path=("jobs", group.name, "recipes", Item(recipe_index, experiment.name),
                                  "from_mission", "checkpoint"), file_in_text=False))
            continue
        if at_start and isinstance(origin.checkpoint, CheckpointRule):
            problems.add(
                f"{where}.checkpoint: {origin.id} is a mission this one runs after (`after`), so which "
                "of its checkpoints the rule matches is not known now, and a rule makes one experiment "
                "per checkpoint it matches; choose `latest` or a list of iterations, or launch this "
                "analysis once it has ended",
                kind=ProblemKind.CONFLICT,
                at=Location(path=("jobs", group.name, "recipes", Item(recipe_index, experiment.name),
                                  "from_mission", "checkpoint"), file_in_text=False))
            continue
        if origin.id not in missions:
            missions[origin.id] = found = checkpoint_facts(origin.id)
            for problem in found.problems:
                problems.add(f"{where}: {problem}")
            if not found.problems:
                notes.append(_listed_note(origin.id, found))
        source = missions[origin.id]
        if source.problems:
            continue
        names = list(source.experiments)
        for pattern in origin.experiments:
            if not fnmatch.filter(names, pattern):
                problems.add(f"{where}.experiments: '{pattern}' matches no experiment of "
                             f"{origin.id} (it has: {', '.join(names) or 'none'})")
        selected = [name for name in names if not origin.experiments
                    or any(fnmatch.fnmatchcase(name, p) for p in origin.experiments)]
        picked, left_out = [], []
        listed = origin.checkpoint if isinstance(origin.checkpoint, tuple) else None
        rule = origin.checkpoint if isinstance(origin.checkpoint, CheckpointRule) else None
        if at_start:
            if source.held_on is not None:
                problems.add(f"{where}.id: {origin.id} ran on host '{source.held_on.name}', so its "
                             "checkpoints are copied to the host this mission runs on when it is launched, "
                             "and one its task chooses when it starts (`after`) cannot be; launch this "
                             f"analysis once {origin.id} has ended, without `after`")
                continue
            if source.mission_dir is None:
                problems.add(f"{where}.id: {origin.id} is not read on the host this mission runs on "
                             f"({source.where}), so its tasks could not find its checkpoints")
                continue
            for name in selected:
                for iteration in (listed or (None,)):
                    picked.append((name, CheckpointChosenAtStart(source.mission_dir, iteration),
                                   tuple(source.variants.get(name, ()))))
            notes.append(f"{group.name}/{experiment.name}: each checkpoint of {origin.id} is chosen "
                         f"when its task starts (after {origin.id} has succeeded)")
            chosen[(group.name, experiment.name)] = picked
            continue
        for name in selected:
            checkpoints = sorted(source.experiments[name], key=lambda c: (c.iteration, c.path))
            if listed is not None:
                # Each iteration asked for, exactly: one an experiment lacks is
                # a problem, never left out.
                at = {checkpoint.iteration: checkpoint for checkpoint in checkpoints}
                if missing := [iteration for iteration in listed if iteration not in at]:
                    problems.add(
                        f"{where}.checkpoint: {name} of {origin.id} has no complete checkpoint at "
                        f"iteration {', '.join(map(str, missing))} (it has: "
                        f"{', '.join(str(c.iteration) for c in checkpoints) or 'none'}){source.only_here}",
                        kind=ProblemKind.MISSING_REFERENCE,
                        at=Location(path=("jobs", group.name, "recipes", Item(recipe_index, experiment.name),
                                          "from_mission", "checkpoint"), file_in_text=False))
                    continue
                chosen_here = [at[iteration] for iteration in listed]
            elif rule is not None:
                # One checkpoint per iteration, as a listed one is taken.
                at = {checkpoint.iteration: checkpoint for checkpoint in checkpoints}
                chosen_here = [at[iteration] for iteration in rule.iterations(at)]
                if not chosen_here:
                    left_out.append(name)
                    continue
            elif not checkpoints:
                left_out.append(name)
                continue
            else:
                chosen_here = checkpoints[-1:] if origin.checkpoint == "latest" else checkpoints
            for checkpoint in chosen_here:
                if source.held_on is not None:
                    checkpoint = copied(origin.id, source.held_on, name, checkpoint)
                picked.append((name, checkpoint, tuple(source.variants.get(name, ()))))
        matching = " the rule matches" if rule is not None else ""
        if left_out:
            notes.append(f"{group.name}/{experiment.name}: {', '.join(left_out)} of {origin.id} "
                         f"has no complete checkpoint{matching}; left out{source.only_here}")
        if selected and not picked and listed is None:     # listed: each missing one said above
            problems.add(f"{where}: no experiment of {origin.id} it chooses has a complete "
                         f"checkpoint{matching}, so it makes no experiment{source.only_here}")
        chosen[(group.name, experiment.name)] = picked
    return chosen


def with_fixed_settings(tasks: list[Task], sessions: list[Mapping]) -> list[Task]:
    """`tasks` (each with the session config its variant was applied to, in
    `sessions`), each with its value of every setting another of them varies
    and it does not (`Task.fixed_settings`), as its session config has it; a
    setting its config does not have is left out (it has none to say)."""
    varied: dict[str, Any] = {}
    for task in tasks:
        for item in task.variant:
            varied.setdefault(json.dumps(item["address"], sort_keys=True), item["address"])
    made = []
    for task, session in zip(tasks, sessions):
        own = {json.dumps(item["address"], sort_keys=True) for item in task.variant}
        fixed = []
        for key, raw in varied.items():
            address, _ = addresses.parse_address(raw, "variant") if key not in own else (None, [])
            value = addresses.read(session, address) if address is not None else None
            if address is not None and not addresses.is_missing(value):
                fixed.append({"address": raw, "value": value})
        made.append(dataclasses.replace(task, fixed_settings=tuple(fixed)) if fixed else task)
    return made


def _source_of(mission, name, checkpoint, into, variant) -> dict:
    """A task's source: {mission, experiment, checkpoint, iteration, into,
    variant}, and `total_iterations` (its run's length) when its manifest
    says it; a checkpoint chosen when the task starts has no path yet, and
    says where to look (`chosen_at_start`: {mission_dir}); a checkpoint
    copy's `checkpoint` is the copy, and `copied_from` says where it was
    copied from ({host, checkpoint})."""
    source = {"mission": mission, "experiment": name, "into": into.as_json() if into is not None else None,
              "variant": [dict(item) for item in variant], "iteration": checkpoint.iteration}
    if getattr(checkpoint, "total_iterations", None) is not None:
        source["total_iterations"] = checkpoint.total_iterations     # what a share of training is of
    if isinstance(checkpoint, CheckpointChosenAtStart):
        return {**source, "checkpoint": None, CHOSEN_AT_START: {"mission_dir": checkpoint.mission_dir}}
    if checkpoint.copied_from is not None:
        source[data_module.COPIED_FROM] = dict(checkpoint.copied_from)
    return {**source, "checkpoint": checkpoint.path}


def _chosen_at_start_text(source) -> str:
    """What a task's config holds at `into` until it starts and chooses its checkpoint."""
    which = "newest complete" if source["iteration"] is None else f"iteration {source['iteration']}"
    return (f"(chosen when the task starts: the {which} checkpoint of {source['mission']} "
            f"{source['experiment']})")


def _check_into(experiment, origin, base_session, session, overrides, matrix, e_where, problems):
    """The address `from_mission` writes each checkpoint's path at in
    `session` (`base_session` with the recipe's `overrides`), or None."""
    session_type = base_session.get("session_type", "training")
    analysis = isinstance(session_type, str) and session_type.strip() == "analysis"
    parsed = _parse_entries([{**origin.into, "value": None}], "value",
                            f"{e_where}.from_mission.into", base_session, problems, applied_to=session)
    if not parsed:
        return None
    into = parsed[0][0]
    if not analysis and not _imports_checkpoint(into):
        problems.add(f"{e_where}.from_mission: the recipe's session is a {session_type!r} "
                     "session; from_mission needs an analysis session (session_type: "
                     "analysis), which loads the checkpoints it is given, or `into` an import's checkpoint "
                     f"(import_components.<name>.checkpoint), which it starts from; {into.describe()} is not one")
        return None
    for key, entries in (("overrides", overrides), ("vary", matrix)):
        for target, _ in entries:
            if _overlaps(target, into):
                problems.add(f"{e_where}.{key}: {target.describe()} is where from_mission "
                             f"writes each checkpoint ({into.describe()}); set one or the other")
    return into


def _check_run_length(base_session, overrides, matrix, e_where, problems) -> None:
    """A recipe that sets or varies the run length of a session that takes
    none (an analysis: it runs one pass) is refused: the value would not be
    used, and varying it would launch the same experiment again."""
    from naavik.session.config import RUN_LENGTH_FIELDS
    from naavik.session.registry import run_length_fields_for

    session_type = base_session.get("session_type", "training")
    try:
        taken = run_length_fields_for(session_type)
    except (TypeError, ValueError):
        return                      # an unregistered type: said where the session is checked
    for key, entries in (("overrides", overrides), ("vary", matrix)):
        for target, _ in entries:
            path = tuple(target.path)
            if (target.component is None and len(path) == 2 and path[0] == "session_config"
                    and path[1] in RUN_LENGTH_FIELDS and path[1] not in taken):
                problems.add(f"{e_where}.{key}: {target.describe()} is not used by a session of type "
                             f"{str(session_type).strip()!r}, which runs one pass (its data_manager's batches "
                             "once, or its steps once when it has none); remove it")


def _imports_checkpoint(into) -> bool:
    """Whether the address `into` is an import's checkpoint
    (`import_components.<name>.checkpoint`, a list entry's too): where a
    training session (fine-tuning) may take a checkpoint by `from_mission`."""
    from naavik.session.imports import IMPORT_COMPONENTS_KEY

    path = into.path
    return into.component is None and len(path) >= 3 and path[0] == IMPORT_COMPONENTS_KEY and path[-1] == "checkpoint"


def _overlaps(a, b) -> bool:
    """Whether writing one address changes the other."""
    if a.component != b.component:
        return False
    shorter = min(len(a.path), len(b.path))
    return a.path[:shorter] == b.path[:shorter]


def _listed_note(mission_id: str, source: SourceMission) -> str:
    """The note of where a source mission's checkpoints were listed, and why
    not where it ran when they were not."""
    return (f"listed the checkpoints of {mission_id}" + (f" {source.where}" if source.where else "")
            + (f" alone, since {source.not_read_where_it_ran}" if source.not_read_where_it_ran else ""))


def _listed_once(checkpoint_facts: CheckpointFactsPort) -> CheckpointFactsPort:
    """`checkpoint_facts` asked once per mission, however many recipes and references name it."""
    listed: dict[str, SourceMission] = {}

    def port(mission_id: str) -> SourceMission:
        if mission_id not in listed:
            listed[mission_id] = checkpoint_facts(mission_id)
        return listed[mission_id]

    return port


def _reference_resolver(manifest, checkpoint_facts, problems, notes, copied):
    """`resolve(text, where)`: the checkpoint the reference `text` names
    (`naavik.session.checkpoint_references`) as an experiment records it,
    {reference, mission, experiment, iteration, checkpoint, total_iterations?,
    copied_from?}, `checkpoint` being its path on the host this mission runs
    on (a checkpoint copy, `copied`, when it is held on another host); None,
    the problem said once, when it cannot be. `@latest` is the newest
    complete checkpoint now."""
    from naavik.session.checkpoint_references import parse_reference

    resolved: dict[str, dict | None] = {}

    def resolve(text: str, where: str) -> dict | None:
        if text in resolved:
            return resolved[text]
        resolved[text] = None
        try:
            reference = parse_reference(text)
        except ValueError as error:
            problems.add(f"{where}: {error}", kind=ProblemKind.INVALID_VALUE)
            return None
        launch, name = reference.launch, reference.experiment
        if launch in manifest.after:
            problems.add(f"{where}: {text} names a checkpoint of {launch}, which this mission runs after "
                         "(`after`): it has none yet; take it with a recipe's from_mission, which chooses "
                         "it when the task starts", kind=ProblemKind.CONFLICT)
            return None
        if checkpoint_facts is None:
            problems.add(f"{where}: this command cannot list a launch's checkpoints, so it cannot resolve {text}")
            return None
        source = checkpoint_facts(launch)
        for problem in source.problems:
            problems.add(f"{where}: {text}: {problem}")
        if source.problems:
            return None
        note = _listed_note(launch, source)
        if note not in notes:
            notes.append(note)
        if name not in source.experiments:
            problems.add(f"{where}: {launch} has no experiment {name} (it has: "
                         f"{', '.join(source.experiments) or 'none'})", kind=ProblemKind.MISSING_REFERENCE)
            return None
        checkpoints = sorted(source.experiments[name], key=lambda c: (c.iteration, c.path))
        if reference.iteration is None:
            if not checkpoints:
                problems.add(f"{where}: {name} of {launch} has no complete checkpoint yet{source.only_here}",
                             kind=ProblemKind.MISSING_REFERENCE)
                return None
            checkpoint = checkpoints[-1]
        else:
            at = {checkpoint.iteration: checkpoint for checkpoint in checkpoints}
            if reference.iteration not in at:
                problems.add(f"{where}: {name} of {launch} has no complete checkpoint at iteration "
                             f"{reference.iteration} (it has: {', '.join(str(c.iteration) for c in checkpoints) or 'none'})"
                             f"{source.only_here}",
                             kind=ProblemKind.MISSING_REFERENCE)
                return None
            checkpoint = at[reference.iteration]
        if source.held_on is not None:
            checkpoint = copied(launch, source.held_on, name, checkpoint)
        record = {"reference": text, "mission": launch, "experiment": name, "iteration": checkpoint.iteration,
                  "checkpoint": checkpoint.path}
        if checkpoint.total_iterations is not None:
            record["total_iterations"] = checkpoint.total_iterations
        if checkpoint.copied_from is not None:
            record[data_module.COPIED_FROM] = dict(checkpoint.copied_from)
        resolved[text] = record
        return record

    return resolve


def _with_references_resolved(session: dict, resolve, name: str, taken: dict | None) -> dict:
    """`session` with each checkpoint reference in it replaced by the path it
    resolves to; what task `name` took recorded in `taken` (each with `at`, the
    keys and list positions to it)."""
    from naavik.session.checkpoint_references import references_in

    records = []
    for at, text in list(references_in(session)):
        record = resolve(text, f"{name}: {'.'.join(str(part) for part in at)}")
        if record is None:
            continue
        session = _replaced(session, at, record["checkpoint"])
        records.append({**record, "at": list(at)})
    if records and taken is not None:
        taken[name] = records
    return session


def _still_asked(session: dict) -> list[str]:
    """Each place of an experiment's session still asked at launch
    (`naavik.session.ask_at_launch`), as a mission file addresses it
    (`optimizer:optimizer.kwargs.lr`; its plain path where it has no address),
    and as `--override` takes it."""
    from naavik.session.ask_at_launch import asked_in, place_text

    places = []
    for at in asked_in(session):
        address = addresses.address_of(session, at, by_position=True)
        places.append(place_text(at) if address is None else address.describe())
    return places


def gpu_problems(session: Mapping, resources, pool: int | None) -> list[Problem]:
    """Why an experiment's `session` does not fit the GPUs it gets
    (`topology.check_topology`); nothing while it still asks a value at
    launch: how it is launched is not checked against a value nobody gave."""
    return [] if _still_asked(session) else check_topology(session, resources, pool)


def _asked_problem(where: str, place: str, path: str) -> str:
    """What a recipe is told of a place its session file asks and it does not give."""
    from naavik.session.ask_at_launch import ASK_AT_LAUNCH

    return (f"{where}: {place} is asked at launch ({ASK_AT_LAUNCH} in {path}): give it by an override or a vary "
            "of the recipe (a session file launched by itself: --override PATH=VALUE)")


def _replaced(value, at: tuple, new):
    """`value` with the place at `at` (keys and list positions) set to `new`, copied along the way."""
    if not at:
        return new
    head, rest = at[0], at[1:]
    if isinstance(value, dict):
        return {**value, head: _replaced(value[head], rest, new)}
    copy = list(value)
    copy[head] = _replaced(copy[head], rest, new)
    return copy


def _expand(manifest, session_of, dialect, problems, fill, chosen=None, files_of=None, resolve=None, taken=None):
    """(group, experiment, number, array index, session, variant, source,
    config file, session as written) per task; the session is the written
    one as `fill(session, experiment name)` gives it, each checkpoint
    reference in it resolved (`resolve`, `_reference_resolver`; what each task
    took by reference goes in `taken`, by task name). `files_of(experiment)`: its session config
    files (several with `config_files`); `session_of(path)`: the selected
    session of one. `chosen`: the checkpoints of recipes with
    `from_mission` (`_choose_checkpoints`). Axes, slowest first: the
    checkpoint, the config file, then `vary` (its last entry fastest). A
    task's source is {mission, experiment, checkpoint, iteration, into,
    variant} for a checkpoint, None otherwise."""
    chosen = chosen or {}
    files_of = files_of or (lambda experiment: (manifest.training_config,))
    # A scheduler without a pool of naavik's (any but the builtin one) says none.
    pool = getattr(dialect, "gpu_pool", None)
    tasks = []
    for group in manifest.groups:
        where = f"jobs.{group.name}"
        for problem in dialect.check_resources(group.resources, where):
            # The check names the job, or one of its keys beside per_experiment.
            at = Location(path=("jobs", group.name), file_in_text=False)
            setting = ProblemKind.LAUNCH_SETTING
            if problem.startswith(f"{where}: "):
                problems.add(f"{where}.per_experiment{problem[len(where):]}", kind=setting, at=at / "per_experiment")
            elif problem.startswith(f"{where}.scheduler_options"):
                problems.add(problem, kind=setting, at=at / "scheduler_options")
            else:
                problems.add(problem, kind=setting)
        array_index = 0
        for recipe_index, experiment in enumerate(group.experiments):
            e_where = f"{where}.recipes[{experiment.name}]"
            origin = experiment.from_mission
            paths = files_of(experiment)
            # Each file's session, with the recipe's overrides, and its own
            # reading of the addresses: they are checked against every file.
            per_file = []
            for path in paths:
                found = Problems() if len(paths) > 1 else problems
                base_session = session_of(path)
                recipe_at = Location(path=("jobs", group.name, "recipes",
                                           Item(recipe_index, experiment.name)), file_in_text=False)
                overrides = _parse_entries(experiment.overrides, "value", f"{e_where}.overrides",
                                           base_session, found, recipe_at / "overrides")
                session = _overridden(base_session, overrides, lambda error, found=found: found.add(f"{e_where}: {error}"))
                matrix = _parse_entries(experiment.matrix, "values", f"{e_where}.vary", base_session,
                                        found, recipe_at / "vary", applied_to=session)
                _check_run_length(base_session, overrides, matrix, e_where, found)
                into = None
                if origin is not None:
                    into = _check_into(experiment, origin, base_session, session, overrides, matrix,
                                       e_where, found)
                if found is not problems:
                    for problem in found:
                        problems.add(Problem(f"{problem.message} (in {path})",
                                             problem.kind, problem.location))
                per_file.append((path, session, matrix, into))
            sources: list = [None]
            if origin is not None:
                into = per_file[0][3]
                # `into` and the source's own varied values: what summaries
                # compare in place of the checkpoint's path.
                sources = [_source_of(origin.id, name, checkpoint, into, variant)
                           for name, checkpoint, variant in chosen.get((group.name, experiment.name), [])]
                if any(item[3] is None for item in per_file):
                    sources = []
            number = -1
            asked: set[tuple[str, str]] = set()
            for source in sources:
                for path, session, matrix, into in per_file:
                    for combination in _combinations(matrix, experiment.selection_rules):
                        number += 1
                        task_session = session
                        if source is not None:
                            try:
                                task_session = addresses.write(
                                    task_session, into, source["checkpoint"] or _chosen_at_start_text(source))
                            except ValueError as error:
                                problems.add(f"{e_where}.from_mission.into: {error}")
                        task_session = _varied(task_session, matrix, combination,
                                               lambda error: problems.add(f"{e_where}: {error}"))
                        variant = [{"address": target.as_json(), "value": value}
                                   for (target, _), value in zip(matrix, combination)]
                        written = task_session
                        # What the session file leaves to its launch (`ask_at_launch`) and the recipe did
                        # not give: said once a recipe and file, on the recipe.
                        for place in _still_asked(written):
                            if (path, place) not in asked:
                                asked.add((path, place))
                                problems.add(_asked_problem(e_where, place, path), kind=ProblemKind.MISSING_KEY,
                                             at=Location(path=("jobs", group.name, "recipes",
                                                               Item(recipe_index, experiment.name)), file_in_text=False))
                        task_session = fill(written, f"{group.name}/{experiment.name}/{number:03d}")
                        if resolve is not None:
                            task_session = _with_references_resolved(
                                task_session, resolve, f"{group.name}/{experiment.name}/{number:03d}", taken)
                        for problem in gpu_problems(task_session, group.resources, pool):
                            problems.add(f"{group.name}/{experiment.name}/{number:03d}: {problem.message}",
                                         kind=problem.kind)
                        tasks.append((group, experiment, number, array_index, task_session, variant,
                                      source, path, written))
                        array_index += 1
        if array_index > dialect.max_task_set_size:
            problems.add(
                f"job '{group.name}' has {array_index} experiments, more than the "
                f"most one job may hold ({dialect.max_task_set_size}); split it", kind=ProblemKind.LAUNCH_SETTING
            )
    return tasks

