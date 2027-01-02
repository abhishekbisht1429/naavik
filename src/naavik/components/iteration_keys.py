"""How a component's class says which `iteration_context` keys it reads and
writes, and asking it.

Fixed keys are declared (`@reads`, `@writes`). Keys that depend on the
configuration come from a class method the component defines:

    @classmethod
    def reads(cls, cfg):
        return {"loss": cfg.loss_key}

naavik calls it with the component's parsed configuration (None without a
`config_schema`); one that also takes `dependency_cfgs` is given those of its
prerequisites, by the name it asks for each. A class has no instance, so
whatever asks -- the session canvas, before anything is built, or a running
session -- gets the same answer. While some settings are not known (asked at
launch, or refused), a use of one raises `SettingNotKnown`.

`context_reads(self)` / `context_writes(self)`, the earlier form, still
answers for a class that defines it, with a deprecation warning.
"""

from __future__ import annotations

import inspect
import os
import warnings
from collections.abc import Mapping
from functools import lru_cache
from typing import Any

from naavik.components.base import Component, IterationHook, Step
from naavik.components.config_schema import SettingNotKnown, UnreadSetting

SIDES = ("reads", "writes")

_DEPENDENCY_CFGS = "dependency_cfgs"


class KeysNotKnown(Exception):
    """Why a planned component's keys cannot be told. `at_launch`: nothing is
    wrong, a launch gives the setting they depend on."""

    def __init__(self, reason: str, *, at_launch: bool = False):
        super().__init__(reason)
        self.at_launch = at_launch


def takes_cfg(member: Any) -> bool:      # asked for each step of every iteration
    """Whether a class's own attribute called `reads` or `writes` is the
    method naavik asks: a class method taking `cfg`, and perhaps
    `dependency_cfgs`."""
    return isinstance(member, classmethod) and _parameters(member) in (("cfg",), ("cfg", _DEPENDENCY_CFGS))


@lru_cache(maxsize=1024)
def _parameters(member: classmethod) -> tuple[str, ...]:
    return tuple(inspect.signature(member.__func__).parameters)[1:]


def _answering(component_class: type, side: str) -> tuple[type, str] | None:
    """The class of its MRO that says what `component_class` reads or writes,
    and by which of its attributes: the nearest with either form (the
    current one, when it has both)."""
    for base in component_class.__mro__:
        if takes_cfg(vars(base).get(side)):
            return base, side
        if f"context_{side}" in vars(base):
            return base, f"context_{side}"
    return None


def key_method(component: Any, side: str) -> str:
    """The name of the method that says what `component` reads or writes."""
    former = f"context_{side}"
    if former in getattr(component, "__dict__", {}):
        return former           # replaced on the instance
    found = _answering(type(component), side)
    return former if found is None else found[1]


def settings_of(component: Any) -> Any:
    """The configuration `component`'s key methods are given: its `self.cfg`;
    of a planned one whose configuration cannot all be read, what can
    (`readable_config`); None without a `config_schema`."""
    state = component.__dict__
    for attribute in ("_cfg", "_readable_cfg"):
        if attribute in state:
            return state[attribute]
    return None if getattr(type(component), "config_schema", None) is None else UnreadSetting("cfg")


def from_settings(component: Any, side: str, dependencies: Mapping[str, Any]) -> Any:
    """What `component`'s class says it reads or writes, given its settings
    and those of `dependencies` (the name it asks -> the component), by the
    current form: what it declares, when nothing says otherwise."""
    base = next(base for base in type(component).__mro__ if takes_cfg(vars(base).get(side)))
    member = vars(base)[side]
    given = {}
    if _DEPENDENCY_CFGS in _parameters(member):
        given[_DEPENDENCY_CFGS] = {asked: settings_of(dependency) for asked, dependency in dependencies.items()}
    return member.__get__(None, type(component))(settings_of(component), **given)


