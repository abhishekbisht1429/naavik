"""Campaigns: where they and their shared component configurations are
(the project file's `layout`), each campaign and the files in it."""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

import pytest

from naavik.config_files.campaigns import (
    CAMPAIGN,
    Campaign,
    campaign_of,
    campaign_contents,
    campaign_problems,
    launch_campaign,
    mission_draft_problems,
    read_campaigns,
)
from naavik.config_files.graph import read_config_file_graph
from naavik.config_files.new_files import (
    new_campaign,
    new_mission_file,
    new_session_file,
    new_shared_component,
    project_layout,
)
from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
from naavik.launcher.actions.hosts import HostSelection
from naavik.launcher.actions.listing import list_missions
from naavik.launcher.actions.missions import compile_mission, compile_session_mission
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.config.schema import Layout
from naavik.launcher.errors import Item, Location, PlanError


def _repository(tmp_path: Path, files: dict[str, str]) -> Path:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    return tmp_path


def test_campaigns_and_shared_components_have_their_folders_by_default(tmp_path):
    layout = project_layout(_repository(tmp_path, {}))

    assert (layout.campaigns, layout.shared_components) == ("campaigns", "shared-components")
    assert (layout.sessions, layout.missions) == ("configs", "missions")


def test_the_project_file_says_where_campaigns_and_shared_components_are(tmp_path):
    root = _repository(tmp_path, {"naavik-project.yaml":
                                  "layout: {campaigns: research/./campaigns, shared_components: common-parts}\n"})

    assert project_layout(root) == Layout(campaigns="research/campaigns", shared_components="common-parts")


@pytest.mark.parametrize("layout", [
    "{campaigns: /abs}", "{campaigns: ../up}", "{campaigns: .git/x}", "{campaigns: 3}",
    "{shared_components: a/b}", "{shared_components: ''}", "{shared_components: ..}",
    "{shared_components: sessions}", "{shared_components: missions}", "{shared_components: 7}",
    "{shared_components: work, campaigns: work}",
])
def test_a_campaign_layout_that_cannot_work_is_refused(tmp_path, layout):
    root = _repository(tmp_path, {"naavik-project.yaml": f"layout: {layout}\n"})

    with pytest.raises(PlanError, match="layout"):
        project_layout(root)


def test_the_layout_round_trips_through_the_project_file(tmp_path):
    import yaml

    chosen = Layout("experiments", "plans", "studies", "parts")
    text = yaml.safe_dump({"layout": {key: getattr(chosen, key) for key in
                                      ("sessions", "missions", "campaigns", "shared_components")}})
    root = _repository(tmp_path, {"naavik-project.yaml": text})

    assert project_layout(root) == chosen


def test_each_campaign_is_a_folder_with_its_campaign_file(tmp_path):
    root = _repository(tmp_path, {
        "campaigns/vit-scaling/campaign.yaml": "description: how ViTs scale\n",
        "campaigns/scratch/campaign.yaml": "",
        "campaigns/.hidden/campaign.yaml": "description: not listed\n",
        "campaigns/notes.txt": "a file, not a campaign\n",
    })

    assert read_campaigns(root, Layout()) == [
        Campaign("scratch", "", "campaigns/scratch"),
        Campaign("vit-scaling", "how ViTs scale", "campaigns/vit-scaling"),
    ]


def test_a_repository_without_campaigns_has_none(tmp_path):
    assert read_campaigns(_repository(tmp_path, {}), Layout()) == []


@pytest.mark.parametrize("files, problem", [
    ({"campaigns/empty/sessions/a.yaml": "x: 1\n"}, "has no campaign.yaml"),
    ({"campaigns/listy/campaign.yaml": "[a, b]\n"}, "must be a mapping"),
    ({"campaigns/extra/campaign.yaml": "description: d\nowner: me\n"}, "keys it does not know: owner"),
    ({"campaigns/numeric/campaign.yaml": "description: 3\n"}, "description must be text"),
    ({"campaigns/broken/campaign.yaml": "description: [\n"}, "cannot be read"),
    ({"campaigns/-dash/campaign.yaml": "description: d\n"}, "not a campaign name"),
])
def test_a_campaign_that_cannot_be_used_says_why(tmp_path, files, problem):
    [campaign] = read_campaigns(_repository(tmp_path, files), Layout())

    assert campaign.problem is not None and problem in campaign.problem


