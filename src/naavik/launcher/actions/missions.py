"""Compiling a mission file (or a session file as a mission) and launching it."""

from __future__ import annotations

import socket
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import yaml

from naavik.launcher.actions.cancellation import Cancellation, check
from naavik.launcher.actions.hosts import HostSelection, host_ports, load_host, require_tools, target_ports
from naavik.launcher.actions.reporting import Reporter
from naavik.launcher.errors import HpcError
from naavik.launcher.ports.repository import GitRepository
from naavik.version_tree import Version

#: Makes the compiler's `LocalFacts` (files and their content keys on this
#: machine) for a repository root.
FactsFactory = Callable[[Path], Any]


@dataclass
class CompiledMission:
    """A compiled mission and the repository it was compiled from."""

    compiled: Any
    repository: GitRepository
    #: How the receipt names the mission file (a repository path, or the
    #: command that made it).
    label: str

    @property
    def plan(self):
        return self.compiled.plan


@dataclass
class LaunchResult:
    receipt: Any
    #: Said once the mission is submitted, after its jobs.
    notes: list[str] = field(default_factory=list)

    @property
    def submitted(self) -> bool:
        return self.receipt.status == "submitted"


def code_check(repository, profile, report: Reporter, *, cancellation: Cancellation | None = None):
    """The compiler's `code_facts` port: every experiment config checked with
    the mission's own code before anything is staged; None (with a warning)
    when the check is turned off."""
    from naavik.launcher.services.evaluation import enabled, evaluate_batch, switch_name

    if not enabled():
        report.warning(f"the experiment configs were not checked ({switch_name()}=0)")
        return None

    def port(sha, manifest, managed, tasks):
        check(cancellation, "checking the experiment configs")
        report.progress(f"checking {len(tasks)} experiment config(s) with the code of {sha[:12]}")
        return evaluate_batch(sha, manifest, managed, tasks, repository, profile)

    return port


def data_fetch(repository, profile, report: Reporter, *, cancellation: Cancellation | None = None):
    """The compiler's `fetch_data_here` port (launch): data the host uploads
    is first fetched on this machine when it is missing."""
    def port(sha, manifest, tasks, facts):
        check(cancellation, "fetching the data the host uploads")
        _fetch_uploads_here(sha, manifest, tasks, facts, repository, profile, report)

    return port


def checkpoint_lookup(profile, report: Reporter):
    """The compiler's `checkpoint_facts` port: another mission's complete
    checkpoints, for a recipe's `from_mission` (asked only when one has it;
    on the host it reads, never writes)."""
    from naavik.launcher.services.source_mission import read_source_mission

    def port(mission_id):
        report.progress(f"listing the checkpoints of {mission_id}")
        return read_source_mission(mission_id, profile, require_tools=require_tools)

    return port


def _fetch_uploads_here(sha, manifest, tasks, facts, repository, profile, report) -> None:
    """Fetch, on this machine, every missing requirement the host uploads
    (once per location), unless a hand-written data source covers it."""
    from naavik.launcher import framework
    from naavik.config_files import address as addresses
    from naavik.launcher.services.evaluation import fetch_here

    covered = set()
    for item in manifest.data_sources:
        target, _ = addresses.parse_address(item.get("address") if isinstance(item, dict) else None, "")
        covered.add(target)
    done = set()
    for name, config in tasks:
        for requirement in facts.requirements.get(name, ()):
            spec = requirement.requirement
            address = addresses.Address(requirement.component, (spec["path"],))
            if (profile.data.mode(spec["name"]) != "upload" or not spec["fetchable"]
                    or address in covered or requirement.location in done
                    or _ready_here(requirement)):
                continue
            done.add(requirement.location)
            entry = dict(framework.component_entry_of(config["sessions"][0], requirement.component))
            fetch_here(sha, manifest, requirement, entry, repository, profile,
                       progress=report.progress)


def _ready_here(requirement) -> bool:
    """Whether this machine has the requirement's data, marked ready."""
    from naavik.data import DataRequirement, requirement_key
    from naavik.launcher.remote.lease import read_marker
    from naavik.launcher.remote.runtime import StdlibFilesystem

    key = requirement_key(DataRequirement(**requirement.requirement))
    return read_marker(StdlibFilesystem(), requirement.location) == key


def _report_compiled(compiled, repository, report: Reporter) -> None:
    """One warning for mission and project files written with earlier names
    (their paths as they are from here, to open and edit), and what the code
    check could not check."""
    if compiled.renamed:
        files = sorted({item.split(": ", 1)[0] for item in compiled.renamed})
        here = []
        for name in files:
            path = Path(repository.root, name).resolve()
            # Relative when it is under the current directory, else absolute.
            here.append(str(path.relative_to(Path.cwd().resolve()))
                        if path.is_relative_to(Path.cwd().resolve()) else str(path))
        verb = "uses" if len(here) == 1 else "use"
        report.warning(f"{', '.join(here)} {verb} earlier names ({'; '.join(compiled.renamed)}); "
                       "change them with `naavik migrate-settings`, or by hand (old -> new)")
    for note in compiled.code_facts.notes if compiled.code_facts is not None else ():
        report.note(note)


def compile_mission(mission_file: Path, profile, *, facts_for: FactsFactory, report: Reporter,
                    jobs: Sequence[str] = (), recipes: Sequence[str] = (),
                    fresh_env: bool = False, fetch_here: bool = False,
                    preview_data_migration: bool = False,
                    cancellation: Cancellation | None = None) -> CompiledMission:
    """Compile a committed mission file for `profile`'s host (every check;
    nothing is staged). `jobs` / `recipes` select part of it."""
    # Imported here so the command line's `--help` stays fast.
    from naavik.config_files.campaigns import refuse_crossing_campaigns
    from naavik.launcher.compile.compiler import Selection, compile_plan

    check(cancellation, "compiling the mission")

    mission_file = Path(mission_file).resolve()
    repository = GitRepository(mission_file.parent)
    manifest_path = mission_file.relative_to(repository.root.resolve()).as_posix()
    # A campaign's mission runs only its own campaign's sessions (and they
    # include only its own and the repository's shared components).
    refuse_crossing_campaigns(repository.root, manifest_path)
    compiled = compile_plan(
        manifest_path=manifest_path,
        repository=repository,
        profile=profile,
        facts=facts_for(repository.root),
        clock=datetime.now(timezone.utc),
        fresh_env=fresh_env,
        code_facts=code_check(repository, profile, report, cancellation=cancellation),
        fetch_data_here=(data_fetch(repository, profile, report, cancellation=cancellation)
                         if fetch_here else None),
        selection=Selection(tuple(jobs), tuple(recipes)),
        checkpoint_facts=checkpoint_lookup(profile, report),
        preview_data_migration=preview_data_migration,
    )
    _report_compiled(compiled, repository, report)
    return CompiledMission(compiled, repository, manifest_path)


def _session_project(session_file: Path, needed_by: str):
    """(the session file resolved, its repository, the repository's
    project) for a session file launched or drafted as a mission
    (`needed_by` says which, when there is no project file)."""
    from naavik.launcher.config.schema import PROJECT_FILE, parse_project

    config = Path(session_file).resolve()
    if not config.is_file():
        raise HpcError(f"{session_file} does not exist")
    # The project is the repository holding the config.
    repository = GitRepository(config.parent)
    project_file = repository.root.resolve() / PROJECT_FILE
    if not project_file.is_file():
        raise HpcError(f"{needed_by} needs a project file: {project_file} does not exist "
                       "(it holds the code, code_to_run and python_packages of the project)")
    try:
        project = parse_project(yaml.safe_load(project_file.read_text()), PROJECT_FILE)
    except yaml.YAMLError as error:
        raise HpcError(f"{PROJECT_FILE} is not valid YAML ({error})") from None
    return config, repository, project


