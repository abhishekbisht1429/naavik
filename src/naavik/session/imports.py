"""Taking components from another run's checkpoint into a new session.

An entry of `import_components` names components of another run: several of
one checkpoint, listed under `from`, or the one it is keyed by. The session
takes each such resource, and every instance it was wired to, in as its own
components: it restores them from the source's stored session state -- constructor
arguments, wiring, `state_version` and state, through restore's own path --
so it then drives their lifecycle, state, device and wiring like any other
component's. A resume or a rank worker restores them from this run's own
checkpoint and never reads the source again.

This module turns one import into the part of the source's session state to
restore; `SessionComponents` restores it. Nothing here builds a component.
"""

from __future__ import annotations

import os
import warnings
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Annotated, Any, NamedTuple

from naavik.components.base import ComponentDependencyError, Resource
from naavik.components.config import parse_session_config
from naavik.components.json_schema import ChoosesCheckpoint, Description
from naavik.components.edges import (
    EdgeKind,
    declared_edges,
    instances_of,
)
from naavik.components.naming import (
    IMPORTED_SUFFIX,
    INSTANCE_SEPARATOR,
    _INSTANCE_SUFFIX_PATTERN,
    is_imported_suffix,
    implementation_of,
    parse_instance_name,
)
from naavik.session.checkpoint_format import (
    IMPORTED_INTO_NAMESPACE_KEY,
    is_checkpoint_directory,
    read_checkpoint,
    read_manifest,
)
from naavik.session.components import ComponentNotFoundError
from naavik.util import ConfigDeprecationWarning

IMPORT_COMPONENTS_KEY = "import_components"
IMPORTS_STATE_KEY = "imports"
"""The session state's record of its imports: the role bindings they added
(`bindings`). Which import brought a component in is on that component's
own entry (`imported_by`)."""

_IMPORT_KEYS = frozenset({
    "checkpoint", "instance_name", "overwritten_dependencies",
})
FROM_KEY = "from"
"""The key of `import_components` whose entries each list the components to
import from their checkpoint (`component_names`)."""

_COMPONENT_NAMES = "component_names"
_LEGACY_IMPORT_KEYS = frozenset({"resource", "role", "suffix"})
"""Keys only the deprecated form has: an entry holding any of them is keyed
by an import label, not by the source's instance name."""


def instance_named_in_manifest(manifest: Mapping, name: str) -> str:
    """Resolve `name` from what a checkpoint stored, importing nothing.

    In order: an instance name; a session-wide `role_bindings` entry, or a
    role an import of that run bound; the instance the checkpoint's
    components were given when they asked for `name`; the sole instance of
    that implementation, one that run had itself imported last.
    """
    stored = manifest["components"]
    if name in stored:
        return name
    bound = stored_bindings(manifest).roles.get(name)
    if isinstance(bound, str):
        candidates = instances_of(bound, stored)
    else:
        given = sorted({
            (info.get("dependencies") or {})[name]
            for info in stored.values()
            if name in (info.get("dependencies") or {})
        })
        candidates = given or instances_of(name, stored) or _of_implementation(name, stored)
    if len(candidates) == 1:
        return candidates[0]
    if not candidates:
        raise ComponentNotFoundError(
            f"The checkpoint has no component '{name}'; it holds "
            f"{sorted(stored)}"
        )
    raise ComponentDependencyError(
        f"'{name}' could be any of {candidates} in this checkpoint; name "
        "the instance"
    )


