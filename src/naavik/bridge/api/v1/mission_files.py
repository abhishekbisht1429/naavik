"""The repository's mission files (`actions.missions`): listed, read,
previewed as a draft (the experiments it would launch on a host and every
problem, before it is saved or committed) and saved, its comments kept.

Every path is the repository's, checked inside it (security rule 7): a
mission file is written only as a `.yaml` / `.yml` file there, never the
project file or `.git/`, and an existing file only when it is a mission
file and `expected_sha256` is its content's hash as read. The bridge never
commits: a saved mission file is launched once it is committed."""

from __future__ import annotations

from typing import Any, Literal

import yaml
from fastapi import APIRouter, Request

from naavik.bridge.api.errors import ErrorProblem
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.configs import (
    CodeFrom, SavingHistory, _config_file, _config_file_graph, _existing, _problems, _root, _shown, history_for, saved,
    writable_path)
from naavik.bridge.api.v1.routing import FromDomain, Reading, Reported, domain_route

router = APIRouter(tags=["mission files"])


class MissionFileList(FromDomain):
    #: The regular mission files: paths relative to the repository.
    items: list[str]
    #: The generated ones: each named by the session file it is generated
    #: from, launched by itself from here (`actions.missions.
    #: generated_mission_files`), the one launched last first.
    generated_mission_files: list[str] = []


@domain_route(router, "/mission-files", MissionFileList)
def mission_files(request: Request):
    """The repository's mission files: every `.yaml` / `.yml` file of its
    working tree whose top lists `jobs`; and the generated ones, of its
    session files launched by themselves."""
    from naavik.launcher.actions.missions import generated_mission_files
    from naavik.launcher.actions.missions import mission_files as listed

    root = _root(request)
    return MissionFileList(items=listed(root), generated_mission_files=generated_mission_files(
        root, receipts_dir=None, graph=_config_file_graph(request)))


class RecipeExperimentsView(FromDomain):
    """How many experiments a recipe makes (`actions.missions.RecipeExperiments`)."""

    #: The combinations of its `vary` values, and how many of them run (`selection_rules`).
    combinations: int
    combinations_run: int
    #: None: one per checkpoint it takes, which only compiling it knows.
    experiments: int | None


class MissionFileView(FromDomain):
    """A mission file (`actions.missions.MissionFileView`): a regular one as
    written, or one generated from a session file launched by itself, as a
    launch of it with no choices would generate it now. Its text, its
    content's hash (what a save over a regular one expects) and the mapping
    its YAML says (what a draft edits)."""

    #: From the repository's root (a generated one's: its session file's).
    path: str
    sha256: str
    text: str
    mission: dict[str, Any]
    #: The version a launch of it now would record (the ID Git gives its
    #: content, a generated one's session file's; `Mission.mission_file_version`);
    #: None when it cannot be known.
    version: str | None = None
    #: The session file it is generated from; None: a regular mission file.
    generated_from: str | None = None
    #: How many experiments each recipe makes, by job, in the recipes' order.
    recipe_experiments: dict[str, list[RecipeExperimentsView]] = {}


@domain_route(router, "/mission-draft/{path:path}", dict[str, Any])
def mission_draft(path: str, request: Request):
    """A new mission file's mapping that runs the session file `path` as it
    is (`actions.missions.mission_draft`: as `naavik launch --session`
    makes it, its job named as a new file's, `FIRST_JOB`), for the builder
    to start from."""
    from naavik.launcher.actions.missions import FIRST_JOB, mission_draft as drafted

    root = _root(request)
    return drafted(_existing(_config_file(path, root), path), job_name=FIRST_JOB)


class AnalysisPicks(ApiModel):
    """Checkpoints of `mission` picked to analyse with the analysis session
    file `session_file` (the repository's): source experiment -> iterations."""

    session_file: str
    mission: str
    picks: dict[str, list[int]]


@router.post("/mission-draft/analysis", response_model=dict[str, Any])
def analysis_draft(body: AnalysisPicks, request: Request) -> Any:
    """A new mission file's mapping analysing the picked checkpoints
    (`actions.missions.analysis_draft`), for the builder to start from."""
    from naavik.launcher.actions.missions import analysis_draft as drafted

    root = _root(request)
    return drafted(_existing(_config_file(body.session_file, root), body.session_file), body.mission,
                   body.picks)


class AnalysisByRule(ApiModel):
    """The checkpoints of `mission` a rule chooses, to analyse with the
    analysis session file `session_file` (the repository's)."""

    session_file: str
    mission: str
    #: A `from_mission.checkpoint` rule: some of multiple_of, at_least,
    #: at_most, latest (`schema.CheckpointRule`), checked as a mission file's is.
    rule: dict[str, Any]
    #: The experiments it chooses from; none: every one.
    experiments: list[str] = []