def _mission_file_version(repository, commit: str, label: str) -> dict:
    """The receipt's `mission_file_version` of a launch of the file `label`
    names at `commit` (`services.mission_file_versions`); nothing when the
    commit has no such file."""
    from naavik.config_files.campaigns import launched_file
    from naavik.launcher.services.mission_file_versions import MISSION_FILE_VERSION, recorded_version

    path = launched_file({"manifest": label})
    version = recorded_version(repository, commit, path) if path else None
    return {MISSION_FILE_VERSION: version} if version else {}


def _what_ran(mission: "CompiledMission", plan) -> dict:
    """What the receipt of a launch of `mission` keeps to tell later what ran (`receipt.what_ran`): where each
    value comes from and what its code fills in, read at the commit that runs."""
    from naavik.config_files.campaigns import launched_file
    from naavik.launcher.services.receipt import what_ran

    generated = mission.label.startswith(SESSION_LAUNCH_LABEL)
    facts = mission.compiled.code_facts
    return what_ran(plan, mission.compiled.manifest, lambda path: mission.repository.read(plan.sha, path),
                    mission=None if generated else launched_file({"manifest": mission.label}),
                    defaults=None if facts is None else facts.defaults)


def _generated_mission_file(label: str, mission: Mapping) -> dict:
    """The receipt's `generated_mission_file` of a launch of a session file by
    itself (its label says so): the text of the mission file it generated,
    as its batch's `mission.yaml` has it; nothing for a regular mission file."""
    from naavik.launcher.services.mission_file_versions import GENERATED_MISSION_FILE

    if not label.startswith(SESSION_LAUNCH_LABEL):
        return {}
    return {GENERATED_MISSION_FILE: generated_mission_text(mission)}


def generated_mission_text(mission: Mapping) -> str:
    """A generated mission file's text: its mapping as the batch's
    `mission.yaml` writes it (`compile.render`)."""
    return yaml.safe_dump(dict(mission), sort_keys=False)


#: The job a new mission file starts with (`mission_draft(..., job_name=FIRST_JOB)`). The mission a
#: session file launched by itself makes keeps `quick_run.GROUP` (`run`): its experiments are addressed by it.
FIRST_JOB = "job_0"


def mission_draft(session_file: Path, *, gpus: int | None = None, job_name: str | None = None) -> dict:
    """A mission file's mapping that runs the session file as it is, for a
    person to grow into a sweep (its job says no resources yet; `gpus`: the
    GPUs it asks for, beside the project's defaults): the mission
    `naavik launch --session` makes, its one job named `job_name` (None:
    as that mission names it, `quick_run.GROUP`; a new file's: `FIRST_JOB`)."""
    from naavik.launcher.config.schema import PROJECT_FILE
    from naavik.launcher.services import quick_run

    config, repository, project = _session_project(session_file, "a mission drafted from a session file")
    draft = quick_run.run_manifest(config=config.relative_to(repository.root.resolve()).as_posix(),
                                   project=PROJECT_FILE, run_defaults=project.run_defaults,
                                   overrides=[], note=None, gpus=gpus, walltime=None)
    if job_name is not None:
        draft["jobs"] = {job_name: job for job in draft["jobs"].values()}
    return draft


def _analysis_mission_draft(session_file: Path) -> dict:
    """`mission_draft` of an analysis session file, its job asking for the
    GPUs the session needs (`topology.gpus_needed`: its device and nccl
    processes; none for one on the CPU), so the draft fits what it runs. A
    session file that does not load asks for what the project's defaults
    give: compiling the draft reports why it does not load."""
    from naavik.config_files.loading import load_session
    from naavik.config_files.errors import ConfigFileError
    from naavik.launcher.config.topology import gpus_needed

    try:
        session = load_session(session_file, allow_path_placeholders=True).session
    except ConfigFileError:
        return mission_draft(session_file, job_name=FIRST_JOB)
    needed = gpus_needed(session)
    return mission_draft(session_file, gpus=needed if needed > 0 else None, job_name=FIRST_JOB)


@dataclass(frozen=True)
class Analysed:
    """What an analysis of the mission `mission` analyses, exactly one of:
    the checkpoints picked (`picks`: source experiment -> iterations); those
    a rule chooses (`rule`, a `from_mission.checkpoint` rule,
    `schema.CheckpointRule`, of the experiments named, none: every one),
    chosen each time it is compiled; or each experiment's newest checkpoint
    when the mission ends (`when_it_ends`), chosen when each task starts.

    Said once, for a mission file drafted to analyse them (`analysis_draft`
    and the like) and for a launch of the analysis session file's own
    mission (`compile_session_mission`): `recipes` and `after`."""

    mission: str
    picks: Mapping[str, Sequence[int]] | None = None
    rule: Mapping | None = None
    experiments: Sequence[str] = ()
    when_it_ends: bool = False

    def recipes(self) -> list[dict]:
        """The recipes that analyse them, each `from_mission` (its `into`
        left to the default). Refused (HpcError) for a mission ID, a pick or
        a rule a mission file would refuse, or when not exactly one of
        `picks`, `rule` and `when_it_ends` is given."""
        from naavik.launcher.names import check_mission_id

        if problem := check_mission_id(self.mission, "mission"):
            raise HpcError(problem)
        if sum((self.picks is not None, self.rule is not None, self.when_it_ends)) != 1:
            raise HpcError("an analysis takes exactly one of: the checkpoints picked, a rule that chooses them, "
                           "or the newest of each experiment when the mission ends")
        if self.picks is not None:
            return self._picked()
        if self.rule is not None:
            return self._by_rule()
        return [{"name": WHEN_IT_ENDS_RECIPE, "from_mission": {"id": self.mission, "checkpoint": "latest"}}]

    @property
    def after(self) -> list[str]:
        """The missions the analysis runs after (a mission file's `after`)."""
        return [self.mission] if self.when_it_ends else []

    def _picked(self) -> list[dict]:
        """One recipe per distinct set of iterations (named by them:
        `at-2000-4000`, `at-19-from-2000-to-38000`; `-2` after one already
        taken), each `from_mission: {id, experiments, checkpoint: [...]}`."""
        if not self.picks:
            raise HpcError("no checkpoint was picked")
        by_iterations: dict[tuple[int, ...], list[str]] = {}
        for experiment, iterations in self.picks.items():
            if not iterations or not all(isinstance(item, int) and not isinstance(item, bool) and item >= 0
                                         for item in iterations):
                raise HpcError(f"{experiment}: the iterations picked must be whole numbers; got {list(iterations)!r}")
            by_iterations.setdefault(tuple(sorted(set(iterations))), []).append(experiment)
        names: list[str] = []
        for iterations in by_iterations:
            name = _picked_recipe_name(iterations)
            names.append(name if name not in names else
                         next(f"{name}-{n}" for n in range(2, len(names) + 2) if f"{name}-{n}" not in names))
        return [
            {"name": name, "from_mission": {"id": self.mission, "experiments": experiments, "checkpoint": list(iterations)}}
            for name, (iterations, experiments) in zip(names, by_iterations.items())]

    def _by_rule(self) -> list[dict]:
        """One recipe whose `from_mission` keeps the rule."""
        from naavik.launcher.config.schema import parse_checkpoint_rule

        checked = parse_checkpoint_rule(self.rule)
        experiments = self.experiments
        if not all(isinstance(name, str) and name for name in experiments) or len(set(experiments)) != len(experiments):
            raise HpcError(f"the experiments must be distinct names; got {list(experiments)!r}")
        origin = {"id": self.mission, **({"experiments": list(experiments)} if experiments else {}),
                  "checkpoint": checked.as_json()}
        return [{"name": BY_RULE_RECIPE, "from_mission": origin}]