@dataclass(frozen=True)
class ComponentImport:
    """One entry of `import_components`, validated.

    `name` is the entry's key. For a keyed import (`legacy` false) it is the
    component to import (`_instance_in_source` finds it in the checkpoint),
    `resource` is that same name and `instance_name` renames what it brings
    in (the reserved `imported` when not given): what is imported and what
    it is called here are both this entry's to say, whatever the checkpoint;
    `index` is its position when the key holds a list. An import under
    `from` lists the components to import instead (`component_names`, else
    empty); `resource` is then the first. A labelled import (`legacy`,
    deprecated) is keyed by a label and uses `resource`, `role` and `suffix`.
    """

    name: str
    checkpoint: str
    resource: str = "model"
    role: str | None = None
    overwritten_dependencies: dict[str, str] = field(default_factory=dict)
    suffix: str | None = None
    instance_name: str | None = None
    legacy: bool = True
    index: int | None = None
    component_names: tuple[str, ...] = ()

    @property
    def resources(self) -> tuple[str, ...]:
        """Every component imported, as the entry names it."""
        return self.component_names or (self.resource,)

    @property
    def key(self) -> str:
        """How errors and `imported_by` name this import."""
        position = "" if self.index is None else f"[{self.index}]"
        return f"{IMPORT_COMPONENTS_KEY}.{self.name}{position}"

    @property
    def path(self) -> tuple[str | int, ...]:
        entry = (IMPORT_COMPONENTS_KEY, self.name)
        return entry if self.index is None else (*entry, self.index)

    @property
    def rename_suffix(self) -> str | None:
        """The suffix every imported instance is renamed with, if any."""
        if self.legacy:
            return self.suffix
        return self.instance_name or IMPORTED_SUFFIX

    @property
    def instances(self) -> tuple[str, ...]:
        """What this session calls each of `resources`."""
        return tuple(_renamed(name, self.rename_suffix) for name in self.resources)

    def known_instances(self, registry: Mapping[str, type]) -> tuple[str, ...]:
        """What this session calls the resources imported, told without
        their checkpoint: each one named by an instance of a registered
        resource (a label is not one)."""
        def registered(name: str) -> bool:
            component_class = registry.get(implementation_of(name))
            return component_class is not None and issubclass(component_class, Resource)

        return tuple(instance for name, instance in zip(self.resources, self.instances) if registered(name))


@dataclass(frozen=True)
class ImportEntryFields:
    """What one `import_components` entry holds, as an editor offers it
    (`import_entry_schema`); `parse_imports` is what reads an entry."""

    checkpoint: Annotated[str, ChoosesCheckpoint(), Description(
        "The source run's checkpoint directory, or a launch's checkpoint "
        "(launch:<launch id>/<experiment>@<iteration or latest>, resolved where the run starts).")]
    instance_name: Annotated[str, Description(
        "The suffix every imported instance is renamed with (impl becomes impl#<instance_name>).")] = IMPORTED_SUFFIX
    overwritten_dependencies: Annotated[dict[str, str], Description(
        "A dependency the source run gave its components -> this session's component in its place.")] = field(
        default_factory=dict)


@dataclass(frozen=True, kw_only=True)
class ListingImportEntryFields(ImportEntryFields):
    """What one entry under `from` holds: `ImportEntryFields`, and the
    components it imports."""

    component_names: Annotated[list[str], Description(
        "The components to import from the checkpoint, by their names in the source run; each comes with "
        "what it uses, and what several of them use comes once.")]


def import_entry_schema(*, listing: bool = False) -> dict[str, Any]:
    """The JSON Schema of one `import_components` entry (`ImportEntryFields`;
    `listing`: one under `from`, `ListingImportEntryFields`): its
    `checkpoint` is a checkpoint field (`x-naavik-checkpoint`)."""
    from naavik.components.json_schema import json_schema

    if listing:
        return json_schema(ListingImportEntryFields, title=f"{IMPORT_COMPONENTS_KEY}.{FROM_KEY} entry")
    return json_schema(ImportEntryFields, title="import_components entry")


def parse_imports(value: Any) -> list[ComponentImport]:
    """Return the imports `import_components` configures, or say what is
    wrong with it."""
    if value is None:
        return []
    if not isinstance(value, Mapping):
        raise ValueError(
            f"{IMPORT_COMPONENTS_KEY} must be a mapping of the source's "
            f"instance names, or `{FROM_KEY}`, to their settings; got {value!r}"
        )
    imports: list[ComponentImport] = []
    labelled: list[str] = []
    for name, entry in value.items():
        if not isinstance(name, str) or not name:
            raise ValueError(
                f"{IMPORT_COMPONENTS_KEY} keys must be non-empty strings; got "
                f"{name!r}"
            )
        # Any sequence, so a configuration still held by OmegaConf
        # (a ListConfig) reads like a plain one.
        if isinstance(entry, Sequence) and not isinstance(entry, (str, bytes)):
            if not entry:
                raise ValueError(
                    f"{IMPORT_COMPONENTS_KEY}.{name} is an empty list; give "
                    "one mapping per checkpoint to import it from"
                )
            imports.extend(
                _parse_import(name, item, index=index)
                for index, item in enumerate(entry)
            )
            continue
        parsed = _parse_import(name, entry)
        if parsed.legacy:
            labelled.append(name)
        imports.append(parsed)
    if labelled:
        warnings.warn(
            f"{IMPORT_COMPONENTS_KEY} entries {labelled} use the deprecated "
            "form (an import label with `resource`, `role` or `suffix`). Key "
            "each import by the source's instance name, rename with "
            "`instance_name`, and bind roles with `role_bindings`",
            ConfigDeprecationWarning,
            stacklevel=2,
        )
    return imports


