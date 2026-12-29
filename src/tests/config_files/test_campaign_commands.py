"""`naavik campaigns`: listing, showing, making campaigns, moving files
into them, and new sessions and missions, from the command line."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
import yaml

from naavik.cli import main as naavik

SETTINGS = "session_config: {rng_seed: 0, sessions_dir: runs, components_package: p, max_iterations: 1}\n"


@pytest.fixture
def repository(tmp_path, monkeypatch):
    """A repository (with a project file) and an empty receipts folder."""
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    root = tmp_path / "repo"
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    (root / "naavik-project.yaml").write_text("layout: {}\n")
    return root


def _run(capsys, root: Path, *argv: str) -> tuple[int, str, str]:
    code = naavik(["campaigns", *argv, "--repository", str(root)])
    out, err = capsys.readouterr()
    return code, out, err


def test_a_campaign_is_made_listed_and_shown(repository, capsys):
    assert _run(capsys, repository, "new", "vit", "--description", "how ViTs scale")[0] == 0

    code, out, _ = _run(capsys, repository, "list")
    assert code == 0 and "vit" in out and "how ViTs scale" in out

    code, out, _ = _run(capsys, repository, "show", "vit", "--json")
    shown = json.loads(out)
    assert (shown["name"], shown["description"], shown["sessions"], shown["launches"]) == (
        "vit", "how ViTs scale", [], [])


def test_with_no_campaign_the_list_says_how_to_make_one(repository, capsys):
    code, out, _ = _run(capsys, repository, "list")

    assert code == 0 and "naavik campaigns new" in out


def test_a_new_session_and_mission_go_in_their_campaign(repository, capsys):
    _run(capsys, repository, "new", "vit")

    code, out, err = _run(capsys, repository, "new-session", "small", "--campaign", "vit",
                          "--components-package", "my_project", "--epochs", "3", "--seed", "1",
                          "--sessions-dir", "runs")
    assert code == 0, err
    session = repository / "campaigns/vit/sessions/small.yaml"
    assert yaml.safe_load(session.read_text())["session_config"] == {
        "rng_seed": 1, "sessions_dir": "runs", "components_package": "my_project", "epochs": 3}

    code, out, err = _run(capsys, repository, "new-mission", "sweep", "--campaign", "vit",
                          "--session", str(session))
    assert code == 0, err
    mission = yaml.safe_load((repository / "campaigns/vit/missions/sweep.yaml").read_text())
    assert mission["base"]["config_file"] == "campaigns/vit/sessions/small.yaml"

    shown = json.loads(_run(capsys, repository, "show", "vit", "--json")[1])
    assert shown["sessions"] == ["campaigns/vit/sessions/small.yaml"]
    assert shown["missions"] == ["campaigns/vit/missions/sweep.yaml"]


def test_a_new_session_without_a_campaign_goes_in_the_default_one(repository, capsys):
    code, _, err = _run(capsys, repository, "new-session", "small", "--components-package", "p",
                        "--iterations", "5", "--seed", "0", "--sessions-dir", "runs")

    assert code == 0, err
    assert (repository / "campaigns/scratch/sessions/small.yaml").exists()


def test_a_mission_running_another_campaigns_session_is_refused(repository, capsys):
    _run(capsys, repository, "new", "vit")
    _run(capsys, repository, "new-session", "small", "--components-package", "p", "--iterations", "5",
         "--seed", "0", "--sessions-dir", "runs")

    code, _, err = _run(capsys, repository, "new-mission", "sweep", "--campaign", "vit", "--session",
                        str(repository / "campaigns/scratch/sessions/small.yaml"))

    assert code == 2 and "runs only its own campaign's sessions" in err
    assert not (repository / "campaigns/vit/missions").exists()


def test_a_training_session_needs_a_length_and_an_analysis_takes_none(repository, capsys):
    code, _, err = _run(capsys, repository, "new-session", "small", "--components-package", "p", "--seed", "0",
                        "--sessions-dir", "runs")
    assert code == 2 and "one of --iterations and --epochs is required" in err

    code, out, err = _run(capsys, repository, "new-session", "probe", "--type", "analysis", "--components-package", "p",
                          "--seed", "0", "--sessions-dir", "runs")
    assert code == 0, err
    written = yaml.safe_load((repository / "campaigns/scratch/sessions/probe.yaml").read_text())
    assert written == {"session_type": "analysis",
                       "session_config": {"rng_seed": 0, "sessions_dir": "runs", "components_package": "p"}}

    code, out, err = _run(capsys, repository, "new-session", "probe2", "--type", "analysis", "--components-package", "p",
                          "--seed", "0", "--sessions-dir", "runs", "--iterations", "5")
    assert code == 0, err
    assert "max_iterations is not written" in out
    assert "max_iterations" not in (repository / "campaigns/scratch/sessions/probe2.yaml").read_text()


def test_a_session_needs_exactly_one_length(repository, capsys):
    with pytest.raises(SystemExit):
        naavik(["campaigns", "new-session", "small", "--components-package", "p", "--seed", "0",
                "--sessions-dir", "runs", "--iterations", "1", "--epochs", "1"])


def test_a_move_is_printed_first_and_written_without_dry_run(repository, capsys):
    (repository / "configs").mkdir()
    (repository / "configs/a.yaml").write_text(SETTINGS)
    (repository / "missions").mkdir()
    (repository / "missions/m.yaml").write_text("jobs:\n  j:\n    recipes:\n      - config_file: configs/a.yaml\n")
    _run(capsys, repository, "new", "vit")
    paths = [str(repository / "configs/a.yaml"), str(repository / "missions/m.yaml")]

    code, out, _ = _run(capsys, repository, "move", *paths, "--to", "vit", "--dry-run")
    assert code == 0
    assert "configs/a.yaml -> campaigns/vit/sessions/a.yaml" in out and "nothing was written" in out
    assert (repository / "configs/a.yaml").exists()

    code, out, _ = _run(capsys, repository, "move", *paths, "--to", "vit")
    assert code == 0 and "moved 2 file(s)" in out
    assert (repository / "campaigns/vit/sessions/a.yaml").exists()
    assert not (repository / "configs/a.yaml").exists()


def test_a_move_that_cannot_be_made_says_why_and_writes_nothing(repository, capsys):
    (repository / "configs").mkdir()
    (repository / "configs/a.yaml").write_text(SETTINGS)

    code, _, err = _run(capsys, repository, "move", str(repository / "configs/a.yaml"), "--to", "nowhere")

    assert code == 2 and "no campaign nowhere" in err
    assert (repository / "configs/a.yaml").exists()


@pytest.mark.parametrize("argv, message", [
    (["show", "nothing"], "there is no campaign nothing"),
    (["new", "bad name"], "campaign's name"),
])
def test_a_refusal_is_an_error_with_its_reason(repository, capsys, argv, message):
    code, _, err = _run(capsys, repository, *argv)

    assert code == 2 and message in err