def _analysis_of(session_file: Path, analysed: Analysed) -> dict:
    """A mission file's mapping that analyses `analysed` with the analysis
    session file `session_file`: `mission_draft`'s job (asking for the GPUs
    the session needs) with `analysed`'s recipes, run after what it says."""
    recipes = analysed.recipes()               # refused before the session file is read
    draft = _analysis_mission_draft(session_file)
    (job,) = draft["jobs"].values()
    job["recipes"] = recipes
    if analysed.after:
        draft["after"] = analysed.after
    return draft


def analysis_draft(session_file: Path, mission: str, picks: Mapping[str, Sequence[int]]) -> dict:
    """A mission file's mapping that analyses the checkpoints `picks` (source
    experiment -> iterations) of `mission` with the analysis session file
    `session_file` (`Analysed.recipes`: one recipe per distinct set of
    iterations). Refused (HpcError) when nothing is picked or an iteration
    is not a whole number."""
    return _analysis_of(session_file, Analysed(mission, picks=picks))


#: The most iterations a picked recipe's name lists; more are named by count and range.
_LISTED_ITERATIONS = 3


def _picked_recipe_name(iterations: Sequence[int]) -> str:
    """The name of the recipe analysing the picked `iterations` (sorted):
    each listed (`at-2000-4000`), or for more than a few, how many and from
    which to which (`at-19-from-2000-to-38000`)."""
    if len(iterations) <= _LISTED_ITERATIONS:
        return f"at-{'-'.join(map(str, iterations))}"
    return f"at-{len(iterations)}-from-{iterations[0]}-to-{iterations[-1]}"


#: The recipe of an analysis of the checkpoints a rule chooses (`Analysed.rule`).
BY_RULE_RECIPE = "checkpoints-by-rule"
#: The recipe of an analysis of a mission when it ends (`Analysed.when_it_ends`).
WHEN_IT_ENDS_RECIPE = "when-it-ends"


def analysis_by_rule_draft(session_file: Path, mission: str, rule: Mapping,
                           experiments: Sequence[str] = ()) -> dict:
    """A mission file's mapping that analyses, with the analysis session
    file `session_file`, the checkpoints of `mission` that `rule` (a
    `from_mission.checkpoint` rule: `schema.CheckpointRule`) chooses, of the
    experiments named (none: every one): one recipe whose `from_mission`
    keeps the rule, so the checkpoints it matches are chosen each time it is
    compiled. Refused (HpcError) for a mission ID or rule a mission file
    would refuse."""
    return _analysis_of(session_file, Analysed(mission, rule=rule, experiments=experiments))


def analysis_after_draft(session_file: Path, mission: str) -> dict:
    """A mission file's mapping that analyses `mission` when it ends: run
    `after` it, one recipe taking each of its experiments' newest checkpoint
    (`from_mission: {id, checkpoint: latest}`), chosen when each task starts."""
    return _analysis_of(session_file, Analysed(mission, when_it_ends=True))


@dataclass(frozen=True)
class MissionPreview:
    """What a mission file's text would launch: its experiments (the plan's
    `Task`s; empty when it does not compile) and every problem, those that
    only block launching it (`ProblemKind.LAUNCH_ONLY`: not committed as it
    is, a repository with uncommitted changes) besides."""

    experiments: tuple
    problems: tuple
    #: How a launch would take the code: `commit` or `working_tree` (the
    #: selection's `code_from`, else `schema.code_source`).
    code_from: str = "commit"
    #: What the working tree's snapshot would take, when it would run one
    #: and differs from HEAD (`Snapshot.note`); None otherwise.
    snapshot: str | None = None
    data_migration: dict | None = None


def preview_mission(mission: Mapping, path: str, *, repository_root: Path,
                    selection: HostSelection, facts_for: FactsFactory, report: Reporter,
                    jobs: Sequence[str] = (), recipes: Sequence[str] = (),
                    preview_data_migration: bool = False,
                    cancellation: Cancellation | None = None) -> MissionPreview:
    """Compile the mission file `mission` (a mapping, as its YAML says) as if
    saved at `path` (relative to the repository at `repository_root`) for
    the selected host, every check of a launch made: its experiments and its
    problems, nothing written or staged."""
    from naavik.config_files import read_yaml, writing
    from naavik.config_files.campaigns import mission_draft_problems
    from naavik.launcher.compile.compiler import Selection, compile_plan, declared_on_disk, repository_problem
    from naavik.launcher.config.schema import code_source
    from naavik.launcher.errors import PlanError, Problem, ProblemKind

    check(cancellation, "checking the mission")
    profile = load_host(selection, report)
    repository = GitRepository(Path(repository_root))
    data = writing.mapping_text(mission)
    code = code_source(profile, declared_on_disk(repository, path, data))
    code_from = code.written
    blocked = []
    # A commit runs the mission file as committed; a snapshot, as saved.
    if code_from == "commit":
        committed = repository.read(repository.resolve("HEAD"), path)
        if committed is None:
            blocked.append(f"{path} is not committed; save and commit it to launch it, or launch a "
                           "snapshot of the working tree")
        elif read_yaml(committed) != read_yaml(data):
            blocked.append(f"{path} differs from its committed version; save and commit it to launch "
                           "it, or launch a snapshot of the working tree")
    if problem := repository_problem(repository, code):
        blocked.append(problem)
    launch_only = tuple(Problem(message, ProblemKind.LAUNCH_ONLY) for message in blocked)
    # What a launch refuses before compiling (`refuse_crossing_campaigns`).
    crossing = tuple(mission_draft_problems(repository.root, path, mission))
    try:
        compiled = compile_plan(
            manifest_path=path, repository=repository, profile=profile,
            facts=facts_for(repository.root), clock=datetime.now(timezone.utc),
            manifest_data=data, preview=True,
            code_facts=code_check(repository, profile, report, cancellation=cancellation),
            selection=Selection(tuple(jobs), tuple(recipes)),
            checkpoint_facts=checkpoint_lookup(profile, report),
            preview_data_migration=preview_data_migration,
        )
    except PlanError as error:
        return MissionPreview((), crossing + tuple(error.located) + launch_only, code_from)
    snapshot = compiled.snapshot.note() if compiled.snapshot is not None and compiled.snapshot.snapshot else None
    if crossing:
        return MissionPreview((), crossing + launch_only, code_from, snapshot)
    return MissionPreview(tuple(compiled.plan.tasks), launch_only, code_from, snapshot, compiled.data_migration)


def session_host(session_file: Path, selection: HostSelection, report: Reporter):
    """The host profile a session file is launched on."""
    _, _, project = _session_project(session_file, "naavik launch --session")
    return _session_host(project, selection, report)


def _session_host(project, selection: HostSelection, report: Reporter):
    """The host a session is launched on: the selected one, else the
    project's earlier `quick_run_defaults.host`, else the hosts file's
    default."""
    if selection.host is None and project.run_defaults.target:
        selection = replace(selection, host=project.run_defaults.target)
    return load_host(selection, report)