def _parse_import(
        name: str,
        entry: Any,
        *,
        index: int | None = None,
) -> ComponentImport:
    """One entry, under the key `name` (at `index` of its list)."""
    key = f"{IMPORT_COMPONENTS_KEY}.{name}" + (
        "" if index is None else f"[{index}]"
    )
    if not isinstance(entry, Mapping):
        raise ValueError(f"{key} must be a mapping; got {entry!r}")
    listed = name == FROM_KEY and _COMPONENT_NAMES in entry
    legacy_keys = [] if listed else sorted(set(entry) & _LEGACY_IMPORT_KEYS)
    if legacy_keys and index is not None:
        raise ValueError(
            f"{key} uses {legacy_keys}, which only the deprecated labelled "
            "form accepts, and that form has no lists. Key the import by the "
            "source's instance name and rename it with `instance_name`."
        )
    legacy = bool(legacy_keys)
    accepted = (
        (_IMPORT_KEYS - {"instance_name"}) | _LEGACY_IMPORT_KEYS
        if legacy else _IMPORT_KEYS | ({_COMPONENT_NAMES} if listed else set())
    )
    unknown = sorted(set(entry) - accepted)
    if unknown:
        raise ValueError(
            f"{key} has unknown keys {unknown}; it accepts {sorted(accepted)}"
            + (
                " (`instance_name` belongs to the keyed form, which has no "
                "`resource`, `role` or `suffix`)"
                if legacy and "instance_name" in unknown else ""
            )
            + (
                f" (only an entry under `{FROM_KEY}` lists its components: "
                f"{IMPORT_COMPONENTS_KEY}: {{{FROM_KEY}: {{checkpoint: ..., "
                f"{_COMPONENT_NAMES}: [...]}}}})"
                if _COMPONENT_NAMES in unknown else ""
            )
        )
    if "checkpoint" not in entry:
        raise ValueError(f"{key}.checkpoint is required")
    try:
        checkpoint = os.fspath(entry["checkpoint"])
    except TypeError:
        checkpoint = None
    if not isinstance(checkpoint, str) or not checkpoint:
        raise ValueError(
            f"{key}.checkpoint must be a path; got {entry['checkpoint']!r}"
        )
    component_names = _listed_components(entry[_COMPONENT_NAMES], f"{key}.{_COMPONENT_NAMES}") if listed else ()
    resource = component_names[0] if listed else entry.get("resource", "model") if legacy else name
    if legacy:
        _require_name(resource, f"{key}.resource")
    role = entry.get("role")
    if role is not None:
        _require_name(role, f"{key}.role")
        if INSTANCE_SEPARATOR in role:
            raise ValueError(
                f"{key}.role must be a role name, not an instance; got {role!r}"
            )
    overwritten = entry.get("overwritten_dependencies", {})
    if not isinstance(overwritten, Mapping):
        raise ValueError(
            f"{key}.overwritten_dependencies must map a dependency of the "
            f"source run to a component of this one; got {overwritten!r}"
        )
    for source, target in overwritten.items():
        _require_name(source, f"{key}.overwritten_dependencies key")
        _require_name(target, f"{key}.overwritten_dependencies.{source}")
    suffix = _suffix(entry.get("suffix"), f"{key}.suffix")
    instance_name = _suffix(entry.get("instance_name"), f"{key}.instance_name")
    if is_imported_suffix(instance_name):
        raise ValueError(
            f"{key}.instance_name '{instance_name}' is reserved: an import "
            f"without `instance_name` already uses '{IMPORTED_SUFFIX}'. Leave "
            "it out, or choose another name."
        )
    return ComponentImport(
        name=name,
        checkpoint=checkpoint,
        resource=resource,
        role=role,
        overwritten_dependencies=dict(overwritten),
        suffix=suffix,
        instance_name=instance_name,
        legacy=legacy,
        index=index,
        component_names=component_names,
    )


