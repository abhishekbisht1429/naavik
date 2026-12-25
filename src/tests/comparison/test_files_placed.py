"""Session files placed among the configurations whether an experiment ran them or not
(`structure.configuration_graph`'s `files`, `effective.session_file_now`): two files nobody ran are compared by
their settings; a file a launch ran as written is that launch's starting point; one edited since is a new version."""

from __future__ import annotations

import copy

import pytest
import yaml

from naavik import comparison
from naavik.comparison.effective import ComparisonError, session_file_now
from naavik.comparison.structure import FILE, configuration_graph
from naavik.launcher.actions.receipts import load_receipt
from naavik.launcher.services.receipt import recorded_experiments
from tests.comparison.launches import launched, recipe, session

LR = {"component": "optimizer", "path": "optimizer.kwargs.lr"}


def with_changes(*, lr=None, max_iterations=None) -> dict:
    config = copy.deepcopy(session())
    (entry,) = config["sessions"]
    if lr is not None:
        entry["resources"]["optimizer"]["optimizer"]["kwargs"]["lr"] = lr
    if max_iterations is not None:
        entry["session_config"]["max_iterations"] = max_iterations
    return config


def swept(tmp_path, **more):
    return launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.0001]}]), **more)


def configs_of(launch):
    names = recorded_experiments(load_receipt(launch.launch, launch.receipts)[1])
    return comparison.effective_configs([launch.experiment(name) for name in names], receipts_dir=launch.receipts)


def differing(graph) -> dict:
    return {".".join(fact.path): [value.value for value in fact.values] for fact in graph.facts}


def test_two_session_files_nobody_ran_are_compared_by_their_settings(tmp_path):
    launch = swept(tmp_path, files={"configs/other.yaml": yaml.safe_dump(with_changes(lr=0.5, max_iterations=7))})

    graph = configuration_graph([], defaults=None, files=[session_file_now(launch.root, "configs/train.yaml"),
                                                           session_file_now(launch.root, "configs/other.yaml")])

    assert [start.session_file for start in graph.starts] == ["configs/train.yaml", "configs/other.yaml"]
    # Each is a configuration no experiment ran.
    assert [graph.nodes[start.node].experiments for start in graph.starts] == [(), ()]
    assert differing(graph) == {"session_config.max_iterations": [10, 7], "optimizer.kwargs.lr": [0.001, 0.5]}
    # They are one step apart, the file, however many of its values differ.
    (link,) = graph.links
    assert (link.kind, len(link.file)) == (FILE, 2)
    assert not graph.problems


def test_a_file_as_it_is_now_that_a_launch_ran_is_that_launchs_starting_point(tmp_path):
    launch = swept(tmp_path)

    graph = configuration_graph(configs_of(launch), defaults=None, files=[session_file_now(launch.root, "configs/train.yaml")])

    (start,) = graph.starts
    assert (start.session_file, start.version) == ("configs/train.yaml", 1)
    # The experiment that changed nothing is the file as written.
    assert graph.nodes[start.node].experiments == (launch.experiment("probes/sweep/000"),)


def test_a_file_edited_since_it_was_launched_is_a_version_of_its_own_that_nothing_ran(tmp_path):
    launch = swept(tmp_path)
    (launch.root / "configs/train.yaml").write_text(yaml.safe_dump(with_changes(max_iterations=99)))

    graph = configuration_graph(configs_of(launch), defaults=None, files=[session_file_now(launch.root, "configs/train.yaml")])

    assert [(start.session_file, start.version, start.commit is None) for start in graph.starts] == [
        ("configs/train.yaml", 1, False), ("configs/train.yaml", 2, True)]
    assert graph.nodes[graph.starts[1].node].experiments == ()
    assert differing(graph)["session_config.max_iterations"] == [10, 10, 99]


def test_a_file_nobody_ran_stands_beside_the_configurations_that_ran(tmp_path):
    launch = swept(tmp_path, files={"configs/other.yaml": yaml.safe_dump(with_changes(lr=0.5))})

    graph = configuration_graph(configs_of(launch), defaults=None, files=[session_file_now(launch.root, "configs/other.yaml")])

    assert [start.session_file for start in graph.starts] == ["configs/train.yaml", "configs/other.yaml"]
    assert [len(node.experiments) for node in graph.nodes] == [1, 1, 0]
    assert differing(graph) == {"optimizer.kwargs.lr": [0.001, 0.0001, 0.5]}


@pytest.mark.parametrize("path, text", [("configs/none.yaml", None), ("configs/list.yaml", "- 1\n- 2\n")])
def test_a_file_that_is_not_a_session_is_refused_with_its_name(tmp_path, path, text):
    launch = swept(tmp_path)
    if text is not None:
        (launch.root / path).write_text(text)

    with pytest.raises(ComparisonError, match=path):
        session_file_now(launch.root, path)