def planned_keys(component: Any, side: str, ask) -> dict[str, str]:
    """`ask()`, the keys of a planned component (its constructor not run).
    Raises `KeysNotKnown`, saying why and what to do, when they cannot be
    told; what a refused answer raises, when all its settings are known."""
    unread = component.__dict__.get("_unread_settings", ())
    method = key_method(component, side)
    try:
        return ask()
    except SettingNotKnown as unknown:
        raise KeysNotKnown(f"What it {side} depends on the setting {unknown}.",
                           at_launch=unknown.at_launch) from None
    except Exception as error:
        if method.startswith("context_") and isinstance(error, AttributeError) and error.obj is component:
            if error.name in ("cfg", "_cfg"):
                raise KeysNotKnown(
                    f"{_shown(component, method)} uses self.cfg, which is there only once every setting can be "
                    f"read. Use {_instead(side)} instead: it is given those that can.",
                    at_launch=bool(unread) and all(setting.at_launch for setting in unread)) from None
            raise KeysNotKnown(
                f"{_shown(component, method)} uses self.{error.name}, which is not there before the component is "
                f"built. Use {_instead(side)} instead.") from None
        if unread:
            raise KeysNotKnown(
                f"What it {side} depends on settings that are not all known: "
                f"{', '.join(map(str, map(SettingNotKnown, unread)))}.",
                at_launch=all(setting.at_launch for setting in unread)) from None
        if isinstance(error, (RuntimeError, TypeError, ValueError)):
            raise
        raise KeysNotKnown(f"{_shown(component, method)} failed: {type(error).__name__}: {error}") from None


def _instead(side: str) -> str:
    return f"{side}(cls, cfg) or @{side}"


def _shown(component: Any, method: str) -> str:
    """A component's method and where its code is."""
    found = next((vars(base)[method] for base in type(component).__mro__ if method in vars(base)), None)
    code = getattr(inspect.unwrap(getattr(found, "__func__", found)), "__code__", None)
    if code is None:
        return f"{method}()"
    path = code.co_filename
    inside = os.path.relpath(path)
    return f"{method}() ({path if inside.startswith(os.pardir) else inside}, line {code.co_firstlineno})"


# -- what a class is told of how it says them ------------------------------------


def key_method_deprecations(component_class: type) -> tuple[str, ...]:
    """What is deprecated in how `component_class` says its keys, and what to
    do instead; a declaration a method hides is said too."""
    said = []
    for side in SIDES:
        found = _answering(component_class, side)
        if found is None or found[0] is Component:
            continue
        base, method = found
        if method != side:
            said.append(f"{base.__name__}.{method}() is deprecated: "
                        f"define {side}(cls, cfg), a class method, or declare fixed keys with @{side}(...)")
        declaring = next((other for other in component_class.__mro__ if f"declared_{side}" in vars(other)), Component)
        if declaring is not Component and issubclass(declaring, base):
            said.append(f"@{side} on {declaring.__name__} has no effect: {base.__name__}.{method}() says what it "
                        f"{side}. Keep one of them")
    return tuple(said)


def warn_of_ignored_members(component_class: type, stacklevel: int) -> None:
    """Warn of a step's or iteration hook's own attribute called `reads` or
    `writes` that is not the method naavik asks: it has no effect here."""
    if not issubclass(component_class, (Step, IterationHook)):
        return
    for side in SIDES:
        if side in vars(component_class) and not takes_cfg(vars(component_class)[side]):
            warnings.warn(
                f"{component_class.__name__}.{side} does not say what the component {side}: naavik asks a class "
                f"method, {side}(cls, cfg). Define it so, or give this attribute another name",
                FutureWarning, stacklevel=stacklevel + 1)


def refuse_second_declaration(component_class: type, side: str) -> None:
    """Raise TypeError when a class about to be given `@reads` or `@writes`
    also defines the method: only one could count."""
    if takes_cfg(vars(component_class).get(side)):
        raise TypeError(
            f"'{component_class.__name__}' has both @{side} and {side}(cls, cfg), and only one can say what it "
            f"{side}. Keep @{side} for fixed keys, or {side}(cls, cfg) for keys that depend on its settings.")


__all__ = [
    "SIDES",
    "KeysNotKnown",
    "from_settings",
    "key_method",
    "key_method_deprecations",
    "planned_keys",
    "refuse_second_declaration",
    "settings_of",
    "takes_cfg",
    "warn_of_ignored_members",
]