@dataclass(frozen=True)
class SessionLaunchDefaults:
    """What launching a session runs with where nothing is chosen. A
    `walltime`, `cpus` or `memory` of None: no limit. `gpus` of None: the
    host's whole GPU pool (`gpu_pool`). `refused`: why it cannot be launched
    on the host as a session (a scheduler that needs an allocation)."""

    host: str
    #: Who says the host: `chosen`, `project` (an earlier
    #: `quick_run_defaults.host`) or `hosts_file`.
    host_from: str
    scheduler: str
    #: `commit` or `working_tree` (`schema.code_source`).
    code_from: str
    gpus: int | None
    walltime: str | None
    cpus: int | None
    memory: str | None
    #: The builtin host's pool as written: `all`, a count or the indices.
    gpu_pool: str | None = None
    refused: str | None = None


def _needs_allocation(profile, project, session: str) -> str | None:
    """Why a session is not launched directly on the host: its scheduler
    needs an allocation, which a mission file says. (A project file that
    still has `quick_run_defaults.per_experiment` is taken at its word.)"""
    if profile.scheduler == "host" or project.run_defaults.resources:
        return None
    return (f"host '{profile.name}' runs jobs with {profile.scheduler}, which needs an allocation: write a mission "
            f"file whose job says it, and launch that:\n"
            f"  base: {{config_file: {session}}}\n"
            "  jobs:\n"
            "    run:\n"
            '      per_experiment: {walltime: "02:00:00", gpus: 1, cpus: 8, memory: 64G}\n'
            f"      recipes: [{{name: session}}]")


def session_launch_defaults(session_file: Path, selection: HostSelection, report: Reporter) -> SessionLaunchDefaults:
    """What launching the session file would run with on the selected host
    where nothing else is chosen, as `compile_session_mission` resolves it;
    nothing is compiled and no host is asked."""
    from naavik.launcher.config.schema import PROJECT_FILE, code_source, declared_code, parse_resources
    from naavik.launcher.errors import Problems

    config, repository, project = _session_project(session_file, "naavik launch --session")
    profile = _session_host(project, selection, report)
    problems = Problems()
    resources = parse_resources(project.run_defaults.resources,
                                f"{PROJECT_FILE}.quick_run_defaults.per_experiment", problems)
    problems.raise_if_any()
    host_from = "chosen" if selection.host else "project" if project.run_defaults.target else "hosts_file"
    return SessionLaunchDefaults(
        profile.name, host_from, profile.scheduler, code_source(profile, declared_code(project.mission_file_keys)).written,
        None if _whole_pool(profile, project) else resources.gpus,
        resources.walltime, resources.cpus, resources.memory,
        gpu_pool=profile.scheduler_settings.describe_gpus() if profile.scheduler == "host" else None,
        refused=_needs_allocation(profile, project, config.relative_to(repository.root.resolve()).as_posix()))


@dataclass(frozen=True)
class SessionLaunchCheck:
    """What a session asks of the GPUs a launch gives it on a host: the
    fewest it runs with (`gpus_needed`: its device and its nccl processes,
    `topology.gpus_needed`), and why the GPUs it would get do not fit it
    (`problems`, as compiling the launch reports them, `topology.check_topology`)."""

    gpus_needed: int
    problems: tuple[str, ...]


#: How many of a launch's experiments are checked before launching at most
#: (`session_launch_check`): the launch checks every one.
_CHECKED_AT_MOST = 1024


def _session_mission(relative: str, project, *, overrides: Sequence[str] = (), note: str | None = None,
                     gpus: int | None = None, walltime: str | None = None,
                     override_entries: Sequence[Mapping] = (), after: Sequence[str] = (),
                     engine_options: Sequence[str] = (), analysed: "Analysed | None" = None,
                     vary: Sequence[Mapping] = (), selection_rules: Mapping | None = None) -> dict:
    """The mission a launch of the session file `relative` is, as it is
    written (`quick_run.run_manifest`; the arguments as
    `compile_session_mission` has them): what is compiled to launch it, and
    what is checked before."""
    from naavik.launcher.config.schema import PROJECT_FILE
    from naavik.launcher.services import quick_run

    return quick_run.run_manifest(
        config=relative, project=PROJECT_FILE, run_defaults=project.run_defaults,
        overrides=list(overrides), note=note, gpus=gpus, walltime=walltime,
        override_entries=override_entries, after=[*after, *(analysed.after if analysed else ())],
        engine_options=engine_options, recipes=analysed.recipes() if analysed else None, vary=vary,
        selection_rules=selection_rules)


def session_launch_check(session_file: Path, session: Mapping, selection: HostSelection, report: Reporter,
                         **launched) -> SessionLaunchCheck:
    """Check a launch of a session file against the GPUs it gives its
    experiments on the selected host. `session`: what the file makes;
    `launched`: the launch, as `compile_session_mission` takes it (`gpus`,
    `override_entries`, `vary`, `analysed` ...). The mission is the one the
    launch compiles (`_session_mission`), its jobs read as compiling reads
    them (`schema.parse_jobs`: the rest of the mission is not needed), and
    each experiment's session is made as compiling makes it
    (`compiler.recipe_sessions`), so what is checked is what would run: the
    most GPUs any experiment needs, and every one's problems, each once
    (`compiler.gpu_problems`, as compiling reports them). Nothing is
    compiled and no host is asked (a pool counted on the host is not known
    here, nor the checkpoint an analysis reads); the first
    `_CHECKED_AT_MOST` experiments are checked."""
    import itertools

    from naavik.launcher.compile.compiler import gpu_problems, recipe_sessions, with_whole_pool
    from naavik.launcher.config.schema import parse_jobs
    from naavik.launcher.config.topology import gpus_needed
    from naavik.launcher.errors import Problems
    from naavik.launcher.scheduler import get_scheduler

    config, repository, project = _session_project(session_file, "naavik launch --session")
    profile = _session_host(project, selection, report)
    relative = config.relative_to(repository.root.resolve()).as_posix()
    label = f"{SESSION_LAUNCH_LABEL}{relative}"
    problems = Problems()
    jobs = parse_jobs(_session_mission(relative, project, **launched)["jobs"], label, label, problems)
    problems.raise_if_any()
    if launched.get("gpus") is None and _whole_pool(profile, project):
        jobs = with_whole_pool(jobs)
    # A scheduler without a pool of naavik's (any but the builtin one) says none.
    pool = getattr(get_scheduler(profile.scheduler).dialect(profile.scheduler_settings), "gpu_pool", None)
    made = itertools.islice(((group, each) for group in jobs for experiment in group.experiments
                             for each in recipe_sessions(session, experiment.overrides, experiment.matrix,
                                                         experiment.selection_rules)),
                            _CHECKED_AT_MOST)
    needed, found = 0, {}
    for group, each in made:
        needed = max(needed, gpus_needed(each))
        found.update(dict.fromkeys(problem.message for problem in gpu_problems(each, group.resources, pool)))
    return SessionLaunchCheck(needed, tuple(found))


def _whole_pool(profile, project) -> bool:
    """Whether a session launched with no number of GPUs chosen gets the
    host's whole pool."""
    return profile.scheduler == "host" and not project.run_defaults.resources


