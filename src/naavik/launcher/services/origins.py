"""Where each value of an experiment's session comes from (`Origin`).

The compiler keeps no origins, so they are worked out by attribution
(`attributed`): the mission file and the experiment's session file (with its
includes) are read at the commit the launch runs, and each value of the
session is put down to the last of the compiler's layers that wrote its place
(`compile.compiler._expand`): the recipe's `vary`, then its `from_mission`
checkpoint (`into`), then its `overrides`; else the file that sets it, when
the value is still the file's; else the launch itself (host paths, dataset
roots, checkpoint references, rewrites filled in when it was launched).
Nothing is compiled again.

A launch does this once, when it is made, and keeps the answer in its receipt
(`experiment_origins`, read back by `recorded_origins`) with each session
file as written: what ran can then be told later without the repository, as
it was at that commit. A launch made before receipts kept them is attributed
when asked (`naavik.comparison.effective`)."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, Callable, Iterable, Mapping, Sequence

#: The kinds of origin (`Origin.kind`).
SESSION, INCLUDE, OVERRIDE, VARY, CHECKPOINT, LAUNCH = "session", "include", "override", "vary", "checkpoint", "launch"
#: A setting the session leaves out, its default filled in (`config.config_comparison`).
DEFAULT = "default"
ORIGIN_KINDS = (SESSION, INCLUDE, OVERRIDE, VARY, CHECKPOINT, LAUNCH, DEFAULT)

#: A place in a session: its keys and list positions from the top.
Place = tuple[str | int, ...]


@dataclass(frozen=True)
class Origin:
    """Where a value comes from. `kind`: `session` (the experiment's session
    file), `include` (a file it includes), `override` (the recipe's
    `overrides`), `vary` (the recipe's `vary`: the sweep), `checkpoint` (the
    recipe's `from_mission`: the checkpoint's path), `launch` (filled in when
    launched), `default` (left out, its default filled in when compared). `file`: the file that sets it (the mission file for a
    recipe's; None for a mission `naavik run` made, or the launch);
    `at`: where in the mission file (`jobs.G.recipes[R].vary[1]`);
    `as_written`: a value filled in when launched from a placeholder
    (`${path:NAME}`, `${dataset:NAME}`), as its file writes it."""

    kind: str
    file: str | None = None
    at: str | None = None
    as_written: str | None = None

    def describe(self) -> str:
        where = " ".join(part for part in (self.file, self.at) if part)
        return f"{self.kind} ({where})" if where else self.kind


def written_origins(resolved, session_file: str) -> dict[Place, Origin]:
    origins: dict[Place, Origin] = {}
    for leaf, value in leaves(resolved.session):
        base = resolved.origins.get(leaf)
        file = base.file if base is not None and base.file else session_file
        if isinstance(value, str) and "${" in value:
            origins[leaf] = Origin(LAUNCH, file, as_written=value)
        else:
            origins[leaf] = Origin(SESSION if file == session_file else INCLUDE, file)
    return origins


def attributed(session: dict, resolved, recipe, at: str, session_file: str, mission: str | None
                ) -> dict[Place, Origin]:
    """Each leaf of `session` (an experiment's, as recorded) and its origin (see the module)."""
    from naavik.config_files import address as addresses

    def places(entries, field_name: str, kind: str) -> list[tuple[Place, Origin]]:
        found = []
        for index, entry in enumerate(entries):
            parsed, _ = addresses.parse_entries([entry], field_name, f"{at}.{kind}", resolved.session)
            for target, _value in parsed:
                where = addresses.concrete_path(session, target)
                if where is not None:
                    found.append((where, Origin(kind, mission, f"{at}.{'vary' if kind == VARY else 'overrides'}"
                                                              f"[{index}]")))
        return found

    # The compiler's last layer first: the first to cover a place wrote its value.
    layers = places(recipe.matrix, "values", VARY)
    if recipe.from_mission is not None:
        target, _ = addresses.parse_address(recipe.from_mission.into, f"{at}.from_mission.into")
        where = None if target is None else addresses.concrete_path(session, target)
        if where is not None:
            layers.append((where, Origin(CHECKPOINT, mission, f"{at}.from_mission ({recipe.from_mission.id})")))
    layers += places(recipe.overrides, "value", OVERRIDE)

    origins: dict[Place, Origin] = {}
    for leaf, value in leaves(session):
        written = next((origin for where, origin in layers if leaf[:len(where)] == where), None)
        if written is None:
            base = resolved.origins.get(leaf)
            as_written = _at(resolved.session, leaf)
            if base is not None and base.kind == "base" and _same(as_written, value):
                written = Origin(SESSION if base.file == session_file else INCLUDE, base.file)
            elif base is not None and base.kind == "base" and isinstance(as_written, str) and "${" in as_written:
                written = Origin(LAUNCH, base.file, as_written=as_written)
            else:
                written = Origin(LAUNCH)
        origins[leaf] = written
    return origins


_ABSENT = object()


def leaves(value: Any, place: Place = ()) -> Iterable[tuple[Place, Any]]:
    """The places of `value`'s scalars and empty containers, with them."""
    if isinstance(value, Mapping) and value:
        for key, item in value.items():
            yield from leaves(item, (*place, key))
    elif isinstance(value, list) and value:
        for index, item in enumerate(value):
            yield from leaves(item, (*place, index))
    else:
        yield place, value


def _at(value: Any, place: Place) -> Any:
    for key in place:
        if isinstance(value, Mapping) and key in value:
            value = value[key]
        elif isinstance(value, list) and isinstance(key, int) and 0 <= key < len(value):
            value = value[key]
        else:
            return _ABSENT
    return value


def _same(left: Any, right: Any) -> bool:
    """Equal and of one type (1 is not True, nor 1.0), as receipts tell values apart."""
    return type(left) is type(right) and left == right


# -- what a receipt keeps of them --------------------------------------------------------------

#: The receipt's key.
EXPERIMENT_ORIGINS = "experiment_origins"


@dataclass(frozen=True)
class RecordedOrigins:
    """What a receipt keeps of where its experiments' values come from (`recorded_origins`)."""

    #: Each experiment's session file, from the repository's root, by experiment name.
    session_files: Mapping[str, str]
    #: Each experiment's origins by place, by experiment name.
    origins: Mapping[str, Mapping[Place, Origin]]
    #: Each session file as written (with its includes): its session and each value's origin, by its path.
    written: Mapping[str, tuple[dict, Mapping[Place, Origin]]]


def _key(place: Place) -> str:
    return json.dumps(list(place))


def _said(origins: Mapping[Place, Origin]) -> dict[str, list]:
    return {_key(place): [origin.kind, origin.file, origin.at, origin.as_written] for place, origin in origins.items()}


def _read(said: Mapping[str, Sequence]) -> dict[Place, Origin]:
    return {tuple(json.loads(key)): Origin(*item) for key, item in said.items()}


def experiment_origins(tasks: Sequence, sessions: Mapping[str, dict], mission_file, read: Callable[[str], bytes | None],
                       mission: str | None) -> dict | None:
    """What a receipt keeps (`EXPERIMENT_ORIGINS`) of where the values of `tasks` (a plan's) come from, each one's
    session as the receipt records it (`sessions`, by name): `{"session_files": {experiment: path}, "written":
    {path: {"session", "origins"}}, "origins": {"base", "changes"}}`, an origin as `[kind, file, at, as_written]`
    by its place (the JSON of its keys and positions), the experiments' kept as their sessions are (the first's
    once, then each one's changes from it). `mission_file`: the mission file as launched, parsed; `read(path)`:
    a file's bytes at the commit that runs; `mission`: the mission file's path (None: generated for a session
    file launched by itself). None when a task does not say its session file, or the mission file has not its recipe."""
    from naavik.config_files.edits import start_resolved_edit
    from naavik.config_files.loading import RepositoryFiles
    from naavik.launcher.services.receipt import compacted

    recipes = {(group.name, recipe.name): recipe for group in mission_file.groups for recipe in group.experiments}
    resolved: dict[str, Any] = {}
    session_files, origins = {}, {}
    for task in tasks:
        recipe = recipes.get((task.group, task.experiment))
        if task.config_file is None or recipe is None:
            return None
        if task.config_file not in resolved:
            resolved[task.config_file] = start_resolved_edit(task.config_file, reader=RepositoryFiles(read))[1]
        session_files[task.name] = task.config_file
        origins[task.name] = _said(attributed(
            sessions[task.name], resolved[task.config_file], recipe, f"jobs.{task.group}.recipes[{task.experiment}]",
            task.config_file, mission))
    if not origins:
        return None
    return {"session_files": session_files,
            "written": {path: {"session": found.session, "origins": _said(written_origins(found, path))}
                        for path, found in resolved.items()},
            "origins": compacted(origins)}


def recorded_origins(receipt: Mapping) -> RecordedOrigins | None:
    """What `receipt` keeps of its experiments' origins (`experiment_origins`); None when it keeps none (made
    before receipts did, or it could not be worked out then), or what it keeps does not read."""
    from naavik.launcher.services.receipt import expanded

    recorded = receipt.get(EXPERIMENT_ORIGINS)
    if not isinstance(recorded, Mapping):
        return None
    try:
        return RecordedOrigins(
            session_files=dict(recorded["session_files"]),
            origins={name: _read(said) for name, said in expanded(recorded["origins"]).items()},
            written={path: (item["session"], _read(item["origins"])) for path, item in recorded["written"].items()})
    except (KeyError, TypeError, ValueError, IndexError):
        return None