def _listed_components(value: Any, where: str) -> tuple[str, ...]:
    """The components an entry lists, each once."""
    if not isinstance(value, Sequence) or isinstance(value, (str, bytes)) or not value:
        raise ValueError(f"{where} must be a list of the components to import from the checkpoint; got {value!r}")
    names = tuple(value)
    for name in names:
        _require_name(name, f"{where} entry")
    if repeated := sorted({name for name in names if names.count(name) > 1}):
        raise ValueError(f"{where} lists {repeated} more than once")
    return names


def _suffix(value: Any, where: str) -> str | None:
    if value is not None and (
            not isinstance(value, str)
            or not _INSTANCE_SUFFIX_PATTERN.match(value)
    ):
        raise ValueError(
            f"{where} must be one or more letters, digits or underscores; "
            f"got {value!r}"
        )
    return value


def _require_name(value: Any, where: str) -> None:
    if not isinstance(value, str) or not value:
        raise ValueError(f"{where} must be a non-empty string; got {value!r}")


@dataclass(frozen=True)
class PlannedImport:
    """What one import restores, before anything is built.

    `components_state` is the part of the source's session state to restore,
    under this session's names, with each instance's wiring pointed at the
    other imported instances or at the `overwritten_dependencies` targets.
    `names` maps a source instance to this session's name for it, for every
    renamed and every overwritten instance; it is empty when neither is
    configured. `overwritten_dependencies` maps each key, as written, to the
    component of this session it resolved to. `roots` are the resources the
    import names (`ComponentImport.resources`), as this session calls them.
    """

    spec: ComponentImport
    roots: tuple[str, ...]
    components_state: dict[str, dict[str, Any]]
    names: dict[str, str]
    overwritten_dependencies: dict[str, str]

    @property
    def instances(self) -> list[str]:
        return list(self.components_state)


@dataclass(frozen=True)
class ImportSelection:
    """The manifest records an import selects, in stored order; `roots` as
    `PlannedImport`'s."""

    spec: ComponentImport
    roots: tuple[str, ...]
    records: dict[str, Mapping]
    names: dict[str, str]
    overwritten_dependencies: dict[str, str]

    @property
    def instances(self) -> list[str]:
        return [self.names.get(name, name) for name in self.records]

    def renamed_records(self, records: Mapping[str, Mapping]) -> dict[str, dict]:
        renamed = {}
        for name, record in records.items():
            info = dict(record)
            info["imported_by"] = self.spec.key
            if self.spec.legacy:
                info.pop(IMPORTED_INTO_NAMESPACE_KEY, None)
            else:
                info[IMPORTED_INTO_NAMESPACE_KEY] = True
            info["dependencies"] = {
                asked: self.names.get(target, target)
                for asked, target in (info.get("dependencies") or {}).items()
            }
            renamed[self.names.get(name, name)] = info
        return renamed


def import_manifest(spec: ComponentImport, path: str) -> dict:
    """Read a source checkpoint's manifest for the given import."""
    from naavik.session.ask_at_launch import is_asked, unanswered_problem
    from naavik.session.checkpoint_references import is_reference, unresolved_problem

    if is_asked(path):
        raise FileNotFoundError(unanswered_problem(f"{spec.key}.checkpoint"))
    if is_reference(path):
        raise FileNotFoundError(unresolved_problem(path, f"{spec.key}.checkpoint"))
    return checkpoint_manifest(path, spec.key)


def checkpoint_manifest(path: str, key: str) -> dict:
    """The manifest of the checkpoint directory `path`, which the import
    `key` names; why there is none, when it is not one."""
    if not os.path.exists(path):
        raise FileNotFoundError(f"{key}.checkpoint does not exist: {path}")
    if not is_checkpoint_directory(path):
        raise ValueError(
            f"{key}: {path} is a single-file checkpoint, written before "
            "0.5.0, and cannot be imported. Convert it once with "
            "Checkpointer.save_checkpoint(Checkpointer.load_checkpoint(path), "
            "new_path)."
        )
    return read_manifest(path)