def test_a_campaign_file_round_trips():
    campaign = Campaign("vit-scaling", "how ViTs scale", "campaigns/vit-scaling")

    assert Campaign.from_mapping(campaign.name, campaign.folder, campaign.to_mapping()) == campaign


@pytest.mark.parametrize("path, campaign", [
    ("campaigns/vit/sessions/small.yaml", "vit"),
    ("campaigns/vit/campaign.yaml", "vit"),
    ("campaigns/vit/shared-components/optimizer.yaml", "vit"),
    ("campaigns/vit", None),                 # the folder itself, not a file in it
    ("campaigns/README.md", None),
    ("configs/small.yaml", None),
    ("shared-components/optimizer.yaml", None),
    ("other/campaigns/vit/a.yaml", None),
])
def test_a_files_campaign_is_decided_by_its_path(path, campaign):
    assert campaign_of(path, Layout()) == campaign


def test_a_files_campaign_follows_the_layout():
    layout = Layout(campaigns="research/campaigns")

    assert campaign_of("research/campaigns/vit/sessions/a.yaml", layout) == "vit"
    assert campaign_of("campaigns/vit/sessions/a.yaml", layout) is None


def test_the_config_file_graph_knows_campaign_files(tmp_path):
    root = _repository(tmp_path, {
        "campaigns/vit/campaign.yaml": "description: d\n",
        "campaigns/empty/campaign.yaml": "",
    })

    graph = read_config_file_graph(root, REPOSITORY_KINDS)

    assert [(item.path, item.kind) for item in graph.files] == [
        ("campaigns/empty/campaign.yaml", CAMPAIGN), ("campaigns/vit/campaign.yaml", CAMPAIGN)]
    assert graph.problems == ()


# -- what a campaign's files may name (step 3) -------------------------------------------------

SESSION = "session_config: {rng_seed: 0, sessions_dir: runs, components_package: p, max_iterations: 1}\n"


def _includes(*paths: str) -> str:
    return f"includes: [{', '.join(paths)}]\n" + SESSION


def _mission(*sessions: str) -> str:
    listed = ", ".join(sessions)
    return f"jobs:\n  main:\n    recipes:\n      - config_files: [{listed}]\n"


def _crossings(root: Path) -> list[tuple[str, str]]:
    graph = read_config_file_graph(root, REPOSITORY_KINDS)
    named = re.compile(r"^\S+ \(.*?\) \w+ (\S+) \(")
    return sorted((problem.location.file, named.match(problem.message).group(1))
                  for problem in campaign_problems(graph, Layout()))


