"""The components of the sides compared, as one graph (`/comparisons/components`): which components every side
has, which only one has, which of their settings differ, and the arrows between them."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")

from tests.bridge.conftest import PORT  # noqa: E402

SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
            "components_package: naavik.components.builtin}\n")


@pytest.fixture
def api(api):
    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


@pytest.fixture
def repository(bridge_repository):
    """Session files: `often` and `seldom` checkpoint at different intervals; `plain` writes no component;
    `stepped` writes a step the others do not have."""
    root = bridge_repository
    (root / "configs").mkdir(parents=True)
    (root / "configs" / "often.yaml").write_text("checkpointer:\n  checkpoint_every: 10\n" + SETTINGS)
    (root / "configs" / "seldom.yaml").write_text("checkpointer:\n  checkpoint_every: 500\n" + SETTINGS)
    (root / "configs" / "plain.yaml").write_text(SETTINGS)
    (root / "configs" / "stepped.yaml").write_text("backward: {}\n" + SETTINGS)
    (root / "naavik-project.yaml").write_text("code: {}\n")
    return root


def compared(api, *sides: str) -> dict:
    answered = api.post("/api/v1/comparisons/components", json={"side": list(sides)})
    assert answered.status_code == 200, answered.text
    return answered.json()


def test_two_session_files_components_are_laid_over_each_other(api, repository):
    found = compared(api, "often=file:configs/often.yaml", "seldom=file:configs/seldom.yaml")

    assert (found["sides"], found["baseline"]) == (["often", "seldom"], 0)
    assert found["read_from"] == ["file:configs/often.yaml", "file:configs/seldom.yaml"] and found["problems"] == []
    nodes = {node["label"]: node for node in found["nodes"]}
    checkpointer = nodes["checkpointer"]
    # Both have it, and do not agree on it: one setting differs.
    assert (checkpointer["kind"], checkpointer["sides"], checkpointer["groups"]) == ("hook", [0, 1], [[0], [1]])
    assert len(checkpointer["facts"]) == 1
    # The session's own entries are a node too: the same on both.
    assert (nodes["session settings"]["kind"], nodes["session settings"]["groups"]) == ("settings", [[0, 1]])
    assert set(found["kinds"]) >= {"step", "hook", "resource", "settings"}
    assert all(edge["sides"] == [0, 1] for edge in found["edges"])
    assert {edge["relation"] for edge in found["edges"]} <= set(found["relations"])


def test_a_component_only_one_side_has_is_on_that_side_alone(api, repository):
    found = compared(api, "plain=file:configs/plain.yaml", "stepped=file:configs/stepped.yaml",
                     "seldom=file:configs/seldom.yaml")

    nodes = {node["label"]: node for node in found["nodes"]}
    assert (nodes["backward"]["kind"], nodes["backward"]["sides"], nodes["backward"]["groups"]) == ("step", [1], [[1]])
    # A component the framework gives every session is on all three; who agrees on it is said: the one that
    # writes its interval stands apart from the two that leave it as it comes.
    assert nodes["checkpointer"]["sides"] == [0, 1, 2] and nodes["checkpointer"]["groups"] == [[0, 1], [2]]
    assert nodes["session settings"]["sides"] == [0, 1, 2]


def test_a_side_whose_session_cannot_be_planned_has_the_components_it_lists_without_arrows(api, repository):
    (repository / "configs" / "odd.yaml").write_text(
        "checkpointer:\n  checkpoint_every: 10\nbackward: {}\n"
        + SETTINGS.replace("naavik.components.builtin", "no_such_package_anywhere"))

    found = compared(api, "often=file:configs/often.yaml", "odd=file:configs/odd.yaml")

    assert any(problem.startswith("odd: its components are those its session lists") for problem in found["problems"])
    nodes = {node["label"]: node for node in found["nodes"]}
    # What the other side says of a component both list is kept; one only the unplanned side lists is of no
    # known kind, and nothing joins it.
    assert (nodes["checkpointer"]["kind"], nodes["checkpointer"]["sides"]) == ("hook", [0, 1])
    assert (nodes["backward"]["kind"], nodes["backward"]["sides"]) == ("component", [1])
    assert all(edge["sides"] == [0] for edge in found["edges"])
