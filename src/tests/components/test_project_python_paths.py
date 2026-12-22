"""The bridge reads a project's code as a launch runs it: with the project
file's `code.python_paths` on the path, so a package under `src/` is found
by the catalog (and the canvas and checks) as it is by a launch."""

import subprocess
import sys
import textwrap

import pytest

from naavik.components.isolated_catalog import CatalogError, read_catalog
from naavik.config_files.new_files import project_python_paths

PACKAGE = "src_layout_probe_components"


@pytest.fixture
def repository(tmp_path):
    folder = tmp_path / "repo"
    package = folder / "src" / PACKAGE
    package.mkdir(parents=True)
    (package / "__init__.py").write_text(textwrap.dedent('''
        from naavik.components import LifecycleHook, hook


        @hook("src_layout_probe")
        class Probe(LifecycleHook):
            """A probe under src/."""
    '''))
    subprocess.run(["git", "init", "-q", str(folder)], check=True)
    return folder


def project_file(repository, python_paths):
    (repository / "naavik-project.yaml").write_text(
        f"code: {{framework_from: installed, python_paths: {python_paths}}}\n")


def test_a_package_on_the_projects_python_paths_is_read(repository):
    project_file(repository, "[src]")

    catalog = read_catalog(repository, components_package=PACKAGE)

    assert catalog.component("src_layout_probe").summary == "A probe under src/."
    assert PACKAGE not in sys.modules


def test_without_the_python_path_the_package_is_not_found(repository):
    project_file(repository, "[.]")

    with pytest.raises(CatalogError, match=f"cannot import the components package {PACKAGE}"):
        read_catalog(repository, components_package=PACKAGE)


def test_the_python_paths_are_the_project_files_inside_the_repository(repository):
    assert project_python_paths(repository) == ()

    project_file(repository, "[src, ., /elsewhere, ../outside]")

    root = repository.resolve()
    assert [path.resolve() for path in project_python_paths(repository)] == [root / "src", root]