@pytest.mark.parametrize("files, refused", [
    # Within one campaign, and the repository's shared components: allowed.
    ({"campaigns/a/sessions/s.yaml": _includes("../shared-components/opt.yaml",
                                               "../../../shared-components/data.yaml"),
      "campaigns/a/shared-components/opt.yaml": "optimizer: {}\n",
      "shared-components/data.yaml": "includes: [more.yaml]\ndataset: {}\n",
      "shared-components/more.yaml": "loader: {}\n",
      "campaigns/a/missions/m.yaml": _mission("campaigns/a/sessions/s.yaml")}, []),
    # Files outside campaigns, as repositories have them now: allowed.
    ({"configs/s.yaml": _includes("common/opt.yaml", "../shared-components/data.yaml"),
      "configs/common/opt.yaml": "optimizer: {}\n",
      "shared-components/data.yaml": "dataset: {}\n",
      "missions/m.yaml": _mission("configs/s.yaml")}, []),
    # Another campaign's file: refused, for a session and for a mission.
    ({"campaigns/a/sessions/s.yaml": _includes("../../b/shared-components/opt.yaml"),
      "campaigns/b/shared-components/opt.yaml": "optimizer: {}\n",
      "campaigns/b/sessions/t.yaml": SESSION,
      "campaigns/a/missions/m.yaml": _mission("campaigns/b/sessions/t.yaml")},
     [("campaigns/a/missions/m.yaml", "campaigns/b/sessions/t.yaml"),
      ("campaigns/a/sessions/s.yaml", "campaigns/b/shared-components/opt.yaml")]),
    # Into or out of a campaign from outside: refused both ways.
    ({"campaigns/a/sessions/s.yaml": _includes("../../../configs/common/opt.yaml"),
      "configs/common/opt.yaml": "optimizer: {}\n",
      "missions/m.yaml": _mission("campaigns/a/sessions/s.yaml")},
     [("campaigns/a/sessions/s.yaml", "configs/common/opt.yaml"),
      ("missions/m.yaml", "campaigns/a/sessions/s.yaml")]),
    # The repository's shared components name only each other.
    ({"shared-components/data.yaml": "includes: [../configs/common/loader.yaml]\ndataset: {}\n",
      "configs/common/loader.yaml": "loader: {}\n",
      "configs/s.yaml": _includes("../shared-components/data.yaml")},
     [("shared-components/data.yaml", "configs/common/loader.yaml")]),
])
def test_a_campaigns_files_name_only_their_own_and_the_repositorys_shared_components(tmp_path, files, refused):
    assert _crossings(_repository(tmp_path, files)) == refused


def test_a_crossing_is_reported_where_the_path_is_written(tmp_path):
    root = _repository(tmp_path, {"campaigns/a/missions/m.yaml": _mission("campaigns/b/sessions/t.yaml"),
                                  "campaigns/b/sessions/t.yaml": SESSION})

    [problem] = campaign_problems(read_config_file_graph(root, REPOSITORY_KINDS), Layout())

    assert problem.location == Location("campaigns/a/missions/m.yaml",
                                        ("jobs", "main", "recipes", Item(0), "config_files", Item(0)))
    assert "campaign a" in problem.message and "campaign b" in problem.message


def test_only_what_a_file_reads_is_checked_from_it(tmp_path):
    root = _repository(tmp_path, {
        "campaigns/a/sessions/fine.yaml": SESSION,
        "campaigns/a/sessions/crossing.yaml": _includes("../../b/shared-components/opt.yaml"),
        "campaigns/b/shared-components/opt.yaml": "optimizer: {}\n",
    })
    graph = read_config_file_graph(root, REPOSITORY_KINDS)

    assert campaign_problems(graph, Layout(), starting_at="campaigns/a/sessions/fine.yaml") == []
    assert len(campaign_problems(graph, Layout(), starting_at="campaigns/a/sessions/crossing.yaml")) == 1


def test_a_missing_file_is_left_to_the_graphs_own_problem(tmp_path):
    root = _repository(tmp_path, {"campaigns/a/sessions/s.yaml": _includes("../../b/gone.yaml")})

    assert campaign_problems(read_config_file_graph(root, REPOSITORY_KINDS), Layout()) == []


def test_validating_or_launching_a_mission_that_crosses_campaigns_is_refused(tmp_path):
    root = _repository(tmp_path, {"campaigns/a/missions/m.yaml": _mission("campaigns/b/sessions/t.yaml"),
                                  "campaigns/b/sessions/t.yaml": SESSION})

    with pytest.raises(PlanError, match="campaign b"):
        compile_mission(root / "campaigns/a/missions/m.yaml", None, facts_for=None, report=RecordingReporter())


def test_launching_a_session_that_crosses_campaigns_is_refused_before_any_host(tmp_path):
    root = _repository(tmp_path, {"naavik-project.yaml": "layout: {}\n",
                                  "campaigns/a/sessions/s.yaml": _includes("../../b/shared-components/opt.yaml"),
                                  "campaigns/b/shared-components/opt.yaml": "optimizer: {}\n"})

    with pytest.raises(PlanError, match="campaign b"):
        compile_session_mission(root / "campaigns/a/sessions/s.yaml", None, facts_for=None,
                                report=RecordingReporter())


# -- new files go in a campaign (step 4) -------------------------------------------------------