def select_import(
        spec: ComponentImport,
        manifest: Mapping,
        registry: Mapping[str, type],
        resolve_local: Callable[[str], str],
) -> ImportSelection:
    """Select and rename an import using only the source's manifest."""
    stored = manifest["components"]
    asked = _asked_of_source(manifest, spec)
    roots = tuple(asked)
    where = f"{spec.key}.overwritten_dependencies"
    bound: dict[str, str] = {}
    overwritten_keys: dict[str, str] = {}
    for source_name, target in spec.overwritten_dependencies.items():
        instance = _resolve_in_source(
            manifest, source_name, f"{where} key '{source_name}'",
        )
        if instance in bound:
            raise ValueError(
                f"{where} keys '{overwritten_keys[instance]}' and "
                f"'{source_name}' are both the source's '{instance}'"
            )
        overwritten_keys[instance] = source_name
        if instance in asked:
            raise ValueError(
                f"{where} names '{source_name}', which is the imported "
                f"resource '{instance}' itself"
            )
        try:
            bound[instance] = resolve_local(target)
        except ComponentDependencyError as error:
            raise ComponentDependencyError(
                f"{where}.{source_name}: {error}"
            ) from None

    reached, reached_bindings = _reached(stored, roots, bound)
    unreached = sorted(set(bound) - reached_bindings)
    if unreached:
        keys = [overwritten_keys[instance] for instance in unreached]
        raise ValueError(
            f"{where} names {keys}, which {_not_wired(roots)} to, "
            "so nothing would be overwritten. The import brings in "
            f"{sorted(reached)}."
        )

    problems = [
        problem
        for name in reached
        if (problem := _import_problem(name, stored[name], registry))
    ]
    if problems:
        raise ComponentDependencyError(
            f"{spec.key} cannot import {_quoted(roots)}:\n"
            + "\n".join(f"  - {problem}" for problem in problems)
        )

    renamed = {name: _renamed(own, spec.rename_suffix)
               for name, own in _named_as_asked(stored, asked, spec, reached, bound).items()}
    names = {
        source: new for source, new in renamed.items() if source != new
    }
    names.update(bound)

    return ImportSelection(
        spec=spec,
        roots=tuple(renamed[root] for root in roots),
        records={name: info for name, info in stored.items() if name in renamed},
        names=names,
        overwritten_dependencies={
            overwritten_keys[instance]: target
            for instance, target in bound.items()
        },
    )


def plan_import(
        spec: ComponentImport,
        registry: Mapping[str, type],
        resolve_local: Callable[[str], str],
) -> PlannedImport:
    """Read the selected component state for runtime restoration."""
    path = spec.checkpoint
    selected = select_import(spec, import_manifest(spec, path), registry, resolve_local)
    state = read_checkpoint(path, components=selected.records)["components_state"]
    return PlannedImport(
        spec=selected.spec,
        roots=selected.roots,
        components_state=selected.renamed_records(state),
        names=selected.names,
        overwritten_dependencies=selected.overwritten_dependencies,
    )


class StoredBindings(NamedTuple):
    """The bindings a stored session state was built with, kept apart as
    `RoleBindings` takes them."""

    roles: dict[str, Any]
    """Session-wide: the configured `role_bindings` (or legacy
    `component_bindings`), plus the roles its imports bound
    (`import_components.<name>.role`), which the configuration does not
    hold: they name the imported instance, which only the import knew."""
    dependencies: dict[str, dict[str, Any]]
    """Each component's own wiring (`dependency_bindings`, or its
    deprecated name `dependencies_role_bindings`)."""


def stored_bindings(state: Mapping[str, Any]) -> StoredBindings:
    """The bindings a stored session state was built with."""
    view = parse_session_config(
        state.get("config") or {},
        session_type=state.get("session_type"),
    )
    roles = dict(view.role_bindings)
    roles.update((state.get(IMPORTS_STATE_KEY) or {}).get("bindings") or {})
    return StoredBindings(roles=roles, dependencies=view.dependency_bindings)


def _asked_of_source(manifest: Mapping, spec: ComponentImport) -> dict[str, str]:
    """Each source instance `spec` names -> the name it gives it, in its order."""
    if spec.legacy:
        return {_resolve_in_source(manifest, spec.resource, f"{spec.key}.resource"): spec.resource}
    asked: dict[str, str] = {}
    for name in spec.resources:
        instance = _instance_in_source(manifest, spec, name)
        if instance in asked:
            raise ValueError(
                f"{spec.key}.{_COMPONENT_NAMES} lists '{asked[instance]}' and '{name}', "
                f"which are both the source's '{instance}'"
            )
        asked[instance] = name
    return asked


