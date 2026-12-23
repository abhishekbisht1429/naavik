"""Experiments' configs compared by what they mean (the semantic lens, L1):
component by component, whatever layout each session file uses, with the
defaults each component and `session_config` use filled in, numbers compared
as numbers; each value with where it comes from (`effective`).

A component is matched by its instance name (`impl` or `impl#suffix`). One
that not every experiment has is a fact of its own (`the X entry`: there or
not), and its settings are compared among the experiments that have it: they
come with it (`ConfigComparison.within`), and never tell apart an experiment
that has the component from one that has not, however many they are. Where a
binding names the component (`role_bindings.model: X`), the binding is what
differs: a component that took another's place is one difference, the
binding's (`ConfigComparison.counted`). Lists are compared whole."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from functools import cached_property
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
    #: Whether every component's defaults are filled in; when not, `problems` says why.
    defaults_filled: bool = False
    #: Every experiment's defaults are those its launch kept (`EffectiveConfig.defaults`); else some are those of
    #: the code as it is now, which may have changed since.
    defaults_kept: bool = False
    problems: tuple[str, ...] = field(default=())
    #: What comes with a component not every experiment has: its settings equal in every one that has it (and
    #: its own fact, where a binding of each that has it names it). Told apart by what `varying` holds.
    within: tuple[Fact, ...] = ()

    @property
    def facts(self) -> tuple[Fact, ...]:
        """Every fact: those that differ, those shared, those that come with a component."""
        return (*self.varying, *self.shared, *self.within)

    def counted(self, fact: Fact, index: int) -> bool:
        """Whether experiment `index`'s value of `fact` counts when it is compared with another's. Not a setting
        of a component it does not have: the component's own fact says that, once. Nor the own fact of a
        component one of its bindings names: the binding says it, so a component that took another's place
        is one difference."""
        return _counted(fact, index, self._present, self._bound)

    def differ(self, fact: Fact, a: int, b: int) -> bool:
        """Whether experiments `a` and `b` are told apart by `fact`: both count, and their values differ (a
        path filled in at launch compared as written, `value_key`)."""
        return (self.counted(fact, a) and self.counted(fact, b)
                and value_key(fact.values[a]) != value_key(fact.values[b]))

    @cached_property
    def _present(self) -> dict[str, tuple[bool, ...]]:
        return {component.name: component.present for component in self.components}

    @cached_property
    def _bound(self) -> tuple[frozenset[str], ...]:
        return _bound(self.facts, self._present, len(self.experiments))


def _bound(facts: Iterable[Fact], present: Mapping[str, Sequence[bool]], count: int) -> tuple[frozenset[str], ...]:
    """Each experiment's components that one of its bindings names (`role_bindings`, a component's
    `dependency_bindings`)."""
    from naavik.components.config import DEPENDENCY_BINDINGS_KEY, ROLE_BINDINGS_KEY

    bound: list[set[str]] = [set() for _ in range(count)]
    for fact in facts:
        if fact.path[:1] != ((ROLE_BINDINGS_KEY,) if fact.component is None else (DEPENDENCY_BINDINGS_KEY,)):
            continue
        for index, value in enumerate(fact.values):
            if value.present and isinstance(value.value, str) and value.value in present:
                bound[index].add(value.value)
    return tuple(frozenset(names) for names in bound)


def _counted(fact: Fact, index: int, present: Mapping[str, Sequence[bool]], bound: Sequence[frozenset[str]]) -> bool:
    has = present.get(fact.component) if fact.component is not None else None
    if has is None:
        return True
    if fact.path:
        return has[index]
    return not (has[index] and fact.component in bound[index])


def config_comparison(configs: Sequence[EffectiveConfig], *, defaults: Defaults | str | None = "catalog"
                      ) -> ConfigComparison:
    """`configs` compared by what they mean (see the module). `defaults`:
    the components' defaults (`catalog`: as each launch's receipt keeps them,
    else its repository's catalog as its code is now, `LaunchDefaults`; None:
    none filled in). `session_config`'s own defaults are always filled in (as
    the receipt keeps them, else the framework's as it is now)."""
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
        defaults = LaunchDefaults()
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
            filled = _session_defaults(config) if key == "session_config" else {}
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

    # A component not every experiment has: a fact of its own, its implementation where it is there.
    for name, flags in present.items():
        if not all(flags):
            rows[(name, ())] = [Value(names[name]) if flag else Value(None, present=False) for flag in flags]
    order = {name: position for position, name in enumerate([None, *present])}
    facts = [Fact(component, path, tuple(values)) for (component, path), values in
             sorted(rows.items(), key=lambda item: (order[item[0][0]], bool(item[0][1])))]
    bound = _bound(facts, present, len(compared))
    varying, shared, within = [], [], []
    for fact in facts:
        counts = [_counted(fact, index, present, bound) for index in range(len(compared))]
        if len({_key(value) for value, counted in zip(fact.values, counts) if counted}) > 1:
            varying.append(fact)
        else:
            (shared if all(counts) else within).append(fact)
    return ConfigComparison(
        experiments=tuple(config.experiment for config in compared),
        components=tuple(Component(name, names[name], tuple(flags)) for name, flags in present.items()),
        varying=tuple(varying), shared=tuple(shared), within=tuple(within),
        defaults_filled=filled_by is not None and not unfilled,
        defaults_kept=bool(compared) and all(config.defaults is not None for config in compared),
        problems=tuple(problems))