def compile_session_mission(session_file: Path, selection: HostSelection, *,
                            facts_for: FactsFactory, report: Reporter,
                            overrides: Sequence[str] = (), note: str | None = None,
                            gpus: int | None = None, walltime: str | None = None,
                            fresh_env: bool = False, cancellation: Cancellation | None = None,
                            override_entries: Sequence[Mapping] = (), fetch_here: bool = True,
                            after: Sequence[str] = (), engine_options: Sequence[str] = (),
                            analysed: Analysed | None = None, vary: Sequence[Mapping] = (),
                            selection_rules: Mapping | None = None):
    """A session file as a mission of one experiment, built from its
    repository's project file: (CompiledMission, host profile).
    `override_entries`: overrides as a recipe holds them, after
    `overrides` (the command line's). `fetch_here`: data the host uploads
    is fetched on this machine when it is missing (False: only checked).
    `after`: the missions it runs after (a mission file's `after`).
    `analysed`: what this launch of an analysis session file analyses: the
    same mission (the one generated from the session file, so every such
    analysis is a launch of it), with one experiment per checkpoint
    `analysed`'s recipes choose in place of the one experiment. `vary`:
    values to vary, as a recipe holds them: an experiment per combination
    of them (of each checkpoint analysed), or of those its `selection_rules`
    (a recipe's) select."""
    from naavik.config_files.campaigns import refuse_crossing_campaigns
    from naavik.launcher.compile.compiler import compile_plan
    from naavik.launcher.config.schema import PROJECT_FILE
    from naavik.launcher.ports.targets import target_of_profile
    from naavik.launcher.services import quick_run

    check(cancellation, "compiling the mission")
    config, repository, project = _session_project(session_file, "naavik launch --session")
    root = repository.root.resolve()
    # Before any host is asked: a campaign's session reads only its own
    # campaign's and the repository's shared components.
    refuse_crossing_campaigns(root, config.relative_to(root).as_posix())
    profile = _session_host(project, selection, report)
    require_tools(*target_of_profile(profile).tools(transfer=True))
    relative = config.relative_to(root).as_posix()
    if refused := _needs_allocation(profile, project, relative):
        raise HpcError(refused)
    manifest = _session_mission(relative, project, overrides=overrides, note=note, gpus=gpus, walltime=walltime,
                                override_entries=override_entries, after=after, engine_options=engine_options,
                                analysed=analysed, vary=vary, selection_rules=selection_rules)
    label = f"{SESSION_LAUNCH_LABEL}{relative}"
    compiled = compile_plan(
        manifest_path=label, repository=repository, profile=profile,
        facts=facts_for(repository.root), clock=datetime.now(timezone.utc),
        fresh_env=fresh_env, manifest_data=quick_run.manifest_bytes(manifest),
        whole_gpu_pool=gpus is None and _whole_pool(profile, project),
        code_facts=code_check(repository, profile, report, cancellation=cancellation),
        fetch_data_here=(data_fetch(repository, profile, report, cancellation=cancellation)
                         if fetch_here else None),
        checkpoint_facts=checkpoint_lookup(profile, report))
    _report_compiled(compiled, repository, report)
    where = ("--host" if selection.host else "quick_run_defaults.host of the project file, an earlier key"
             if project.run_defaults.target else "default_host")
    (group,) = compiled.manifest.groups
    report.info(f"host: {profile.name} ({where}); {group.resources.describe()}")
    return CompiledMission(compiled, repository, label), profile


@dataclass
class LaunchPlan:
    """A mission compiled to launch: a session file as a mission of one
    experiment (`prepare_session_launch`) or a mission file
    (`prepare_mission_launch`); then `launch_prepared`."""

    mission: CompiledMission
    profile: Any
    #: The prepare call that made this plan, made again (with a reporter).
    again: Callable[[Reporter], "LaunchPlan"] = field(kw_only=True, repr=False, compare=False)
    #: The mission file launched (the repository's path); None: a session file.
    mission_file: str | None = field(default=None, kw_only=True)

    @property
    def would_do(self) -> tuple[str, ...]:
        """What launching would do, as it is told: the code, the host, the
        mission file, each experiment's config and each job's resources
        (not what is made from the mission's id, which is made from the
        time: its folder, and the sessions folder in each config)."""
        plan = self.mission.plan
        jobs = []
        for node in plan.nodes:
            resources = node.resources
            shown = ("" if resources is None else
                     f": {resources.describe_gpus()}, {resources.cpus or '-'} CPU(s), "
                     f"{resources.memory or '-'} memory, {resources.walltime or '-'} walltime")
            jobs.append(f"job {node.id}{shown}")
        return (f"code {plan.sha}", f"on {plan.profile}", f"mission file {plan.manifest_hash}",
                *(f"{task.name} (config {_own_config_hash(task.config)})" for task in plan.tasks),
                *jobs)


def _own_config_hash(config: dict) -> str:
    """An experiment config's hash without what the framework sets in it
    for the mission (`address.FRAMEWORK_OWNED`: the sessions folder, in the
    mission's folder)."""
    import copy

    from naavik.config_files import SESSIONS_KEY
    from naavik.config_files.address import FRAMEWORK_OWNED
    from naavik.launcher.names import hash_value

    own = copy.deepcopy(config)
    for session in own.get(SESSIONS_KEY, [own]):
        for path in FRAMEWORK_OWNED:
            parent = session
            for key in path[:-1]:
                parent = parent.get(key) if isinstance(parent, dict) else None
            if isinstance(parent, dict):
                parent.pop(path[-1], None)
    return hash_value(own)


def prepare_session_launch(session_file: Path, selection: HostSelection, *, facts_for: FactsFactory,
                           report: Reporter, override_entries: Sequence[Mapping] = (),
                           note: str | None = None, gpus: int | None = None,
                           walltime: str | None = None, fresh_env: bool = False,
                           fetch_here: bool = True, engine_options: Sequence[str] = (),
                           analysed: Analysed | None = None, vary: Sequence[Mapping] = (),
                           selection_rules: Mapping | None = None) -> LaunchPlan:
    """What launching a session file (with `override_entries`, as a recipe
    holds them) as a mission of one experiment (`analysed`: an analysis
    session file, of one per checkpoint it analyses; `vary`: of one per
    combination of the values varied, as a recipe holds them, that
    `selection_rules`, a recipe's, selects) would do:
    compiled with every check, nothing staged (`compile_session_mission`)."""
    def prepare(report: Reporter) -> LaunchPlan:
        mission, profile = compile_session_mission(
            session_file, selection, facts_for=facts_for, report=report, note=note, gpus=gpus,
            walltime=walltime, fresh_env=fresh_env, override_entries=override_entries,
            fetch_here=fetch_here, engine_options=engine_options, analysed=analysed, vary=vary,
            selection_rules=selection_rules)
        return LaunchPlan(mission, profile, again=prepare)

    return prepare(report)


def prepare_mission_launch(mission_file: Path, selection: HostSelection, *,
                           facts_for: FactsFactory, report: Reporter,
                           jobs: Sequence[str] = (), recipes: Sequence[str] = (),
                           fresh_env: bool = False, fetch_here: bool = True) -> LaunchPlan:
    """What launching a committed mission file (`jobs` / `recipes`: part of
    it) would do, as `naavik launch MISSION_FILE` compiles it: every check,
    nothing staged."""
    def prepare(report: Reporter) -> LaunchPlan:
        profile = load_host(selection, report)
        mission = compile_mission(mission_file, profile, facts_for=facts_for, report=report,
                                  jobs=jobs, recipes=recipes, fresh_env=fresh_env,
                                  fetch_here=fetch_here)
        return LaunchPlan(mission, profile, again=prepare, mission_file=mission.label)

    return prepare(report)


def launch_prepared(plan: LaunchPlan, *, review=None, report: Reporter, content_of: UploadContents,
                    cancellation: Cancellation | None = None) -> LaunchResult:
    """Launch a prepared mission: compiled again first (PlanChanged, nothing
    staged, when it would now do something else: the code, a config, the
    host changed), then `launch_mission` (which checks the upload sources
    with `content_of`)."""
    from naavik.launcher.actions.preparing import prepared_again

    check(cancellation, "compiling the mission again")
    plan = prepared_again(plan, report, subject=plan.mission.label)
    return launch_mission(plan.profile, plan.mission, review=review, report=report,
                          content_of=content_of, cancellation=cancellation)


