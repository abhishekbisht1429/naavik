"""`import_all_modules` imports every module below a package; a folder there
that holds Python files but is no package (no `__init__.py`) is not walked,
and a `SkippedModulesWarning` names it."""

import sys
import warnings

import pytest

from naavik.util import SkippedModulesWarning, import_all_modules

PACKAGE = "skipped_modules_probe"


@pytest.fixture
def package(tmp_path, monkeypatch):
    root = tmp_path / PACKAGE
    (root / "walked").mkdir(parents=True)
    (root / "__init__.py").write_text("")
    (root / "walked" / "__init__.py").write_text("")
    (root / "walked" / "module.py").write_text("")
    monkeypatch.syspath_prepend(str(tmp_path))
    yield root
    for name in [name for name in sys.modules if name == PACKAGE or name.startswith(PACKAGE + ".")]:
        del sys.modules[name]


def _walked():
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        import_all_modules(PACKAGE)
    return [warning for warning in caught if issubclass(warning.category, SkippedModulesWarning)]


def test_a_package_whose_folders_are_all_packages_is_walked_without_a_warning(package):
    (package / "data").mkdir()
    (package / "data" / "notes.txt").write_text("")      # no Python here: nothing skipped

    assert _walked() == []
    assert f"{PACKAGE}.walked.module" in sys.modules


@pytest.mark.parametrize("folder", ["losses", "walked/nested"])
def test_a_folder_of_python_files_without_init_is_named(package, folder):
    (package / folder / "deeper").mkdir(parents=True)
    (package / folder / "deeper" / "focal.py").write_text("raise RuntimeError('never imported')\n")

    [warning] = _walked()

    message = str(warning.message)
    assert str(package / folder) in message and "no __init__.py" in message
    assert "add an __init__.py" in message