#: What tells replicates apart: the seed (`reporting.summary.DEFAULT_SEED_KEYS`).
SEEDS = _places(DEFAULT_SEED_KEYS)


def same_configuration(found: ConfigComparison, *, apart=SEEDS) -> tuple[tuple[str, ...], ...]:
    """The compared experiments in groups of the same configuration: equal
    in every fact but those `apart` (the seed), a path filled in when launched
    compared as written (`${path:datasets}/x` is the same whichever host it
    names); then the seeds tell replicates apart. Groups in the order first met."""
    groups: dict[tuple, list[str]] = {}
    facts = [fact for fact in found.facts if (fact.component, fact.path) not in apart]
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


class LaunchDefaults:
    """Each component's defaults as its launch's receipt keeps them (`EffectiveConfig.defaults`: what its code
    filled in when it was launched); for a launch whose receipt keeps none, from its repository's catalog as its
    code is now (`CatalogDefaults`, asked only then). `problems`, `timed_out`: the catalog's."""

    def __init__(self, *, timeout: float = 60) -> None:
        self._catalog = CatalogDefaults(timeout=timeout)

    @property
    def problems(self) -> list[str]:
        return self._catalog.problems

    @property
    def timed_out(self) -> bool:
        return self._catalog.timed_out

    def __call__(self, config: EffectiveConfig, implementation: str) -> Mapping[str, Any] | None:
        if config.defaults is None:
            return self._catalog(config, implementation)
        components = config.defaults.get("components")
        found = components.get(implementation) if isinstance(components, Mapping) else None
        return found if isinstance(found, Mapping) else None


class CatalogDefaults:
    """Each component's defaults from its repository's catalog, as the code
    is now (`read_catalog`, in the components process; read once per
    repository, session type and components package). What cannot be read
    is said once in `problems`, and fills in nothing."""

    def __init__(self, *, timeout: float = 60) -> None:
        self.timeout = timeout
        self.problems: list[str] = []
        #: A catalog took too long to read: it may be read the next time (what was made without it is not to keep).
        self.timed_out = False
        self._catalogs: dict[tuple, Any] = {}

    def __call__(self, config: EffectiveConfig, implementation: str) -> Mapping[str, Any] | None:
        from naavik.components.isolated_project import CatalogError, CatalogTimeout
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
                    self.timed_out = self.timed_out or isinstance(error, CatalogTimeout)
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
    """The settings a component's `config_schema` gives a default, with it (`components.json_schema`'s)."""
    from naavik.components.json_schema import schema_defaults as of_schema

    return of_schema(schema)


def _session_defaults(config: EffectiveConfig) -> dict[str, Any]:
    """`session_config`'s own defaults for `config`: as its receipt keeps them, else the framework's as it is now."""
    from naavik.session.config import describe_session_config

    if config.defaults is not None and isinstance(config.defaults.get("session_config"), Mapping):
        return dict(config.defaults["session_config"])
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
