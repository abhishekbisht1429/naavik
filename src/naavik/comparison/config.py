"""Experiments' configs compared by what they mean (the semantic lens, L1):
component by component, whatever layout each session file uses, with the
defaults each component and `session_config` use filled in, numbers compared
as numbers; each value with where it comes from (`effective`).

A component is matched by its instance name (`impl` or `impl#suffix`), so
two experiments differ in a component when one has it and the other does
not, and a component's parameters are compared among the experiments that
have it: a component replaced by another (a role bound to another
implementation) shows as one absent and the other present, never as their
parameters compared one by one. Lists are compared whole."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Mapping, Sequence

from naavik.comparison.effective import DEFAULT, LAUNCH, EffectiveConfig, Origin
from naavik.reporting.config_paths import parse_path, same_value
from naavik.reporting.summary import DEFAULT_IGNORED_KEYS, DEFAULT_SEED_KEYS



def _places(keys: Iterable[str]) -> tuple[tuple[str | None, tuple[str, ...]], ...]:
    """Reporting's config paths `keys` as (component, path within it), None for the session's own entries: a
    component by its name, wherever a session file lists it (`ddp`, `resources.ddp`)."""
    made = []
    for key in keys:
        path = tuple(str(part) for part in parse_path(key))
        if path[0] == "session_config":
            made.append((None, path))
        else:
            name, *within = path[1:] if path[0] == "resources" else path
            made.append((name, tuple(within)))
    return tuple(dict.fromkeys(made))


#: Places that differ between experiments by construction, so they say
#: nothing about one (`reporting.summary.DEFAULT_IGNORED_KEYS`: each
#: experiment's own folder; the rendezvous a launch picks), as (component, path).
IGNORED = _places(DEFAULT_IGNORED_KEYS)

#: What `config_comparison` fills in for a component the session leaves a
#: setting of out: `defaults(config, implementation)` -> the component's
#: settings and their defaults, or None when not known.
Defaults = Callable[[EffectiveConfig, str], Mapping[str, Any] | None]


@dataclass(frozen=True)
class Value:
    """One experiment's value of a fact. `present`: the experiment has it
    (else its component, or the setting, is not there and `value` is None);
    `default`: not written, the default filled in."""

    value: Any
    present: bool = True
    default: bool = False
    origin: Origin | None = None


@dataclass(frozen=True)
class Fact:
    """A setting, as mission files address it (`component`, None for the
    session's own entries, and `path` within it), with each compared
    experiment's value in order."""

    component: str | None
    path: tuple[str, ...]
    values: tuple[Value, ...]

    @property
    def address(self) -> str:
        from naavik.config_files.address import Address

        return Address(self.component, self.path).describe()

    @property
    def varying(self) -> bool:
        return len({_key(value) for value in self.values}) > 1


@dataclass(frozen=True)
class Component:
    """A component instance of any of the experiments, and which have it."""

    name: str
    implementation: str
    present: tuple[bool, ...]


@dataclass(frozen=True)
class ConfigComparison:
    """Experiments' configs compared (`config_comparison`): those compared
    (`experiments`, in order; one whose session is not known is left out and
    said in `problems`), every component and which have it, and every fact:
    those that differ between them (`varying`) and those they share."""

    experiments: tuple[str, ...]
    components: tuple[Component, ...]
    varying: tuple[Fact, ...]
    shared: tuple[Fact, ...]
    #: Whether every component's defaults are filled in (from the code as it
    #: is now); when not, `problems` says why.
    defaults_filled: bool = False
    problems: tuple[str, ...] = field(default=())


def config_comparison(configs: Sequence[EffectiveConfig], *, defaults: Defaults | str | None = "catalog"
                      ) -> ConfigComparison:
    """`configs` compared by what they mean (see the module). `defaults`:
    the components' defaults (`catalog`: each repository's catalog as its
    code is now, `CatalogDefaults`; None: none filled in). `session_config`'s
    own defaults are always filled in."""
    from naavik.components.config import parse_session_config

    problems: list[str] = []
    compared: list[EffectiveConfig] = []
    views = []
    for config in configs:
        if config.session is None:
            problems.append(f"{config.experiment} is left out: " + "; ".join(config.problems or ("no session",)))
            continue
        try:
            views.append(parse_session_config(config.session))
        except (TypeError, ValueError) as error:
            problems.append(f"{config.experiment} is left out: its session does not read ({error})")
            continue
        compared.append(config)
    if defaults == "catalog":
        defaults = CatalogDefaults()
    filled_by = defaults if callable(defaults) else None

    rows: dict[tuple[str | None, tuple[str, ...]], list[Value]] = {}
    names: dict[str, str] = {}
    present: dict[str, list[bool]] = {}

    def put(component: str | None, path: tuple[str, ...], index: int, value: Value) -> None:
        if (component, path) in IGNORED:
            return
        rows.setdefault((component, path), [Value(None, present=False)] * len(compared))[index] = value

    for index, (config, view) in enumerate(zip(compared, views)):
        for key, entry in view.framework.items():
            filled = _session_defaults() if key == "session_config" else {}
            written = entry if isinstance(entry, Mapping) else None
            for path, value, default in _filled_leaves(written if written is not None else entry, filled, (key,)):
                origin = (Origin(DEFAULT, at="session_config's default") if default
                          else config.origin_of(path))
                put(None, path, index, Value(value, default=default, origin=origin))
        for name, entry in view.components.items():
            from naavik.components.naming import implementation_of

            names.setdefault(name, implementation_of(name))
            present.setdefault(name, [False] * len(compared))[index] = True
            filled = (filled_by(config, names[name]) or {}) if filled_by is not None else {}
            where = _entry_place(config.session, name)
            for path, value, default in _filled_leaves(entry.comparable, filled, ()):
                origin = (Origin(DEFAULT, at=f"{names[name]}'s default") if default else
                          None if where is None else config.origin_of((*where, *_written_path(entry, path))))
                put(name, path, index, Value(value, default=default, origin=origin))
    unfilled = list(getattr(filled_by, "problems", [])) if filled_by is not None else []
    problems += unfilled

    order = {name: position for position, name in enumerate([None, *present])}
    facts = [Fact(component, path, tuple(values)) for (component, path), values in
             sorted(rows.items(), key=lambda item: (order[item[0][0]], 0))]
    return ConfigComparison(
        experiments=tuple(config.experiment for config in compared),
        components=tuple(Component(name, names[name], tuple(flags)) for name, flags in present.items()),
        varying=tuple(fact for fact in facts if fact.varying),
        shared=tuple(fact for fact in facts if not fact.varying),
        defaults_filled=filled_by is not None and not unfilled,
        problems=tuple(problems))


#: What tells replicates apart: the seed (`reporting.summary.DEFAULT_SEED_KEYS`).
SEEDS = _places(DEFAULT_SEED_KEYS)


def same_configuration(found: ConfigComparison, *, apart=SEEDS) -> tuple[tuple[str, ...], ...]:
    """The compared experiments in groups of the same configuration: equal
    in every fact but those `apart` (the seed), a path filled in when launched
    compared as written (`${path:datasets}/x` is the same whichever host it
    names); then the seeds tell replicates apart. Groups in the order first met."""
    groups: dict[tuple, list[str]] = {}
    facts = [fact for fact in (*found.varying, *found.shared) if (fact.component, fact.path) not in apart]
    for index, experiment in enumerate(found.experiments):
        key = tuple(value_key(fact.values[index]) for fact in facts)
        groups.setdefault(key, []).append(experiment)
    return tuple(tuple(group) for group in groups.values())


def value_key(value: Value) -> str:
    """What two values are equal by, when experiments are compared: the value, a default alike however it
    came; a path filled in at launch by what was written."""
    origin = value.origin
    if value.present and origin is not None and origin.kind == LAUNCH and origin.as_written is not None:
        return json.dumps(["as written", origin.as_written])
    return _key(value)


class CatalogDefaults:
    """Each component's defaults from its repository's catalog, as the code
    is now (`read_catalog`, in the components process; read once per
    repository, session type and components package). What cannot be read
    is said once in `problems`, and fills in nothing."""

    def __init__(self, *, timeout: float = 60) -> None:
        self.timeout = timeout
        self.problems: list[str] = []
        self._catalogs: dict[tuple, Any] = {}

    def __call__(self, config: EffectiveConfig, implementation: str) -> Mapping[str, Any] | None:
        from naavik.components.isolated_project import CatalogError
        from naavik.launcher.errors import NotFound
        from naavik.launcher.framework import session_type_of

        session = config.session or {}
        settings = session.get("session_config") if isinstance(session.get("session_config"), Mapping) else {}
        try:
            session_type = session_type_of(session)
        except (TypeError, ValueError):
            return None
        key = (config.repository, session_type, settings.get("components_package"))
        if key not in self._catalogs:
            self._catalogs[key] = None
            if config.repository is None:
                self.problems.append(f"defaults are not filled in for {config.launch}: its receipt does not record "
                                     f"its repository")
            else:
                from naavik.components.isolated_project import read_catalog

                try:
                    self._catalogs[key] = read_catalog(config.repository, session_type=session_type,
                                                       components_package=key[2], timeout=self.timeout)
                except CatalogError as error:
                    self.problems.append(f"defaults are not filled in for {config.repository} "
                                         f"({session_type}): its catalog cannot be read ({error})")
        catalog = self._catalogs[key]
        if catalog is None:
            return None
        try:
            entry = catalog.component(implementation)
        except NotFound:
            return None
        return schema_defaults(entry.config_schema)


def schema_defaults(schema: Mapping | None) -> dict[str, Any]:
    """The settings a component's `config_schema` gives a default, with it."""
    properties = (schema or {}).get("properties") if isinstance(schema, Mapping) else None
    if not isinstance(properties, Mapping):
        return {}
    return {key: item["default"] for key, item in properties.items() if isinstance(item, Mapping) and "default" in item}


def _session_defaults() -> dict[str, Any]:
    from naavik.session.config import describe_session_config

    return dict(describe_session_config().optional)


def _filled_leaves(written: Any, defaults: Mapping[str, Any], prefix: tuple[str, ...]
                   ) -> Iterable[tuple[tuple, Any, bool]]:
    """(path, value, whether a default) of `written`'s leaves (lists whole) and of each default it leaves out."""
    if isinstance(written, Mapping):
        for key, value in written.items():
            yield from _leaves(value, (*prefix, str(key)), False)
        for key, value in defaults.items():
            if key not in written:
                yield from _leaves(value, (*prefix, key), True)
    else:
        yield from _leaves(written, prefix, False)


def _leaves(value: Any, path: tuple, default: bool) -> Iterable[tuple[tuple, Any, bool]]:
    if isinstance(value, Mapping) and value:
        for key, item in value.items():
            yield from _leaves(item, (*path, str(key)), default)
    else:
        yield path, value, default


def _entry_place(session: Mapping, name: str) -> tuple[str, ...] | None:
    from naavik.launcher.framework import find_entry_path

    return find_entry_path(session, name)


def _written_path(entry, path: tuple[str, ...]) -> tuple[str, ...]:
    """`path` in a component's comparable entry, as its entry writes it (its wiring under its own key)."""
    from naavik.components.config import DEPENDENCY_BINDINGS_KEY

    if path and path[0] == DEPENDENCY_BINDINGS_KEY and entry.wiring_key not in (None, DEPENDENCY_BINDINGS_KEY):
        return (entry.wiring_key, *path[1:])
    return path


def _key(value: Value) -> str:
    """Equal for values that mean the same (`same_value`); absent apart from any value."""
    return "absent" if not value.present else same_value(value.value)