#: A session launch's receipt `manifest`: this, then the session file's
#: path from the repository's root (a mission's is its file's path).
SESSION_LAUNCH_LABEL = "naavik launch --session "

#: Earlier names (a session file was the only thing the bridge launched).
SessionLaunchPlan = LaunchPlan
launch_session = launch_prepared


@dataclass(frozen=True)
class RecipeExperiments:
    """How many experiments a recipe of a mission file makes, read from the
    file alone (`recipe_experiments`)."""

    #: The combinations of its `vary` values (1: it varies nothing), and how many run (`selection_rules`).
    combinations: int
    combinations_run: int
    #: Those of every session file it runs; None: an experiment per checkpoint it takes (`from_mission`),
    #: which only compiling it knows.
    experiments: int | None


def recipe_experiments(mission: Mapping) -> dict[str, tuple[RecipeExperiments, ...]]:
    """How many experiments each recipe of each job of the mapping `mission`
    makes, in the recipes' order. What cannot be read is left out (an entry
    of `recipes` that is no mapping) or counted as not there (a `vary` row):
    compiling says why."""
    from naavik.launcher.config.selection_rules import vary_combinations

    def of(recipe: Mapping) -> RecipeExperiments:
        found = vary_combinations(recipe.get("vary"), recipe.get("selection_rules"), most=0)
        files = recipe.get("config_files")
        several = len(files) if isinstance(files, list) and files else 1
        return RecipeExperiments(found.total, found.running,
                                 None if recipe.get("from_mission") is not None else found.running * several)

    jobs = mission.get("jobs")
    return {str(name): tuple(of(recipe) for recipe in listed if isinstance(recipe, Mapping))
            for name, job in (jobs.items() if isinstance(jobs, Mapping) else ())
            for listed in [job.get("recipes") if isinstance(job, Mapping) else None] if isinstance(listed, list)}


@dataclass(frozen=True)
class MissionFileView:
    """A mission file as the control room shows it: a regular one (a file of
    the repository whose top lists `jobs`) as written, or one generated from a
    session file launched by itself, as a launch of it with no choices would
    generate it now."""

    #: From the repository's root: the mission file's, or for a generated
    #: one the session file's (it is named by the session file).
    path: str
    #: The hash of `text` (what a save over a regular one expects).
    sha256: str
    #: Its text: as written, or as generated (`generated_mission_text`).
    text: str
    #: The mapping its text says.
    mission: dict
    #: The version a launch of it now would record (`mission_file_version`:
    #: for a generated one the session file's); None: it cannot be known.
    version: str | None
    #: The session file it is generated from; None: a regular mission file.
    generated_from: str | None = None

    @property
    def recipe_experiments(self) -> dict[str, tuple[RecipeExperiments, ...]]:
        """How many experiments each recipe makes, by its job (`recipe_experiments`)."""
        return recipe_experiments(self.mission)


def mission_file_view(repository_root: Path, file: Path, *, graph=None) -> MissionFileView:
    """The mission file `file` (inside `repository_root`): a regular mission
    file, or the one generated from it when it is a session file. Refused
    (NotFound) when it is neither, saying what it is. `graph`: the
    repository's config file graph, when the caller has it read already."""
    import hashlib

    from naavik.config_files import read_yaml
    from naavik.config_files.graph import MISSION, OTHER, SESSION, read_config_file_graph
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
    from naavik.launcher.errors import NotFound
    from naavik.launcher.services.mission_file_versions import content_version

    root, resolved = Path(repository_root).resolve(), Path(file).resolve()
    if not resolved.is_relative_to(root):
        raise NotFound(f"{file} is not inside the repository {root}")
    path = resolved.relative_to(root).as_posix()
    found = (graph or read_config_file_graph(root, REPOSITORY_KINDS)).file(path)
    if found is None or found.kind not in (MISSION, SESSION):
        what = ("not one of the repository's config files" if found is None
                else "none of the kinds of config file" if found.kind == OTHER else f"a {found.kind} file")
        reason = f" ({found.problem})" if found is not None and found.problem else ""
        raise NotFound(f"{path} is neither a mission file nor a session file: it is {what}{reason}")
    data = resolved.read_bytes()
    version = content_version(str(root), data)
    if found.kind == SESSION:
        mission = mission_draft(resolved)
        text = generated_mission_text(mission)
        return MissionFileView(path=path, sha256=hashlib.sha256(text.encode()).hexdigest(), text=text,
                               mission=mission, version=version, generated_from=path)
    mission = read_yaml(data)
    return MissionFileView(path=path, sha256=hashlib.sha256(data).hexdigest(), text=data.decode("utf-8"),
                           mission=mission if isinstance(mission, dict) else {}, version=version)


def generated_mission_files(repository_root: Path, *, receipts_dir: Path | None, graph=None) -> list[str]:
    """The repository's session files launched by themselves from it (each
    names the mission file generated from it), the one launched last first.
    A session file never launched by itself generates none (else every
    session would be a mission). `graph`: as `mission_file_view` takes it."""
    from naavik.config_files.campaigns import generated_from
    from naavik.config_files.graph import SESSION, read_config_file_graph
    from naavik.launcher.actions.listing import launched_files
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS

    root = Path(repository_root).resolve()
    sessions = {item.path for item in (graph or read_config_file_graph(root, REPOSITORY_KINDS)).of_kind(SESSION)}
    return [item.path for item in launched_files(receipts_dir=receipts_dir, repository=root)
            if item.path in sessions and generated_from(item.newest.receipt) == item.path]


def mission_files(repository_root: Path) -> list[str]:
    """The mission files of the repository at `repository_root`, as its
    config file graph has them: every working-tree `.yaml` / `.yml` file
    (tracked, or untracked and not ignored) whose top lists `jobs`
    (earlier: `groups`), relative to its root."""
    from naavik.config_files.graph import MISSION, read_config_file_graph
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS

    graph = read_config_file_graph(repository_root, REPOSITORY_KINDS)
    return [item.path for item in graph.of_kind(MISSION)]


def save_mission_file(repository_root: Path, path: str, mission: Mapping, *,
                      expected_sha256: str | None, history: "naavik.config_files.versions.History | None" = None) -> str:
    """Write the mapping `mission` as the mission file `path` (relative to
    the repository at `repository_root`): a new file, or the existing
    mission file whose content's hash is `expected_sha256` (as read),
    changed only where it differs, its comments kept
    (`writing.write_mapping`; a selection rule's number as its `vary` row has
    it, `1.0` or `1`, a draft edited in a browser having one kind). A draft
    may have problems (preview says them); it must list `jobs`. Never commits. `history`: how the save is
    recorded in the repository's mission file history
    (`config_files.versions.recording`; None: not recorded). Returns the
    content's sha256."""
    from naavik.config_files import versions, writing
    from naavik.config_files import read_yaml
    from naavik.launcher.config.config_file_kinds import is_mission_mapping
    from naavik.launcher.config.selection_rules import with_rule_values_as_varied
    from naavik.launcher.errors import Location, PlanError, Problem, ProblemKind

    target = Path(repository_root, path)
    if not is_mission_mapping(mission):
        raise PlanError([Problem("a mission file lists its jobs under 'jobs'", ProblemKind.MISSING_KEY,
                                 Location(path=("jobs",)))])
    if target.exists():
        try:
            top = read_yaml(target.read_bytes())
        except yaml.YAMLError:
            top = None
        if not is_mission_mapping(top):
            raise PlanError([Problem(f"{path} exists and is not a mission file; only a mission "
                                     "file is written over", ProblemKind.CONFLICT, Location(file=path))])
    target.parent.mkdir(parents=True, exist_ok=True)
    with versions.recording(repository_root, versions.MISSION_FILES, [str(target)], history,
                            summary=f"edited {path}" if target.exists() else f"new mission {path}"):
        return writing.write_mapping(target, mission, expected_sha256=expected_sha256,
                                     numbers_as=with_rule_values_as_varied)