def _instance_in_source(manifest: Mapping, spec: ComponentImport, name: str) -> str:
    """The source instance a keyed import, or one listing its components,
    calls `name`: that name exactly, else, for a name without a suffix, the
    source's only instance of that component. The suffix it has there is that
    run's own affair -- a run that itself imported it holds `impl#imported`
    -- so it need not be known here."""
    stored = manifest["components"]
    if name in stored:
        return name
    listed = bool(spec.component_names)
    instances = _of_implementation(name, stored)
    if len(instances) == 1:
        return instances[0]
    if instances:
        raise ValueError(
            f"{spec.key}: the checkpoint has several '{name}' components, "
            f"{instances}; " + (f"list the one to take in {_COMPONENT_NAMES}" if listed
                                else "key the import by the one to take")
        )
    bound = stored_bindings(manifest).roles.get(name)
    if isinstance(bound, str):
        instances = instances_of(bound, stored) or _of_implementation(bound, stored)
        raise ValueError(
            f"{spec.key}: '{name}' is a role of the source run, bound to "
            f"{instances or [bound]}; " + (f"list the instance in {_COMPONENT_NAMES}" if listed
                                           else "key the import by the instance name")
        )
    missing = f"{spec.key}: the checkpoint has no component '{name}'; it holds {sorted(stored)}."
    if listed:
        raise ValueError(missing)
    if name == FROM_KEY:
        raise ValueError(f"{missing} List the components to import from it as `{_COMPONENT_NAMES}`.")
    raise ValueError(
        f"{missing} An import is keyed by the source's instance name. "
        f"If '{name}' is an import label (the deprecated form), key it "
        "by the component to import instead, or add `resource: model`."
    )


def _of_implementation(name: str, stored: Collection[str]) -> list[str]:
    """Every stored instance of the component `name`, those its run had
    imported included; none for a name with a suffix, which is precise."""
    return sorted(instance for instance in stored if implementation_of(instance) == name)


def _named_as_asked(
        stored: Mapping[str, Mapping],
        asked: Mapping[str, str],
        spec: ComponentImport,
        reached: Collection[str],
        bound: Collection[str],
) -> dict[str, str]:
    """Each reached source instance -> its name before this import's suffix.

    An import that found a component without naming its suffix does not say
    it: that suffix is dropped, from the component and from what it reaches
    that shares it (what an import brought into the source run came in under
    one suffix). So the names here are the same whether the checkpoint is of
    the run that first built the component or of one that imported it. An
    instance keeps it where the name without it is another's.

    `asked`: each component the import names -> the name it gives it. What
    several of them reach is one instance here, so they have to agree on its
    name, and no two instances may get one name."""
    names: dict[str, str] = {}
    for root, name_given in asked.items():
        _, suffix = parse_instance_name(root)
        dropped = None if spec.legacy or name_given == root else suffix
        for name in _reached(stored, [root], bound)[0]:
            own = _without_suffix(name, dropped, reached)
            if names.setdefault(name, own) != own:
                raise ValueError(
                    f"{spec.key}: the source's '{name}', which several of {_quoted(asked.values())} "
                    f"use, would be called both '{_renamed(names[name], spec.rename_suffix)}' and "
                    f"'{_renamed(own, spec.rename_suffix)}'. List those components all with "
                    "their suffix in the source, or all without it"
                )
    sources: dict[str, str] = {}
    for name, own in names.items():
        if (other := sources.setdefault(own, name)) != name:
            raise ValueError(
                f"{spec.key}: the source's '{other}' and '{name}' would both be called "
                f"'{_renamed(own, spec.rename_suffix)}'. List the components with their suffix in "
                f"the source ({_quoted(asked)}), which keeps it"
            )
    return names


def _without_suffix(name: str, dropped: str | None, reached: Collection[str]) -> str:
    """The instance `name` without the source's suffix `dropped`; `name`
    when it has another, or when what is left is another `reached` one's."""
    implementation, suffix = parse_instance_name(name)
    if dropped is None or suffix is None:
        return name
    if suffix == dropped:
        short = implementation
    elif suffix.startswith(f"{dropped}_"):
        short = f"{implementation}{INSTANCE_SEPARATOR}{suffix[len(dropped) + 1:]}"
    else:
        return name
    return name if short in reached else short


