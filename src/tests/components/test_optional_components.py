"""Optional built-ins (the torchvision datasets) are registered when a session
names one: their package is imported on the lookup, in whatever process
builds or checks the session, so no import line is needed. Listing does not
import it, a project's own component of the same name keeps it unimported,
and without the dependency the name stays unregistered, saying which extra
to install.

Each test imports the package afresh (as a new process would): the registry
is reset around every test, and an earlier test may have imported it."""

from __future__ import annotations

import sys

import pytest

from naavik.components import Resource, resource
from naavik.components.optional import (
    OPTIONAL_COMPONENT_DESCRIPTIONS,
    OPTIONAL_COMPONENTS,
    VISION_DATASETS,
)
from naavik.components.registry import component_registry
from naavik.session.check import check_session_config

DATASETS = VISION_DATASETS.module


@pytest.fixture
def fresh_process(monkeypatch):
    """As a new process: the optional package not imported yet."""
    for module in [name for name in sys.modules if name == DATASETS or name.startswith(DATASETS + ".")]:
        monkeypatch.delitem(sys.modules, module)


@pytest.fixture
def without_torchvision(monkeypatch, fresh_process):
    """As an environment without `naavik[vision]`: importing torchvision fails."""
    monkeypatch.setitem(sys.modules, "torchvision", None)


def _imported() -> bool:
    return DATASETS in sys.modules


def _session(tmp_path, **components) -> dict:
    return {"session_config": {"rng_seed": 0, "sessions_dir": str(tmp_path), "max_iterations": 1,
                               "components_package": "tests.data.data_components"}, **components}


def test_looking_up_an_optional_built_in_registers_it(fresh_process):
    pytest.importorskip("torchvision")
    registry = component_registry("training")

    assert "cifar10" in registry
    assert registry["normalize_images"].name == "normalize_images"
    assert component_registry("analysis").get("imagenet").name == "imagenet"
    assert _imported()


def test_listing_the_registry_does_not_import_the_optional_package(fresh_process):
    names = list(component_registry("training"))

    assert not set(OPTIONAL_COMPONENTS) & set(names)
    assert not _imported()


def test_a_name_that_is_not_optional_imports_nothing(fresh_process):
    assert "no_such_component" not in component_registry("training")
    assert component_registry("training").get("no_such_component") is None
    assert not _imported()


def test_a_session_naming_a_dataset_is_checked_without_an_import_line(tmp_path, fresh_process):
    pytest.importorskip("torchvision")
    config = _session(tmp_path, role_bindings={"dataset": "cifar10#train"},
                      **{"cifar10#train": {"root": str(tmp_path / "data"), "split": "train", "transform": "train"}})

    checked = check_session_config(config)

    assert checked.problems == []
    assert "cifar10#train" in [planned.name for planned in checked.components]


def test_a_projects_own_component_of_that_name_keeps_the_package_unimported(fresh_process):
    @resource("cifar10")
    class OwnCifar(Resource):
        pass

    assert component_registry("training")["cifar10"] is OwnCifar
    assert not _imported()


def test_without_the_dependency_the_name_stays_unregistered_naming_the_extra(tmp_path, without_torchvision):
    assert "cifar10" not in component_registry("training")

    checked = check_session_config(_session(tmp_path, role_bindings={"dataset": "cifar10#train"},
                                            **{"cifar10#train": {"split": "train"}}))

    problem = "\n".join(checked.problems)
    assert f"optional built-in of {DATASETS}, which could not be imported" in problem
    assert "pip install naavik[vision]" in problem


def test_each_optional_component_is_described_as_the_catalog_describes_it(fresh_process):
    pytest.importorskip("torchvision")
    from naavik.components.catalog import component_entry

    assert set(OPTIONAL_COMPONENT_DESCRIPTIONS) == set(OPTIONAL_COMPONENTS)
    for name, described in OPTIONAL_COMPONENT_DESCRIPTIONS.items():
        entry = component_entry(name)
        assert (entry.kind, entry.group, entry.summary) == tuple(described), name


def test_a_session_naming_a_dataset_needs_torchvision_where_it_runs(tmp_path, fresh_process):
    pytest.importorskip("torchvision")
    from naavik.launcher.evaluate import evaluate

    config = _session(tmp_path, role_bindings={"dataset": "flowers102#train"},
                      **{"flowers102#train": {"root": str(tmp_path), "split": "train", "transform": "train"}})
    found = evaluate([{"name": "g/e/000", "config": {"sessions": [config]}}])

    needed = {(item["component"], item["name"], item["extra"]) for item in found["tasks"]["g/e/000"]["distributions"]}
    assert needed == {("flowers102#train", "torchvision", "vision"), ("flowers102#train", "scipy", "vision")}


def test_a_components_package_holding_an_optional_package_imports_it_only_when_named(tmp_path, without_torchvision):
    from naavik.util import import_all_modules

    import_all_modules("naavik.components.builtin")       # walks past the datasets package

    assert not _imported()
    assert check_session_config(_session(tmp_path) | {"session_config": {
        **_session(tmp_path)["session_config"], "components_package": "naavik.components.builtin"}}).problems == []


def test_the_optional_catalog_gives_each_entry_where_its_package_imports(fresh_process):
    pytest.importorskip("torchvision")
    from naavik.components.catalog import optional_component_catalog

    listed = {entry.name: entry for entry in optional_component_catalog("analysis")}

    assert set(listed) == set(OPTIONAL_COMPONENTS)
    assert all(entry.unavailable is None and entry.entry.name == name for name, entry in listed.items())
    assert listed["normalize_images"].entry.kind == "step"


def test_without_the_dependency_the_optional_catalog_says_what_to_install(without_torchvision):
    from naavik.components.catalog import OptionalComponentEntry, optional_component_catalog

    listed = optional_component_catalog()

    assert {entry.name for entry in listed} == set(OPTIONAL_COMPONENTS)
    for entry in listed:
        assert entry.entry is None
        assert f"{DATASETS} cannot be imported here" in entry.unavailable
        assert "pip install naavik[vision]" in entry.unavailable
        assert OptionalComponentEntry.from_json(entry.as_json()) == entry
    assert not _imported()