SETTINGS = {"rng_seed": 0, "sessions_dir": "runs", "components_package": "p", "max_iterations": 1}


def test_a_campaign_is_made_with_its_description(tmp_path):
    root = _repository(tmp_path, {})

    written = new_campaign(root, "vit-scaling", "how ViTs scale")

    assert written.path == str(root / "campaigns/vit-scaling/campaign.yaml")
    assert read_campaigns(root, Layout()) == [Campaign("vit-scaling", "how ViTs scale", "campaigns/vit-scaling")]
    with pytest.raises(PlanError, match="exists already"):
        new_campaign(root, "vit-scaling")


@pytest.mark.parametrize("name", ["", "-dash", "a/b", "..", "with space"])
def test_a_campaign_name_that_is_not_one_folder_name_is_refused(tmp_path, name):
    root = _repository(tmp_path, {})

    with pytest.raises(PlanError, match="campaign's name"):
        new_campaign(root, name)

    assert not (root / "campaigns").exists()


def test_a_new_session_goes_in_the_default_campaign_made_on_first_use(tmp_path):
    root = _repository(tmp_path, {})

    written = new_session_file(root, "vit/small", SETTINGS, session_type="analysis")

    assert written.path == str(root / "campaigns/scratch/sessions/vit/small.yaml")
    assert Path(written.path).read_text().startswith("session_type: analysis\nsession_config:\n")
    [scratch] = read_campaigns(root, Layout())
    assert (scratch.name, scratch.problem) == ("scratch", None) and scratch.description
    # Made once: the next file finds it.
    assert new_session_file(root, "other", SETTINGS).path == str(root / "campaigns/scratch/sessions/other.yaml")


def test_a_new_session_goes_in_the_campaign_named_which_must_exist(tmp_path):
    root = _repository(tmp_path, {"naavik-project.yaml": "layout: {campaigns: research}\n"})
    new_campaign(root, "vit")

    assert new_session_file(root, "small", SETTINGS, campaign="vit").path == str(
        root / "research/vit/sessions/small.yaml")
    with pytest.raises(PlanError, match="no campaign vti"):
        new_session_file(root, "small", SETTINGS, campaign="vti")
    assert sorted(path.name for path in (root / "research").iterdir()) == ["vit"]


def test_a_new_file_in_a_campaign_that_cannot_be_used_is_refused(tmp_path):
    root = _repository(tmp_path, {"campaigns/broken/sessions/a.yaml": "x: 1\n"})

    with pytest.raises(PlanError, match="has no campaign.yaml"):
        new_session_file(root, "small", SETTINGS, campaign="broken")


def test_a_refused_file_leaves_no_default_campaign_behind(tmp_path):
    root = _repository(tmp_path, {})
    asked = []

    def may_write(file):
        asked.append(file)
        if file.endswith("small.yaml"):
            raise PermissionError(file)

    with pytest.raises(PermissionError):
        new_session_file(root, "small", SETTINGS, may_write=may_write)

    assert asked == [str(root / "campaigns/scratch/campaign.yaml"), str(root / "campaigns/scratch/sessions/small.yaml")]
    assert not (root / "campaigns").exists()


def test_a_new_mission_goes_in_its_campaign_and_runs_only_its_sessions(tmp_path):
    root = _repository(tmp_path, {})
    new_campaign(root, "vit")
    session = new_session_file(root, "small", SETTINGS, campaign="vit")
    mission = {"jobs": {"main": {"recipes": [{"config_file": "campaigns/vit/sessions/small.yaml"}]}}}

    written = new_mission_file(root, "sweep", mission, campaign="vit")

    assert written.path == str(root / "campaigns/vit/missions/sweep.yaml")
    graph = read_config_file_graph(root, REPOSITORY_KINDS)
    assert graph.file("campaigns/vit/missions/sweep.yaml").kind == "mission"
    assert [ref.target for ref in graph.uses("campaigns/vit/missions/sweep.yaml")] == [
        Path(session.path).relative_to(root).as_posix()]
    with pytest.raises(PlanError, match="runs only its own campaign's sessions"):
        new_mission_file(root, "elsewhere", mission)          # the default campaign: not vit's sessions
    assert not (root / "campaigns/scratch/missions").exists()


