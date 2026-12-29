"""`naavik run CONFIG`: one config as a one-task batch, built from the
project file, so a quick try is staged, checked, recorded, and followed
like any batch.

The manifest is made here as data (never written into the repository):
the project file's keys through `project:`, `training.config` = CONFIG,
and one group `run` with one experiment named after the config file, whose
overrides are the `--override`s. Resources are `--gpus` / `--walltime` (on top
of the project's earlier `quick_run_defaults.per_experiment`).
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from pathlib import Path

import yaml

from naavik.config_files import read_yaml
from naavik.launcher.errors import HpcError

GROUP = "run"


def parse_override(text: str) -> dict:
    """`PATH=VALUE` (a path in the session) or `component:PATH=VALUE`
    (inside that component's entry wherever it is listed); VALUE is YAML,
    read as a session file is (`3e-4` is a float)."""
    # The first `=` outside `[...]`: a list item is picked as `[key=value]`.
    depth, split = 0, None
    for index, character in enumerate(text):
        depth += {"[": 1, "]": -1}.get(character, 0)
        if character == "=" and depth == 0:
            split = index
            break
    key, separator, value = (text[:split], "=", text[split + 1:]) if split is not None else (text, "", "")
    if not separator or not key.strip():
        raise HpcError(f"--override {text!r} must be PATH=VALUE or component:PATH=VALUE")
    # `component:` comes before the path's first `.` or `[`.
    key = key.strip()
    head = min([index for index in (key.find("."), key.find("[")) if index != -1] or [len(key)])
    component, colon, path = key.partition(":") if ":" in key[:head] else (key, "", "")
    item = {"path": path, "component": component} if colon else {"path": component}
    if not item["path"] or (colon and not component):
        raise HpcError(f"--override {text!r} must be PATH=VALUE or component:PATH=VALUE")
    try:
        item["value"] = read_yaml(value)     # as a session file reads it
    except yaml.YAMLError as error:
        raise HpcError(f"--override {text!r}: the value is not valid YAML ({error})") from None
    return item


def experiment_name(config: str) -> str:
    """A name from the config file's (`vit-attnpool.yaml` -> `vit-attnpool`)."""
    name = re.sub(r"[^A-Za-z0-9_-]+", "-", Path(config).stem).strip("-")
    return name or "config"


def run_manifest(*, config: str, project: str, run_defaults, overrides: list[str],
                 note: str | None, gpus: int | None, walltime: str | None,
                 override_entries: Sequence[Mapping] = (), after: Sequence[str] = (),
                 engine_options: Sequence[str] = (), recipes: Sequence[Mapping] | None = None,
                 vary: Sequence[Mapping] = ()) -> dict:
    """The mission file of `naavik run`, in the current names
    (repository-relative `config` and `project`). `overrides` are as the
    command line writes them; `override_entries` already as a recipe holds
    them (`{component?, path, value}` or `remove`), after those. `recipes`:
    its job's recipes in place of the one that runs the session file as it
    is (an analysis's `from_mission` ones), each with those overrides.
    `vary`: an experiment per combination of these values, of each recipe
    (as a recipe holds them: `{component?, path, values}`)."""
    resources = dict(run_defaults.resources)
    if gpus is not None:
        resources["gpus"] = gpus
    if walltime is not None:
        resources["walltime"] = walltime
    changed = [*(parse_override(item) for item in overrides), *(dict(entry) for entry in override_entries)]
    if recipes is None:
        recipes = [{"name": experiment_name(config)}]
    varied = [dict(entry) for entry in vary]
    job = {"per_experiment": resources,
           "recipes": [{**recipe, "overrides": [*recipe.get("overrides", ()), *changed],
                        **({"vary": [*recipe.get("vary", ()), *varied]} if varied else {})} for recipe in recipes]}
    if run_defaults.max_parallel:
        job["max_parallel_experiments"] = run_defaults.max_parallel
    manifest = {"format_version": 1, "name": experiment_name(config), "project_file": project,
                "base": {"config_file": config}, "jobs": {GROUP: job}}
    if engine_options:
        manifest["base"]["engine_options"] = list(engine_options)
    if note:
        manifest["note"] = note
    if after:
        manifest["after"] = list(after)
    return manifest


def manifest_bytes(manifest: dict) -> bytes:
    return yaml.safe_dump(manifest, sort_keys=False).encode()
