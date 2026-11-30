"""Campaigns: where they and their shared component configurations are
(the project file's `layout`)."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from naavik.config_files.new_files import project_layout
from naavik.launcher.config.schema import Layout
from naavik.launcher.errors import PlanError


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