def test_a_new_mission_must_list_its_jobs(tmp_path):
    root = _repository(tmp_path, {})

    with pytest.raises(PlanError, match="jobs"):
        new_mission_file(root, "empty", {"name": "x"})

    assert not (root / "campaigns").exists()


# -- launches by campaign (step 7) -------------------------------------------------------------

def _receipt(directory: Path, batch_id: str, **recorded) -> dict:
    receipt = {"batch_id": batch_id, "batch_dir": f"/scratch/{batch_id}", "status": "submitted", "staged": True,
               "nodes": {}, "profile": "cluster", "created": "2026-12-01T09:00:00+00:00", "task_count": 1,
               "ssh_host": "cluster", **recorded}
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{batch_id}.json").write_text(json.dumps(receipt))
    return receipt


@pytest.mark.parametrize("manifest, campaign", [
    ("campaigns/vit/missions/sweep.yaml", "vit"),
    ("naavik launch --session campaigns/vit/sessions/small.yaml", "vit"),
    ("missions/old.yaml", None),                              # outside campaigns
    ("naavik launch --session configs/a.yaml", None),
])
def test_a_launchs_campaign_is_the_campaign_of_the_file_it_was_launched_from(tmp_path, manifest, campaign):
    root = _repository(tmp_path / "repo", {})

    assert launch_campaign({"manifest": manifest, "repository": str(root)}) == campaign


def test_a_launchs_campaign_follows_the_repositorys_layout(tmp_path):
    root = _repository(tmp_path / "repo", {"naavik-project.yaml": "layout: {campaigns: research}\n"})

    assert launch_campaign({"manifest": "research/vit/missions/m.yaml", "repository": str(root)}) == "vit"
    assert launch_campaign({"manifest": "campaigns/vit/missions/m.yaml", "repository": str(root)}) is None


@pytest.mark.parametrize("receipt", [
    {},                                                        # written before receipts recorded them
    {"manifest": "campaigns/vit/missions/m.yaml"},
    {"manifest": "campaigns/vit/missions/m.yaml", "repository": "/nowhere/at/all"},
])
def test_a_launch_whose_campaign_cannot_be_known_has_none(receipt):
    assert launch_campaign(receipt) is None


def test_a_broken_project_file_leaves_the_campaign_unknown(tmp_path):
    root = _repository(tmp_path / "repo", {"naavik-project.yaml": "layout: {campaigns: /abs}\n"})

    assert launch_campaign({"manifest": "campaigns/vit/missions/m.yaml", "repository": str(root)}) is None


def test_launches_are_listed_by_campaign(tmp_path):
    root = _repository(tmp_path / "repo", {})
    receipts = tmp_path / "receipts"
    _receipt(receipts, "vit-1", manifest="campaigns/vit/missions/m.yaml", repository=str(root))
    _receipt(receipts, "vit-2", manifest="naavik launch --session campaigns/vit/sessions/s.yaml",
             repository=str(root))
    _receipt(receipts, "data-1", manifest="campaigns/data/missions/m.yaml", repository=str(root))
    _receipt(receipts, "old-1", manifest="missions/m.yaml", repository=str(root))

    def listed(campaign):
        return sorted(view.batch_id for view in list_missions(
            receipts_dir=receipts, selection=HostSelection(), report=RecordingReporter(), campaign=campaign).views)

    assert listed("vit") == ["vit-1", "vit-2"]
    assert listed("data") == ["data-1"]
    assert listed(None) == ["data-1", "old-1", "vit-1", "vit-2"]
    views = list_missions(receipts_dir=receipts, selection=HostSelection(), report=RecordingReporter()).views
    assert {view.batch_id: view.campaign for view in views} == {
        "vit-1": "vit", "vit-2": "vit", "data-1": "data", "old-1": None}