@dataclass(frozen=True)
class MissionFileVersion(Version):
    """A version of a mission file in its history (`config_files.versions`),
    with the launches that ran the file as it has it."""

    #: The launches (by name, the newest first) whose mission file version
    #: (`services.mission_file_versions`) is this version's content.
    launches: tuple[str, ...] = ()


def mission_file_history(repository_root: Path, path: str, *, limit: int = 100, before: str | None = None,
                         receipts_dir: Path | None = None) -> list[MissionFileVersion]:
    """The versions of the mission file `path` (from the repository's root)
    in the repository's mission file history, newest first (at most `limit`,
    older than `before` when given), each with the launches made from here
    that ran it; nothing is asked of a host."""
    from dataclasses import fields

    from naavik.config_files import versions
    from naavik.launcher.services import batches as listing
    from naavik.launcher.services.mission_file_versions import content_version, version_of
    from naavik.launcher.services.receipt import default_receipts_dir

    found = versions.history(repository_root, versions.MISSION_FILES, file=path, limit=limit, before=before)
    views = listing.select(listing.load_receipts(str(receipts_dir or default_receipts_dir())),
                           launched_file=path, repository=Path(repository_root))
    ran: dict[str, list[str]] = {}
    for view in views:
        if (launched := version_of(view.receipt)) is not None:
            ran.setdefault(launched, []).append(view.batch_id)
    result = []
    for item in found:
        launches: tuple[str, ...] = ()
        if ran:
            data = versions.content(repository_root, versions.MISSION_FILES, item.id, path)
            launches = tuple(ran.get(content_version(str(repository_root), data), ())) if data is not None else ()
        result.append(MissionFileVersion(**{each.name: getattr(item, each.name) for each in fields(item)},
                                         launches=launches))
    return result


def _told(review, report: Reporter):
    """`review` (None: `submit.within_upload_limit`), after the summary is
    reported."""
    from naavik.launcher.services.submit import within_upload_limit

    decide = review or within_upload_limit

    def reviewed(plan, summary) -> bool:
        for line in summary.lines(plan.batch_id):
            report.info(line)
        return decide(plan, summary)

    return reviewed


@dataclass(frozen=True)
class AfterMission:
    """A mission another runs after, and its jobs still queued or running
    (those the new one's jobs wait for; none: it ended)."""

    mission: str
    jobs: tuple[str, ...]


def jobs_to_wait_for(profile, after: Sequence[str], *, receipts_dir: Path | None = None,
                     report: Reporter) -> list[AfterMission]:
    """For a mission that runs after `after` (mission ids) on `profile`'s
    host: each one's jobs not yet ended, which the new mission's jobs wait
    for (the scheduler's "after these succeeded"). HpcError when one has no
    receipt here, was launched elsewhere (job references mean nothing on
    another host), or has an experiment that ended other than done
    (failed, interrupted, cancelled...): it did not succeed, so the new one
    must not run after it."""
    from naavik.launcher.actions.listing import mission_status
    from naavik.launcher.actions.receipts import load_receipt, queued_states
    from naavik.launcher.errors import NotFound
    from naavik.launcher.ports.targets import target_of_profile
    from naavik.launcher.scheduler import get_scheduler
    from naavik.launcher.services.launch_place import launch_place
    from naavik.launcher.services.status import TERMINAL_STATES

    found = []
    here = target_of_profile(profile)
    executor = host_ports(profile, report)["executor"] if after else None
    for mission in after:
        try:
            _, receipt = load_receipt(mission, receipts_dir)
        except NotFound:
            raise HpcError(f"after: {mission} has no receipt on this machine; a mission runs after "
                           "launches made from here") from None
        if receipt.get("status") != "submitted":
            raise HpcError(f"after: {mission} was not submitted ({receipt.get('status')})")
        place = launch_place(receipt)
        if place.target != here or receipt.get("scheduler", profile.scheduler) != profile.scheduler:
            raise HpcError(f"after: {mission} was launched on another host; a mission runs after "
                           f"launches on its own host ({profile.name})"
                           + (f": it {place.refusal}" if place.problem else ""))
        status = mission_status(mission, receipts_dir=receipts_dir, selection=HostSelection(), report=report)
        if status.rows is None:
            raise HpcError(f"after: {mission}: {status.problem}")
        if ended := [row for row in status.experiments if not row.in_queue and row.state != "done"]:
            raise HpcError(f"after: {len(ended)} experiment(s) of {mission} ended without succeeding ("
                           + ", ".join(f"{row.name}: {row.state}" for row in ended[:5])
                           + (" ..." if len(ended) > 5 else "")
                           + "), so a mission after it must not run; resume or fix it first")
        live = queued_states(get_scheduler(profile.scheduler), executor, receipt)
        refs = [node["job_ref"] for node in receipt["nodes"].values() if node.get("job_ref")]
        waiting = tuple(ref for ref in refs if any(
            state not in TERMINAL_STATES and (element == ref or element.startswith(f"{ref}_"))
            for element, state in live.items()))
        found.append(AfterMission(mission, waiting))
    return found


@dataclass(frozen=True)
class MissionChain:
    """Which missions `mission` runs after (as its receipt records them,
    with the jobs it waited for), and which missions launched from this
    machine run after it (their ids, newest first)."""

    mission: str
    after: tuple[AfterMission, ...]
    runs_after_it: tuple[str, ...]


def mission_chain(mission: str, *, receipts_dir: Path | None = None) -> MissionChain:
    """`mission`'s place among the missions run after one another, read from
    the receipts here (nothing on its host)."""
    from naavik.launcher.actions.receipts import load_receipt
    from naavik.launcher.services.batches import load_receipts
    from naavik.launcher.services.launch_graph import RUNS_AFTER, launch_graph

    path, receipt = load_receipt(mission, receipts_dir)
    mission_id = receipt["batch_id"]
    after = tuple(AfterMission(entry["mission"], tuple(entry["jobs"])) for entry in receipt.get("after", []))
    graph = launch_graph(load_receipts(str(path.parent)))                 # newest first
    named_by = graph.in_edges(mission_id, [RUNS_AFTER.name]) if mission_id in graph else ()
    followers = [graph.node(source).data.batch_id for source in dict.fromkeys(edge.source for edge in named_by)]
    return MissionChain(mission_id, after, tuple(followers))


def _missing_programs(profile, plan, manifest, ports, bundle, report: Reporter) -> list[str]:
    """The programs launching needs on the host and it does not have."""
    from naavik.launcher.ports.targets import target_of_profile
    from naavik.launcher.services.artifacts import EnvironmentCache, missing_build_tools

    problems = []
    target = target_of_profile(profile)
    copies = manifest.source_strategy == "bundle" or any(item.kind == "upload" for item in plan.artifacts)
    if copies and not target.is_local and ports["executor"].run(["sh", "-c", "command -v rsync"]).status != 0:
        problems.append(f"rsync is not installed on {target}; code and data are copied there with it "
                        "(install it, e.g. `apt install rsync` or `conda install -c conda-forge rsync`)")
    environment = EnvironmentCache(plan, ports["filesystem"], ports["executor"])
    if profile.env.build_tools and not environment.ready():
        missing = missing_build_tools(profile, ports["executor"])
        # A job of a scheduler with compute nodes may find what the machine
        # reached here does not have.
        if plan.node("setup").location == "job" and not bundle.jobs_run_on_target:
            for problem in missing:
                report.note(f"{problem} (looked for where you log in; the environment is built on a compute node)")
        else:
            problems += missing
    return problems


