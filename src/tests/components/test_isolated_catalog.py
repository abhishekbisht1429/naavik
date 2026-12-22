"""`read_catalog`: a repository's catalog read in a separate process (a
project's code never imported here), kept until the code changes."""

import subprocess
import sys
import textwrap

import pytest

from naavik.components.catalog import component_catalog, event_catalog, role_catalog
from naavik.components.isolated_catalog import CatalogError, CatalogTimeout, read_catalog
from naavik.launcher.errors import NotFound

PACKAGE = "isolated_probe_components"
COMPONENT = '''
from naavik.components import LifecycleHook, hook


@hook("{name}")
class Probe(LifecycleHook):
    """A probe of the isolated catalog."""
'''


@pytest.fixture
def repository(tmp_path):
    folder = tmp_path / "repo"
    (folder / PACKAGE).mkdir(parents=True)
    subprocess.run(["git", "init", "-q", str(folder)], check=True)
    return folder


def write(repository, text):
    (repository / PACKAGE / "__init__.py").write_text(textwrap.dedent(text))


def test_the_catalog_read_elsewhere_is_the_catalog_read_here(repository):
    catalog = read_catalog(repository)
    assert catalog.components == tuple(component_catalog())
    assert catalog.roles == tuple(role_catalog())
    # This process may also have event types other tests registered.
    here = {entry.name: entry for entry in event_catalog()}
    assert catalog.events and all(entry == here[entry.name] for entry in catalog.events)
    assert catalog.component("checkpointer") == next(
        entry for entry in component_catalog() if entry.name == "checkpointer")
    analysis = read_catalog(repository, session_type="analysis")
    assert analysis.session_type == "analysis" and analysis.components == tuple(
        component_catalog("analysis"))


def test_a_projects_components_are_read_without_importing_them_here(repository):
    write(repository, COMPONENT.format(name="isolated_probe_one"))
    catalog = read_catalog(repository, components_package=PACKAGE)
    assert catalog.component("isolated_probe_one").summary == "A probe of the isolated catalog."
    assert PACKAGE not in sys.modules
    with pytest.raises(NotFound, match="no component 'nowhere' is registered for analysis"):
        read_catalog(repository, session_type="analysis", components_package=PACKAGE).component(
            "nowhere")
    assert not list((repository / PACKAGE).rglob("*.pyc"))     # nothing written there


def test_the_catalog_is_kept_until_the_code_changes(repository):
    write(repository, COMPONENT.format(name="isolated_probe_one"))
    first = read_catalog(repository, components_package=PACKAGE)
    assert read_catalog(repository, components_package=PACKAGE) is first
    write(repository, COMPONENT.format(name="isolated_probe_two") + "\n")
    changed = read_catalog(repository, components_package=PACKAGE)
    names = {entry.name for entry in changed.components}
    assert "isolated_probe_two" in names and "isolated_probe_one" not in names
    subprocess.run(["git", "add", "-A"], cwd=repository, check=True)
    (repository / PACKAGE / "__init__.py").unlink()        # listed by git status, and gone
    emptied = read_catalog(repository, components_package=PACKAGE)
    assert "isolated_probe_two" not in {entry.name for entry in emptied.components}


def test_a_module_added_where_git_ignores_it_is_read(repository):
    (repository / ".gitignore").write_text(f"{PACKAGE}/\n")
    write(repository, COMPONENT.format(name="isolated_probe_one"))
    first = read_catalog(repository, components_package=PACKAGE)
    assert "isolated_probe_one" in {entry.name for entry in first.components}
    (repository / PACKAGE / "second.py").write_text(COMPONENT.format(name="isolated_probe_ignored"))
    added = read_catalog(repository, components_package=PACKAGE)
    assert {"isolated_probe_one", "isolated_probe_ignored"} <= {entry.name for entry in added.components}


def test_outside_a_repository_the_catalog_is_read_every_time(tmp_path):
    first = read_catalog(tmp_path)
    assert read_catalog(tmp_path) is not first and read_catalog(tmp_path) == first


@pytest.mark.parametrize("text, message", [
    ("import no_such_module_anywhere\n", "cannot import the components package"),
    ("raise RuntimeError('broken at import')\n", "the catalog's process failed: RuntimeError: broken"),
])
def test_a_catalog_that_cannot_be_read_says_why(repository, text, message):
    write(repository, text)
    with pytest.raises(CatalogError, match=message) as caught:
        read_catalog(repository, components_package=PACKAGE)
    assert not isinstance(caught.value, CatalogTimeout)


def test_what_the_projects_import_prints_does_not_corrupt_the_answer(repository):
    write(repository, "print('{not json')\n" + COMPONENT.format(name="isolated_probe_loud"))
    assert read_catalog(repository, components_package=PACKAGE).component("isolated_probe_loud")


def test_a_catalog_that_takes_too_long_is_stopped(repository):
    write(repository, "import time\ntime.sleep(30)\n")
    with pytest.raises(CatalogTimeout, match="took over 1 s"):
        read_catalog(repository, components_package=PACKAGE, timeout=1)