def _quoted(names: Collection[str]) -> str:
    return ", ".join(f"'{name}'" for name in names)


def _not_wired(roots: Collection[str]) -> str:
    return f"{_quoted(roots)} is not wired" if len(roots) == 1 else f"none of {_quoted(roots)} is wired"


def _resolve_in_source(manifest: Mapping, name: str, where: str) -> str:
    try:
        return instance_named_in_manifest(manifest, name)
    except ComponentNotFoundError as error:
        raise ValueError(f"{where}: {error}") from None
    except ComponentDependencyError as error:
        raise ComponentDependencyError(f"{where}: {error}") from None


def _reached(
        stored: Mapping[str, Mapping], roots: Sequence[str], bound: Collection[str] = (),
) -> tuple[list[str], set[str]]:
    """(`roots` and every stored instance they were wired to; the `bound`
    ones met), stopping at a bound prerequisite, which this session provides
    instead."""
    reached: list[str] = []
    reached_bindings: set[str] = set()
    pending = list(reversed(roots))
    while pending:
        name = pending.pop()
        if name in bound:
            reached_bindings.add(name)
            continue
        if name in reached:
            continue
        reached.append(name)
        dependencies = stored[name].get("dependencies") or {}
        pending.extend(
            target for target in reversed(list(dependencies.values()))
            if target in stored
        )
    return reached, reached_bindings


@dataclass(frozen=True)
class ImportableComponent:
    """A component a checkpoint holds that a session may import."""

    #: Its instance name in the source run: the key of its import.
    name: str
    #: The other instances it was wired to, imported with it.
    brings: tuple[str, ...]
    #: Why importing it as it was wired is refused, by one of those (this
    #: session's own instance in its place, `overwritten_dependencies`, may do).
    problem: str | None = None


def importable_components(manifest: Mapping, registry: Mapping[str, type]) -> list[ImportableComponent]:
    """What an import may name in the checkpoint of `manifest`, by name."""
    stored = manifest["components"]
    found = []
    for name in sorted(stored):
        if _import_problem(name, stored[name], registry):
            continue
        brings = _reached(stored, [name])[0][1:]
        problems = [problem for each in brings if (problem := _import_problem(each, stored[each], registry))]
        found.append(ImportableComponent(name, tuple(brings), "\n".join(problems) or None))
    return found


def _import_problem(
        name: str,
        info: Mapping[str, Any],
        registry: Mapping[str, type],
) -> str | None:
    """Why `name` cannot be imported, or None.

    What restore itself checks -- a class no longer registered, registered
    as another kind, or declaring a prerequisite its wiring lacks -- is left
    to restore. These are what only an import has to refuse.
    """
    if info.get("component_type") != "Resource":
        return (
            f"'{name}' is a {info.get('component_type')}; only resources can "
            "be imported"
        )
    component_class = registry.get(implementation_of(name))
    if component_class is None:
        return None
    if getattr(component_class, "singleton", False):
        return (
            f"'{name}' is @singleton: it belongs to the run it was built in, "
            "so it cannot be imported. Give what needs it this session's own "
            "instance with `overwritten_dependencies`."
        )
    companions = sorted(
        edge.asked for edge in declared_edges(component_class)
        if edge.kind is EdgeKind.COMPANION
    )
    if companions:
        return (
            f"'{name}' activates {companions} (@activates): those carry out the "
            "source run's behaviour, and here they would be activated anew "
            "and wired by this session, so the import is refused. Give what "
            "needs it this session's own instance with "
            "`overwritten_dependencies`."
        )
    return None


def _renamed(name: str, suffix: str | None) -> str:
    if suffix is None:
        return name
    implementation, own_suffix = parse_instance_name(name)
    if own_suffix is None:
        return f"{implementation}{INSTANCE_SEPARATOR}{suffix}"
    return f"{implementation}{INSTANCE_SEPARATOR}{suffix}_{own_suffix}"


__all__ = [
    "FROM_KEY",
    "IMPORT_COMPONENTS_KEY",
    "IMPORTED_INTO_NAMESPACE_KEY",
    "ComponentImport",
    "ImportableComponent",
    "IMPORTS_STATE_KEY",
    "PlannedImport",
    "import_entry_schema",
    "importable_components",
    "instance_named_in_manifest",
    "parse_imports",
    "plan_import",
    "stored_bindings",
]