#: `content_of(local path, report)`: the `ContentSummary` of a copy from this
#: machine, telling `report` how far its walk is (the workstation's:
#: `naavik.launcher.__main__.check_upload_source`).
UploadContents = Callable[[str, Reporter], Any]


def check_upload_sources(plan, content_of: UploadContents, report: Reporter,
                         cancellation: Cancellation | None = None):
    """The launch step that works out the content of each copy still without
    its key (`compile.data.resolve_upload_contents`): a copy from this
    machine by `content_of`, a checkpoint copy where its checkpoint is
    (`services.checkpoint_copies.read_checkpoint_contents`), saying what it
    found; `plan` with the keys filled in."""
    from naavik.launcher.actions.reporting import format_size
    from naavik.launcher.compile.data import resolve_upload_contents, upload_name
    from naavik.launcher.services.checkpoint_copies import held_on, read_checkpoint_contents

    def checked(local: str):
        check(cancellation, f"checking the upload source {local}")
        report.progress(f"checking the upload source {local} (its content key)")
        summary = content_of(local, report)
        report.info(f"upload source {local}: {summary.files:,} file(s), {format_size(summary.size)}, "
                    f"content key {summary.key[:12]}")
        return summary

    def checkpoints(copies):
        check(cancellation, "reading the checkpoints to copy")
        hosts = sorted({str(held_on(copy)) for copy in copies})
        report.progress(f"reading the {len(copies)} checkpoint(s) to copy (their content keys) on "
                        f"{', '.join(hosts)}")
        contents = read_checkpoint_contents(
            copies, lambda host: target_ports(host, report, cancellation=cancellation).executor)
        for copy in copies:
            content = contents[copy.location]
            report.info(f"{upload_name(copy)}: {content.files:,} file(s), {format_size(content.size)}, "
                        f"content key {content.key[:12]}")
        return contents

    return resolve_upload_contents(plan, checked, checkpoints)


def launch_mission(profile, mission: CompiledMission, *, review=None, report: Reporter,
                   content_of: UploadContents, cancellation: Cancellation | None = None) -> LaunchResult:
    """Stage and submit a compiled mission. First, once the host can run it,
    the content of each copy from this machine is worked out
    (`check_upload_sources`: `content_of(local path, report)`, a walk of its
    files) and filled into the plan, so what is staged and recorded holds
    the real keys. The summary (experiments, jobs,
    uploads) is reported once the uploads are known; then `review(plan,
    summary) -> bool` decides whether to submit (None: unless the uploads
    are over the host's limit, `submit.within_upload_limit`). An error (and an
    interrupt) raised once the receipt exists carries it as `.receipt`.
    Cancelled, it stops before staging, at the review, before an upload, or
    while a step runs on the login node, which is stopped
    (OperationCancelled, the receipt saying so); once a job is submitted it
    runs to the end, as an interrupt does."""
    from naavik.launcher.remote.runtime import current_process_owner
    from naavik.launcher.ports.targets import target_of_profile
    from naavik.launcher.scheduler import get_scheduler
    from naavik.launcher.services.checkpoint_copies import fetch_checkpoint_here
    from naavik.launcher.services.evaluation import enabled as code_check_enabled
    from naavik.launcher.services.staging import SourceStager
    from naavik.launcher.services.submit import submit

    check(cancellation, "staging the mission")
    plan = mission.plan
    for note in plan.notes:
        report.note(note)
    if mission.compiled.code is not None:
        report.info(mission.compiled.code.describe())
    ports = host_ports(profile, report, cancellation)
    bundle = get_scheduler(profile.scheduler)
    manifest = mission.compiled.manifest
    problems = (bundle.target_check(ports["executor"], profile.scheduler_settings, plan)
                if bundle.target_check is not None else [])
    problems += _missing_programs(profile, plan, manifest, ports, bundle, report)
    if problems:
        raise HpcError("the host cannot run this mission:\n  " + "\n  ".join(problems))
    after = jobs_to_wait_for(profile, manifest.after, report=report) if manifest.after else []
    for item in after:
        report.info(f"after {item.mission}: " + (f"waits for job(s) {', '.join(item.jobs)}" if item.jobs
                                                 else "it has ended; nothing to wait for"))
    plan = check_upload_sources(plan, content_of, report, cancellation)
    repository = mission.repository
    snapshot_info = {}
    if plan.base_sha:
        # Kept before anything is staged: the commit that runs stays reachable,
        # whatever happens to the launch.
        ref = repository.keep_snapshot(plan.sha, plan.batch_id)
        snapshot_info = {"base_sha": plan.base_sha, "snapshot": True, "snapshot_ref": ref}
        report.info(f"snapshot {plan.sha[:12]} kept as {ref} (git diff {plan.base_sha[:12]} {ref})")
    stager = SourceStager(repository, ports["executor"], ports["transfer"],
                          manifest.source_strategy, manifest.source_url)
    receipt = submit(
        plan, manifest.raw, stager=stager, filesystem=ports["filesystem"],
        executor=ports["executor"], submitter=ports["submitter"],
        transfer=ports["transfer"], probe=ports["probe"], owner=current_process_owner(),
        upload_limit=profile.upload_limit, review=_told(review, report), progress=report.progress,
        cancellation=cancellation, holder=report.client, created=lambda receipt: report.mission(receipt.data["batch_id"]), after=tuple(ref for item in after for ref in item.jobs),
        fetch_first=lambda copy: fetch_checkpoint_here(
            copy, lambda host: target_ports(host, report, cancellation=cancellation), progress=report.progress,
            raise_if_cancelled=lambda: check(cancellation, f"fetching {copy.source}")),
        receipt_info={
            **target_of_profile(profile).receipt_fields(),
            **snapshot_info,
            "code_check": "done" if code_check_enabled() else "skipped",
            "repository": str(repository.root),
            "manifest": mission.label,
            **_mission_file_version(repository, plan.sha, mission.label),
            **_generated_mission_file(mission.label, manifest.raw),
            **_what_ran(mission, plan),
            **({"description": plan.description} if plan.description else {}),
            **({"selection": plan.selection} if plan.selection else {}),
            **({"after": [{"mission": item.mission, "jobs": list(item.jobs)} for item in after]}
               if after else {}),
            "submitted_from": socket.gethostname(),
        },
    )
    # Said where it matters, once per launch: every session file sets
    # sessions_dir, and a mission puts each experiment's sessions elsewhere.
    notes = [f"each experiment's sessions are in {plan.batch_dir}/tasks/<experiment>/"
             "sessions: a mission sets session_config.sessions_dir; the session file's "
             "value is not used"]
    return LaunchResult(receipt, setup_notes(receipt.data, plan) + notes)


def setup_notes(receipt: dict, plan) -> list[str]:
    """What still runs on the host before the experiments when a launch has
    handed it over: its setup and prepare steps, where, and how to follow
    them (the launch never waits for them)."""
    if receipt.get("status") != "submitted":
        return []
    steps = [node for node in plan.nodes if node.kind in ("setup", "prepare")
             and receipt["nodes"][node.id]["status"] == "submitted"]
    if not steps:
        return []
    where = ", ".join(f"{node.id} ({'on the login node' if node.location == 'login' else 'as a job'})"
                      for node in steps)
    return [f"the launch handed over {where}; they run on the host before the experiments. Follow them: "
            f"naavik status {plan.batch_id} (a step's output: naavik logs {plan.batch_id} STEP)"]
