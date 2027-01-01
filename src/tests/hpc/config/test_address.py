import pytest

from naavik.hpc.config import address

SESSION = {
    "session_config": {"rng_seed": 0, "sessions_dir": "./runs"},
    "resources": {"optimizer": {"optimizer": {"kwargs": {"lr": 0.1}}}},
    "flat.name": {"value": 1},
    "empty": None,
}


def parse(raw):
    parsed, problems = address.parse_address(raw, "where")
    assert not problems, problems
    return parsed


def test_a_component_is_found_at_the_top_level_and_in_a_group():
    grouped = parse({"component": "optimizer", "path": "optimizer.kwargs.lr"})
    flat = parse({"component": "flat.name", "path": "value"})
    assert address.read(SESSION, grouped) == 0.1
    assert address.read(SESSION, flat) == 1


def test_writes_keep_types_and_create_missing_keys():
    target = parse({"component": "optimizer", "path": ["optimizer", "betas"]})
    updated = address.write(SESSION, target, [0.9, 0.99])
    assert updated["resources"]["optimizer"]["optimizer"]["betas"] == [0.9, 0.99]
    assert SESSION["resources"]["optimizer"]["optimizer"] == {"kwargs": {"lr": 0.1}}


def test_list_paths_address_keys_containing_dots():
    session = {"m": {"layer.0": {"w": 1}}}
    session_target = parse({"path": ["m", "layer.0", "w"]})
    assert address.read(session, session_target) == 1
    assert address.write(session, session_target, 2)["m"]["layer.0"]["w"] == 2


def test_an_empty_entry_reads_as_an_empty_mapping():
    target = parse({"component": "empty", "path": "x"})
    assert address.is_missing(address.read(SESSION, target))
    assert address.write(SESSION, target, 3)["empty"] == {"x": 3}


@pytest.mark.parametrize(
    ("raw", "message"),
    [
        ({"component": "missing", "path": "x"}, "not listed"),
        ({"component": "resources", "path": "optimizer"}, "component group"),
        ({"path": "resources.optimizer.lr"}, "component group"),
        ({"path": "session_config.sessions_dir"}, "set by the HPC layer"),
        ({"path": "session_config"}, "set by the HPC layer"),
        ({"component": "session_config", "path": "rng_seed"}, "not listed"),
    ],
)
def test_bad_targets_are_refused(raw, message):
    problem = address.check_target(parse(raw), SESSION)
    assert problem is not None and message in problem


@pytest.mark.parametrize("path", ["", [], ["a", ""], "a..b", ["a[0]"], 3])
def test_malformed_paths_are_refused(path):
    parsed, problems = address.parse_address({"path": path}, "where")
    assert parsed is None and problems


def test_a_whole_entry_in_a_group_is_a_new_component_or_the_one_listed_there():
    session = {"hooks": {"checkpointer": {"every": 1}}, "logger": {}}
    assert address.check_target(parse({"path": "hooks.metrics#2"}), session) is None
    assert address.check_target(parse({"path": "hooks.checkpointer"}), session) is None
    for raw, message in [
        ({"path": "resources.checkpointer"}, "listed under 'hooks'"),
        ({"path": "hooks.logger"}, "listed at the top level"),
        ({"path": "hooks.checkpointer.every"}, "component group"),
        ({"path": "checkpointer.every"}, "listed under 'hooks'"),
    ]:
        problem = address.check_target(parse(raw), session)
        assert problem is not None and message in problem, (raw, problem)


def test_a_component_removed_whole_may_be_listed_again_by_the_same_overrides():
    session = {"hooks": {"checkpointer": {"every": 1}}}
    entries = [{"component": "checkpointer", "remove": True},
               {"path": "checkpointer", "value": 3}]
    parsed, problems = address.parse_entries(entries, "value", "overrides", session)
    assert problems == [] and len(parsed) == 2
    parsed, problems = address.parse_entries(entries[1:], "value", "overrides", session)
    assert parsed == [] and "listed under 'hooks'" in problems[0]


OUTLINED = {"optimizer": {"kwargs": {"lr": 0.1}},
            "hooks": {"checkpointer": {"every": 1, "groups": [{"name": "head", "lr": 1},
                                                              {"name": "body", "lr": 2}]}}}


def test_an_outline_place_inside_a_grouped_component_is_addressed_through_the_component():
    found = address.address_of(OUTLINED, ("hooks", "checkpointer", "groups", 1, "lr"))
    assert found.as_json() == {"component": "checkpointer", "path": ["groups", {"name": "body"}, "lr"]}
    parsed, problems = address.parse_entries([{**found.as_json(), "value": 3}], "value", "overrides", OUTLINED)
    assert problems == [] and parsed == [(found, 3)]


def test_an_outline_place_outside_any_group_is_its_top_level_path():
    assert address.address_of(OUTLINED, ("optimizer", "kwargs", "lr")).as_json() == {
        "path": ["optimizer", "kwargs", "lr"]}
    assert address.address_of(OUTLINED, ("hooks", "checkpointer")).as_json() == {
        "path": ["hooks", "checkpointer"]}


def test_a_place_not_in_the_session_or_an_item_without_a_naming_key_has_no_address():
    unnamed = {"optimizer": {"groups": [{"lr": 1}, {"lr": 1}]}}
    assert address.address_of(OUTLINED, ("no_such", "key")) is None
    assert address.address_of(OUTLINED, ("hooks", "checkpointer", "groups", 5)) is None
    assert address.address_of(unnamed, ("optimizer", "groups", 0, "lr")) is None


# What naavik writes of a place is read back ----------------------------------------------------

PLACES = {"model": {"layers": {"block.0": {"lr": 1}, 3: 4}, "betas": [0.9, 0.95], "steps": [{"size": 1}, {"size": 1}]}}


@pytest.mark.parametrize("path, written", [
    (("model", "layers", "block.0", "lr"), "model.layers[block.0].lr"),
    (("model", "layers", 3), "model.layers.3"),
    (("model", "betas", 1), "model.betas.1"),
    (("model", "steps", 1, "size"), "model.steps.1.size"),
])
def test_an_address_is_read_back_from_its_text_and_sets_only_its_place(path, written):
    found = address.address_of(PLACES, path, by_position=True)
    assert found.describe() == written
    assert parse({"path": written}) == found
    assert address.concrete_path(PLACES, found) == path

    changed = address.write(PLACES, found, "new")
    assert address.read(changed, found) == "new"
    assert address.write(changed, found, address.read(PLACES, found)) == PLACES      # nothing else changed or added


def test_a_list_position_may_be_written_in_brackets_and_a_component_with_a_space_after_it():
    assert parse({"path": "model.betas[1]"}) == parse({"path": "model.betas.1"})
    assert parse({"path": "model.steps[1].size"}) == parse({"path": "model.steps.1.size"})
    assert address.setting_entry("model: betas[1]") == address.setting_entry("model:betas[1]")


def test_a_number_used_as_a_key_is_removed_by_its_text():
    assert address.remove({"layers": {3: 1, 4: 2}}, parse({"path": "layers.3"})) == {"layers": {4: 2}}


def test_a_value_asked_at_launch_never_names_its_list_item():
    asking = {"model": {"steps": [{"size": "ask_at_launch", "crop": "ask_at_launch"}]}}
    assert address.address_of(asking, ("model", "steps", 0, "size")) is None
    assert address.address_of(asking, ("model", "steps", 0, "size"), by_position=True).describe() == "model.steps.0.size"
