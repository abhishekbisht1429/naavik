"""The one rule for "the same configuration" (`naavik.comparison.configurations`): experiments grouped by it,
and the runs a report or a chart reads grouped by it too."""

from __future__ import annotations

import json

import pytest

from naavik import comparison
from naavik.comparison.configurations import configurations, run_configurations
from naavik.launcher.actions.receipts import load_receipt
from naavik.launcher.services.receipt import recorded_experiments
from naavik.reporting import discover_sessions, summarize_sessions
from naavik.reporting.sources import mission_sources
from naavik.reporting.summary import VARIES
from tests.comparison.launches import launched
from tests.reporting.helpers import config, write_session


def names(launch) -> tuple[str, ...]:
    _, receipt = load_receipt(launch.launch, launch.receipts)
    return recorded_experiments(receipt)


def two_launches(tmp_path):
    """The same mission launched twice, on two commits: two learning rates by two seeds each time."""
    first = launched(tmp_path)
    second = launched(tmp_path, root=first.root, receipts=first.receipts, files={"notes.txt": "again"})
    return first, second


def fetched_runs(tmp_path, *launches, recorded=None):
    """A fetched copy of each launch, every experiment's run writing `val/acc`; `recorded`: the config each
    run's session directory records (by launch and experiment name; none: none)."""
    fetched = tmp_path / "fetched"
    for launch in launches:
        for name in names(launch):
            task = fetched / launch.launch / "tasks" / name
            write_session(task / "sessions", {"val/acc": [(0, 0.5), (1, 0.6)]},
                          None if recorded is None else recorded(launch, name))
            (task / "variant.json").write_text(json.dumps([]))
    return fetched


def read(tmp_path, launches, fetched):
    sources = mission_sources([str(launch.receipts / f"{launch.launch}.json") for launch in launches],
                              fetched=str(fetched))
    return sources, discover_sessions(*[source.path for source in sources])


def test_experiments_of_one_configuration_are_one_group_whatever_launch_and_commit(tmp_path):
    first, second = two_launches(tmp_path)
    every = [launch.experiment(name) for launch in (first, second) for name in names(launch)]

    found = configurations(comparison.effective_configs(every, receipts_dir=first.receipts), defaults=None)

    assert found.experiments == tuple(every)
    assert len(found.groups) == 2
    for group in found.groups:
        assert len(group.experiments) == 4 and sorted(group.seeds) == [41, 41, 42, 42]
        assert group.launches == (first.launch, second.launch)
        # The code is not a setting: one configuration, and it says both commits it ran on.
        assert len(group.commits) == 2
    for name in names(first):
        assert found.group_of(first.experiment(name)) == found.group_of(second.experiment(name))
    assert found.group_of("experiment:none/a/b/000") is None


def test_one_launch_alone_groups_its_experiments_as_they_are_grouped_among_more(tmp_path):
    first, second = two_launches(tmp_path)
    mine = [first.experiment(name) for name in names(first)]
    every = mine + [second.experiment(name) for name in names(second)]

    alone = configurations(comparison.effective_configs(mine, receipts_dir=first.receipts), defaults=None)
    among = configurations(comparison.effective_configs(every, receipts_dir=first.receipts), defaults=None)

    def together(found):
        return {frozenset(set(group.experiments) & set(mine)) for group in found.groups}

    assert together(alone) == together(among)
    assert all(len(group.commits) == 1 for group in alone.groups)


def test_a_reports_seed_groups_are_the_launches_configurations(tmp_path):
    first, second = two_launches(tmp_path)
    fetched = fetched_runs(tmp_path, first, second)
    sources, discovery = read(tmp_path, (first, second), fetched)

    same = run_configurations(sources, discovery.sessions, defaults=None)
    summary = summarize_sessions(discovery, ["val/acc"], configurations=same)

    # Every run is of an experiment of the launches read; two configurations, each run four times.
    assert set(same) == {session.session_id for session in discovery.sessions} and len(set(same.values())) == 2
    assert sorted(len(group.members) for group in summary.groups) == [4, 4]
    grouped = {frozenset(group.members) for group in summary.groups}
    assert grouped == {frozenset(session for session, key in same.items() if key == each) for each in set(same.values())}
    assert all(group.stats[("val/acc", "last")].n == 4 for group in summary.groups)


def test_a_group_says_what_its_members_do_not_agree_on(tmp_path):
    first, second = two_launches(tmp_path)
    # What each run's session directory records differs by launch in a note, never in a setting of the experiment.
    fetched = fetched_runs(tmp_path, first, second, recorded=lambda launch, name: config(
        note="first" if launch is first else "second"))
    sources, discovery = read(tmp_path, (first, second), fetched)

    summary = summarize_sessions(discovery, ["val/acc"],
                                 configurations=run_configurations(sources, discovery.sessions, defaults=None))

    assert len(summary.groups) == 2
    for group in summary.groups:
        (setting,) = group.varies
        assert setting.endswith("note") and sorted(group.varies[setting]) == ["first", "second"]
        assert group.hyperparameters[setting] == VARIES


