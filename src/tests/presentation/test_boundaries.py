"""The seams inside: who may compute on recorded values, and who may import whom.

`naavik.presentation` holds arrays (a series' columns, a field's coordinates, a file's content) and
arranges them, but every statistic of recorded values is the summary operators'
(`naavik.summaries`): so another implementation of them changes nothing here. Recording and
presenting share `naavik.summaries` and `naavik.data_files` and do not import each other."""

from __future__ import annotations

import ast
from pathlib import Path

import naavik

ROOT = Path(naavik.__file__).parent

#: numpy as a container and for arranging entries: making arrays, their element types, selecting,
#: ordering, finding and joining. Nothing here adds, compares magnitudes or summarises values.
ARRANGING = {
    "ndarray", "asarray", "array", "empty", "zeros", "ones", "full", "arange", "r_",
    "int64", "float64", "uint8",
    "concatenate", "unique", "flatnonzero", "isin", "searchsorted", "argsort", "array_equal",
    "moveaxis", "tile", "ndindex", "repeat",
}
#: Methods of an array that are statistics of its values.
STATISTICS = {"sum", "mean", "std", "var", "min", "max", "prod", "cumsum", "cumprod", "ptp", "argmin", "argmax",
              "dot", "clip", "round"}
#: What the statistics of recorded values are asked of.
OPERATORS = {"fields", "operators"}


def modules(package: str) -> dict[str, ast.Module]:
    folder = ROOT / package
    paths = sorted(folder.rglob("*.py")) if folder.is_dir() else [folder.with_suffix(".py")]
    return {str(path.relative_to(ROOT)): ast.parse(path.read_text()) for path in paths}


def imported(tree: ast.Module) -> set[str]:
    """Every module a file imports, at any depth (a function's own imports too)."""
    found = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            found.add(node.module)
    return found


def asked_of(call: ast.Call) -> str | None:
    """What a method is called on, when that is a name or a call of one: `fields.mean(...)` is asked
    of `fields`, `operators().mean(...)` of `operators`."""
    on = call.func.value
    on = on.func if isinstance(on, ast.Call) else on
    return on.id if isinstance(on, ast.Name) else None


def test_presentation_arranges_arrays_and_leaves_every_statistic_to_the_summary_operators():
    found = modules("presentation")
    assert len(found) >= 10                                      # the scan sees the package
    problems = []
    for name, tree in found.items():
        for node in ast.walk(tree):
            if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id in ("np", "numpy"):
                if node.attr not in ARRANGING:
                    problems.append(f"{name}:{node.lineno}: np.{node.attr}")
            if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in STATISTICS
                    and asked_of(node) not in OPERATORS):
                problems.append(f"{name}:{node.lineno}: .{node.func.attr}(...) on values")
    assert not problems, "computing on recorded values outside naavik.summaries:\n" + "\n".join(problems)


def test_presentation_names_its_summary_operators_in_one_place():
    naming = [name for name, tree in modules("presentation").items()
              if any(isinstance(node, ast.Call) and getattr(node.func, "id", getattr(node.func, "attr", None)) == "summary_operators"
                     for node in ast.walk(tree))]
    assert naming == ["presentation/computing.py"]
    importing = [name for name, tree in modules("presentation").items()
                 if any(module.startswith(("naavik.summaries.numpy_operators", "naavik.summaries.torch_operators", "torch"))
                        for module in imported(tree))]
    assert importing == []                                       # an implementation only through the interface


def test_recording_and_presenting_share_the_neutral_modules_and_do_not_import_each_other():
    recording = imported(modules("components/builtin/data_recording")["components/builtin/data_recording.py"])
    assert "naavik.data_files" in recording
    assert not any(module.startswith("naavik.presentation") for module in recording)
    for name, tree in modules("presentation").items():
        assert not any(module.startswith("naavik.components") for module in imported(tree)), name
    for package in ("summaries", "data_files"):
        for name, tree in modules(package).items():
            taken = imported(tree)
            assert not any(module.startswith(("naavik.presentation", "naavik.components", "naavik.reporting",
                                              "naavik.launcher", "naavik.bridge")) for module in taken), name
    assert "torch" not in imported(modules("data_files")["data_files.py"])