@router.post("/mission-draft/analysis-by-rule", response_model=dict[str, Any])
def analysis_by_rule_draft(body: AnalysisByRule, request: Request) -> Any:
    """A new mission file's mapping analysing the checkpoints a rule
    chooses, the rule kept in it (`actions.missions.analysis_by_rule_draft`),
    for the builder to start from."""
    from naavik.launcher.actions.missions import analysis_by_rule_draft as drafted

    root = _root(request)
    return drafted(_existing(_config_file(body.session_file, root), body.session_file), body.mission,
                   body.rule, body.experiments)


class AnalysisAfter(ApiModel):
    """An analysis of a mission when it ends: the analysis session file and
    the mission."""

    session_file: str
    mission: str


@router.post("/mission-draft/analysis-after", response_model=dict[str, Any])
def analysis_after_draft(body: AnalysisAfter, request: Request) -> Any:
    """A new mission file's mapping analysing a mission when it ends
    (`actions.missions.analysis_after_draft`), for the builder to start from."""
    from naavik.launcher.actions.missions import analysis_after_draft as drafted

    root = _root(request)
    return drafted(_existing(_config_file(body.session_file, root), body.session_file), body.mission)


@domain_route(router, "/mission-files/{path:path}", MissionFileView)
def mission_file(path: str, request: Request):
    """A mission file of the repository: a regular one as written, or for a
    session file the one generated from it (`generated_from`); 404 for a
    file that is neither."""
    from naavik.launcher.actions.missions import mission_file_view

    root = _root(request)
    file = _existing(writable_path(path, root), path)
    return mission_file_view(root, file, graph=_config_file_graph(request))


class Draft(ApiModel):
    """A mission file's mapping as it would be saved at `path` (the
    repository's), previewed for `host` (None: the default one); `jobs` /
    `recipes` select part of it, as `naavik launch --job/--recipe` do;
    `code_from` takes the code as `naavik launch --code-from` does (None:
    as `code_to_run` says)."""

    path: str
    mission: dict[str, Any]
    host: str | None = None
    jobs: list[str] = []
    recipes: list[str] = []
    code_from: CodeFrom | None = None
    preview_data_migration: bool = False


class VariantEntry(ApiModel):
    #: As a mission file writes it: `{component?, path}`.
    address: dict[str, Any]
    value: Any


class PreviewedExperiment(FromDomain):
    """An experiment the draft would launch (the plan's `Task`)."""

    name: str
    group: str
    experiment: str
    variant: list[VariantEntry]
    config_file: str | None
    #: The checkpoint it analyses (a recipe with `from_mission`): {mission,
    #: experiment, checkpoint, iteration, into, variant}; None otherwise.
    source: dict[str, Any] | None = None


class DatasetMigrationDelivery(ApiModel):
    address: str
    old_destination: str
    new_destination: str | None
    session_value: str
    datasets: dict[str, Any]
    dataset_preparations: dict[str, Any]
    review: str | None


class DatasetMigrationPreview(ApiModel):
    host: str
    data_sources_file: str
    deliveries: list[DatasetMigrationDelivery]
    warnings: list[str]


class Preview(Reported):
    """The experiments a draft would launch (none when it does not compile)
    and every problem, located; `launch_only` ones block only launching it
    (not committed as it is, uncommitted changes)."""

    experiments: list[PreviewedExperiment]
    problems: list[ErrorProblem]
    #: How a launch would take the code: `commit` or `working_tree`.
    code_from: CodeFrom
    #: What the working tree's snapshot would take, when a launch would run
    #: one and it differs from HEAD; None otherwise.
    snapshot: str | None = None
    data_migration: DatasetMigrationPreview | None = None


@router.post("/mission-files/preview", response_model=Preview)
def preview(draft: Draft, request: Request) -> Any:
    """What a draft would launch on a host, every check of a launch made;
    nothing written, staged or launched."""
    from naavik.launcher.__main__ import WorkstationFacts
    from naavik.launcher.actions.hosts import HostSelection
    from naavik.launcher.actions.missions import preview_mission

    root = _root(request)
    file = writable_path(draft.path, root)
    reading = Reading()
    found = preview_mission(draft.mission, file.relative_to(root).as_posix(), repository_root=root,
                            selection=HostSelection(host=draft.host, code_from=draft.code_from), facts_for=WorkstationFacts,
                            report=reading.arguments["report"], jobs=draft.jobs, recipes=draft.recipes,
                            preview_data_migration=draft.preview_data_migration)
    return Preview(experiments=[PreviewedExperiment.model_validate(task) for task in found.experiments],
                   problems=_problems(found.problems, root), code_from=found.code_from,
                   snapshot=found.snapshot, warnings=reading.warnings,
                   data_migration=(DatasetMigrationPreview.model_validate(found.data_migration)
                                   if found.data_migration is not None else None))