def test_a_run_of_no_launch_read_keeps_the_reports_own_rule(tmp_path):
    first, _ = two_launches(tmp_path)
    fetched = fetched_runs(tmp_path, first)
    sources, _ = read(tmp_path, (first,), fetched)
    for seed in (1, 2):
        write_session(tmp_path / "by_hand", {"val/acc": [(0, 0.1)]}, config(seed=seed), session=f"session_{seed}")
    discovery = discover_sessions(*[source.path for source in sources], str(tmp_path / "by_hand"))

    same = run_configurations(sources, discovery.sessions, defaults=None)
    summary = summarize_sessions(discovery, ["val/acc"], configurations=same)

    by_hand = {session.session_id for session in discovery.sessions if "by_hand" in session.session_dir}
    assert len(by_hand) == 2 and not by_hand & set(same)
    # The launch's two configurations, and the two runs made by hand: one group, by their own configs.
    assert sorted(len(group.members) for group in summary.groups) == [2, 2, 2]
    assert frozenset(by_hand) in {frozenset(group.members) for group in summary.groups}
    assert all(not group.varies for group in summary.groups)


def test_sessions_given_no_configuration_are_grouped_as_before(tmp_path):
    for seed in (1, 2):
        write_session(tmp_path / "runs", {"loss": [(0, 1.0)]}, config(seed=seed), session=f"session_{seed}")
    discovery = discover_sessions(str(tmp_path / "runs"))

    assert ([group.members for group in summarize_sessions(discovery, ["loss"], configurations={}).groups]
            == [group.members for group in summarize_sessions(discovery, ["loss"]).groups])


def test_the_bridge_draws_a_band_over_exactly_the_runs_of_a_configuration_of_the_overview(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token
    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.source_mission import FETCHED

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    first = launched(tmp_path, receipts=default_receipts_dir())
    second = launched(tmp_path, root=first.root, receipts=first.receipts, files={"notes.txt": "again"})
    for launch in (first, second):
        for name in names(launch):
            task = first.root / FETCHED / launch.launch / "tasks" / name
            write_session(task / "sessions", {"val/acc": [(0, 0.5), (1, 0.6)]})
            (task / "variant.json").write_text(json.dumps([]))
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=first.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})
    launches = [first.launch, second.launch]

    overview = api.get("/api/v1/missions/overview", params={"file": "batch.yaml"})
    assert overview.status_code == 200, overview.text
    dots = {frozenset(configuration["experiments"]) for configuration in overview.json()["configurations"]
            if configuration["experiments"]}
    assert sorted(len(dot) for dot in dots) == [4, 4]

    summary = api.get("/api/v1/comparisons/summary", params={"mission": launches, "metric": "val/acc"})
    assert summary.status_code == 200, summary.text
    task_of = {session["session_id"]: session["record"]["task"] for session in summary.json()["sessions"]}
    launch_of = {session["session_id"]: next(launch for launch in launches if launch in session["record"]["session_dir"])
                 for session in summary.json()["sessions"]}

    def experiments(sessions) -> frozenset:
        return frozenset(f"experiment:{launch_of[session]}/{task_of[session]}" for session in sessions)

    assert {experiments(group["members"]) for group in summary.json()["groups"]} == dots

    curves = api.get("/api/v1/presentation/curves", params={"mission": launches, "quantity": "val/acc"})
    assert curves.status_code == 200, curves.text
    drawn = curves.json()["curves"]
    members: dict[str, list[str]] = {}
    for line in drawn["lines"]:
        members.setdefault(line["group"], []).append(line["session_id"])
    assert {band["group"] for band in drawn["bands"]} == set(members)
    assert {experiments(sessions) for sessions in members.values()} == dots


def test_the_report_command_groups_a_missions_runs_by_configuration(tmp_path, capsys):
    from naavik.reporting.__main__ import main

    first, second = two_launches(tmp_path)
    fetched = fetched_runs(tmp_path, first, second)
    asked = [part for launch in (first, second) for part in ("--mission", str(launch.receipts / f"{launch.launch}.json"))]

    assert main(["summarize", *asked, "--fetched", str(fetched), "--metric", "val/acc", "--format", "json"]) == 0

    groups = json.loads(capsys.readouterr().out)["groups"]
    assert sorted(len(group["members"]) for group in groups) == [4, 4]
    assert all(group["stats"]["val/acc"]["last"]["n"] == 4 for group in groups)
