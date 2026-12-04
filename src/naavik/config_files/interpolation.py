"""What `${...}` may mean in a config.

Nothing resolves a config's values, so `${...}` is refused: it would reach
a component as the literal text. `\\${` writes a literal `${`.

The one form with a meaning is the path placeholder, `${path:NAME}`: a
directory whose place is not the config's to say. It may stand anywhere in
a string (`${path:imagenet}/train`). Whoever knows the places fills them
(`fill_paths`); until then the config cannot be used, and is refused
(`UnfilledPathError`) by everything that does not ask for placeholders.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from naavik.config_files.errors import ConfigFileError

# `${` not preceded by a backslash; `\${` is the escape for a literal `${`.
_INTERPOLATION = re.compile(r"(?<!\\)\$\{")
_ESCAPED = re.compile(r"\\\$\{")
_PATH_PLACEHOLDER = re.compile(r"(?<!\\)\$\{path:([A-Za-z0-9_-]+)\}")


@dataclass(frozen=True)
class PathPlaceholder:
    """One `${path:NAME}` in a config."""

    #: The value it is in, as problems name it (`dataset.root`).
    where: str
    name: str


class UnfilledPathError(ConfigFileError):
    """A config is used where its path placeholders have no path.

    `unfilled`: those placeholders, for a caller that can say what to do
    about them."""

    def __init__(self, message: str, unfilled: Sequence[PathPlaceholder]) -> None:
        super().__init__(message)
        self.unfilled = tuple(unfilled)

    def __reduce__(self):
        return type(self), (str(self), self.unfilled)

    @property
    def names(self) -> tuple[str, ...]:
        """The names without a path, each once, in order."""
        return tuple(dict.fromkeys(item.name for item in self.unfilled))


def path_placeholders(value: Any) -> list[PathPlaceholder]:
    """Every path placeholder in `value`, in order."""
    return [PathPlaceholder(_location(path), name)
            for path, text in _strings(value, ())
            for name in _PATH_PLACEHOLDER.findall(text)]


def fill_paths(value: Any, paths: Mapping[str, str], where: str) -> Any:
    """`value` with every path placeholder replaced by its path of `paths`.
    Raises `UnfilledPathError` listing every placeholder `paths` has no path
    for. Other `${...}` are left for `check_no_interpolation`."""
    unfilled = [item for item in path_placeholders(value) if item.name not in paths]
    if unfilled:
        raise _unfilled(unfilled, where)
    return _fill(value, paths)


def check_no_interpolation(value: Any, where: str, *, allow_path_placeholders: bool = False) -> None:
    """Refuse `${...}`: the config is never resolved, so an interpolation
    would reach a component as the literal text. Path placeholders are
    refused too (as `UnfilledPathError`) unless `allow_path_placeholders`,
    for a caller that keeps the text or fills it later."""
    for path, text in _strings(value, ()):
        # A placeholder leaves a character behind, so that what is around it
        # cannot join up into another `${`.
        if _INTERPOLATION.search(_PATH_PLACEHOLDER.sub("/", text)):
            raise ConfigFileError(
                f"{where}: {_location(path)} is {text!r}; interpolation (${{...}}) is not "
                "supported -- values are not resolved, so it would reach the "
                "component as this text. Share settings with includes; write "
                "\\${ for a literal ${, or ${path:NAME} for a named path"
            )
    if not allow_path_placeholders and (unfilled := path_placeholders(value)):
        raise _unfilled(unfilled, where)


def unescape(value: Any) -> Any:
    """`\\${` back to a literal `${`, everywhere in `value`."""
    if isinstance(value, str):
        return _ESCAPED.sub("${", value)
    if isinstance(value, Mapping):
        return {key: unescape(item) for key, item in value.items()}
    if isinstance(value, list):
        return [unescape(item) for item in value]
    return value


def _unfilled(unfilled: list[PathPlaceholder], where: str) -> UnfilledPathError:
    listed = ", ".join(f"${{path:{item.name}}} ({item.where})" for item in unfilled)
    return UnfilledPathError(f"{where}: no path is given here for {listed}", unfilled)


def _fill(value: Any, paths: Mapping[str, str]) -> Any:
    if isinstance(value, str):
        return _PATH_PLACEHOLDER.sub(lambda match: paths[match.group(1)], value)
    if isinstance(value, Mapping):
        return {key: _fill(item, paths) for key, item in value.items()}
    if isinstance(value, list):
        return [_fill(item, paths) for item in value]
    return value


def _strings(value: Any, path: tuple):
    if isinstance(value, str):
        yield path, value
    elif isinstance(value, Mapping):
        for key, item in value.items():
            yield from _strings(item, (*path, key))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from _strings(item, (*path, f"[{index}]"))


def _location(path: tuple) -> str:
    return ".".join(str(part) for part in path) or "(value)"
