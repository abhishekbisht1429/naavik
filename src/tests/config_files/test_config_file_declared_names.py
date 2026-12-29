"""The name a config file gives itself, as the config file graph says it: a
mission's `name` (what its launches are named by), whatever its file is
named; none for the kinds that give none."""

from __future__ import annotations

from naavik.config_files.graph import ConfigFileGraph
from tests.config_files.test_config_file_graph import graph_of, repository, write  # noqa: F401 (fixture)


def names_of(graph: ConfigFileGraph) -> dict[str, str | None]:
    return {item.path: item.declared_name for item in graph.files}


def test_a_mission_is_named_by_its_name_not_its_file(repository):
    write(repository, "configs/train.yaml", {"session_config": {}})
    write(repository, "missions/train.yaml", {"name": "dct_region_loss", "base": {"config_file": "configs/train.yaml"},
                                              "jobs": {}})

    assert names_of(graph_of(repository))["missions/train.yaml"] == "dct_region_loss"


def test_a_mission_in_an_earlier_form_is_named_as_well(repository):
    write(repository, "configs/train.yaml", {"session_config": {}})
    write(repository, "missions/old.yaml", {"version": 1, "name": "older", "description": "earlier keys",
                                            "training": {"config_file": "configs/train.yaml"}, "jobs": {}})

    assert names_of(graph_of(repository))["missions/old.yaml"] == "older"


def test_a_mission_giving_no_name_as_text_has_none(repository):
    write(repository, "missions/none.yaml", {"jobs": {}})
    write(repository, "missions/empty.yaml", {"name": "", "jobs": {}})
    write(repository, "missions/number.yaml", {"name": 7, "jobs": {}})

    names = names_of(graph_of(repository))

    assert [names[path] for path in ("missions/none.yaml", "missions/empty.yaml", "missions/number.yaml")] == [
        None, None, None]


def test_the_other_kinds_give_no_name(repository):
    write(repository, "configs/train.yaml", {"name": "not a mission", "includes": ["common/a.yaml"],
                                             "session_config": {}})
    write(repository, "configs/common/a.yaml", {"name": "a fragment"})
    write(repository, "naavik-project.yaml", {"name": "a project", "code": {}})
    write(repository, "campaigns/icml/campaign.yaml", {"name": "a campaign"})
    write(repository, "notes.yaml", {"name": "other"})

    names = names_of(graph_of(repository))

    assert {path: names[path] for path in ("configs/train.yaml", "configs/common/a.yaml", "naavik-project.yaml",
                                           "campaigns/icml/campaign.yaml", "notes.yaml")} == dict.fromkeys(
        ("configs/train.yaml", "configs/common/a.yaml", "naavik-project.yaml", "campaigns/icml/campaign.yaml",
         "notes.yaml"))