#: The most combinations of a recipe listed: more are only counted.
MOST_COMBINATIONS = 1000


class VaryingRecipe(ApiModel):
    """What a recipe varies and which combinations it selects, as a mission
    file holds them (`selection_rules` None: every one)."""

    vary: list[dict[str, Any]]
    selection_rules: dict[str, Any] | None = None


class RuleAtView(FromDomain):
    #: `select_only_with` or `skip_combinations_with`.
    list: Literal["select_only_with", "skip_combinations_with"]
    index: int


class CombinationView(FromDomain):
    """One combination (`selection_rules.Combination`)."""

    #: One per setting, in `VaryCombinationsView.settings`' order.
    values: list[Any]
    #: Whether an experiment runs it.
    runs: bool
    #: Every rule it matches.
    rules: list[RuleAtView]


class VaryCombinationsView(ApiModel):
    """A recipe's combinations as its rules decide them (`selection_rules.VaryCombinations`)."""

    #: Each setting varied as a rule writes it (`component:path`); a row with no setting or no value yet is left out.
    settings: list[str]
    total: int
    running: int
    #: The first `MOST_COMBINATIONS`, in the order experiments are numbered.
    combinations: list[CombinationView]
    #: What is wrong with the rules, each located at its rule (from `selection_rules`).
    problems: list[ErrorProblem]


@router.post("/vary-combinations", response_model=VaryCombinationsView)
def vary_combinations(recipe: VaryingRecipe, request: Request) -> Any:
    """Every combination of the values a recipe varies, whether an experiment
    runs it and the rules that decide it (`selection_rules`), by the function
    a launch makes its experiments with. Read from the recipe alone: nothing
    is compiled and no host is asked, so it answers while rules are edited."""
    from naavik.launcher.config.selection_rules import vary_combinations as decided

    found = decided(recipe.vary, recipe.selection_rules, most=MOST_COMBINATIONS)
    return VaryCombinationsView(
        settings=found.settings, total=found.total, running=found.running,
        combinations=[CombinationView.model_validate(each) for each in found.combinations],
        problems=_problems(found.problems, _root(request)))


class SaveMission(SavingHistory):
    """Write `mission` as the mission file `path` (the repository's): a new
    file, or an existing mission file whose content's hash is
    `expected_sha256` (as read)."""

    path: str
    mission: dict[str, Any]
    expected_sha256: str | None = None


class SavedMission(ApiModel):
    path: str
    sha256: str
    #: As `Saved` says: the version recording the save, or why it was not recorded.
    version: str | None = None
    history_problem: str | None = None


class NewMission(SavingHistory):
    """A new mission file: `<campaign>/missions/<name>.yaml` (`name` may
    hold folders) holding `mission`; `campaign` None: the default campaign
    (made when first used)."""

    name: str
    mission: dict[str, Any]
    campaign: str | None = None


@router.post("/mission-files/new", response_model=SavedMission, status_code=201)
def new_mission(body: NewMission, request: Request) -> Any:
    """Write a new mission file in its campaign (`new_files.new_mission_file`;
    it runs only its campaign's sessions; never over an existing file,
    never one the editor may not write). Never committed."""
    from naavik.config_files.new_files import new_mission_file

    root = _root(request)
    history = history_for("mission editor", body)
    written = new_mission_file(root, body.name, body.mission, campaign=body.campaign,
                               may_write=lambda file: writable_path(file, root), history=history)
    return SavedMission(**saved(written.path, written.sha256, history, root).model_dump())


@router.post("/mission-files", response_model=SavedMission, status_code=201)
def save(save: SaveMission, request: Request) -> Any:
    """Save a draft as a mission file, the file's comments and the text of
    what did not change kept. A draft with problems is saved (preview says
    them); it is never committed."""
    from naavik.launcher.actions.missions import save_mission_file

    root = _root(request)
    file = writable_path(save.path, root)
    relative = file.relative_to(root).as_posix()
    history = history_for("mission editor", save)
    sha256 = save_mission_file(root, relative, save.mission, expected_sha256=save.expected_sha256, history=history)
    return SavedMission(**saved(str(file), sha256, history, root).model_dump())