def test_a_campaigns_contents_are_its_sessions_missions_and_shared_components(tmp_path):
    root = _repository(tmp_path, {
        "campaigns/vit/campaign.yaml": "description: ViTs\n",
        "campaigns/vit/sessions/small.yaml": _includes("../shared-components/opt.yaml"),
        "campaigns/vit/shared-components/opt.yaml": "optimizer: {}\n",
        "campaigns/vit/shared-components/unused.yaml": "loader: {}\n",
        "campaigns/vit/missions/m.yaml": _mission("campaigns/vit/sessions/small.yaml"),
        "campaigns/data/campaign.yaml": "",
        "configs/outside.yaml": SESSION,
        "shared-components/everyone.yaml": "dataset: {}\n",
    })

    contents = {item.campaign.name: item for item in campaign_contents(root)}

    assert sorted(contents) == ["data", "vit"]
    vit = contents["vit"]
    assert (vit.campaign.description, vit.sessions, vit.missions, vit.shared_components) == (
        "ViTs", ("campaigns/vit/sessions/small.yaml",), ("campaigns/vit/missions/m.yaml",),
        ("campaigns/vit/shared-components/opt.yaml", "campaigns/vit/shared-components/unused.yaml"))
    assert (contents["data"].sessions, contents["data"].missions, contents["data"].shared_components) == ((), (), ())


def test_a_mission_draft_is_checked_for_crossings_before_it_is_saved(tmp_path):
    root = _repository(tmp_path, {
        "campaigns/a/sessions/s.yaml": SESSION,
        "campaigns/b/sessions/t.yaml": _includes("../../a/sessions/s.yaml"),
    })
    runs = {"jobs": {"main": {"recipes": [{"config_file": "campaigns/a/sessions/s.yaml"}]}}}

    assert mission_draft_problems(root, "campaigns/a/missions/m.yaml", runs) == []
    [elsewhere] = mission_draft_problems(root, "campaigns/b/missions/m.yaml", runs)
    assert elsewhere.location == Location("campaigns/b/missions/m.yaml",
                                          ("jobs", "main", "recipes", Item(0), "config_file"))
    # What the session it runs includes counts too.
    [included] = mission_draft_problems(root, "campaigns/b/missions/m.yaml", {
        "jobs": {"main": {"recipes": [{"config_file": "campaigns/b/sessions/t.yaml"}]}}})
    assert included.location.file == "campaigns/b/sessions/t.yaml"



def test_a_new_shared_component_goes_where_its_level_says_and_never_over_a_file(tmp_path):
    root = _repository(tmp_path, {})
    new_campaign(root, "vit")
    asked = []

    shared = new_shared_component(root, "timer", {"call_every": 5},
                                  check=lambda component, values: asked.append((component, values)) or ())
    in_campaign = new_shared_component(root, "optimizer#adam", {"lr": 0.1}, campaign="vit", fragment="optim/adam")

    assert shared.path == str(root / "shared-components/timer.yaml")
    assert Path(shared.path).read_text() == "timer:\n  call_every: 5\n"
    assert asked == [("timer", {"call_every": 5})]
    assert in_campaign.path == str(root / "campaigns/vit/shared-components/optim/adam.yaml")
    assert "optimizer#adam:" in Path(in_campaign.path).read_text()
    with pytest.raises(PlanError, match="already exists"):
        new_shared_component(root, "timer", {"call_every": 9})
    assert "call_every: 5" in Path(shared.path).read_text()


@pytest.mark.parametrize("arguments, message", [
    ({"entry": "timer", "values": {}, "campaign": "nowhere"}, "no campaign nowhere"),
    ({"entry": "timer", "values": {}, "fragment": "../out"}, "inside shared-components"),
    ({"entry": "", "values": {}}, "entry"),
    ({"entry": "timer", "values": {"call_every": "often"}}, "timer: call_every is not a number"),
])
def test_a_shared_component_that_cannot_be_made_is_refused_writing_nothing(tmp_path, arguments, message):
    root = _repository(tmp_path, {})

    with pytest.raises(PlanError, match=message):
        new_shared_component(root, **arguments,
                             check=lambda component, values: ("call_every is not a number",) if values else ())

    assert not (root / "shared-components").exists()
