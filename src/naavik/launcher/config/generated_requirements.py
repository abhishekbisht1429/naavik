"""What a requirements file made by `naavik update-requirements` was made
from: the dependencies `pyproject.toml` declares, and the header that
records them. A file without the header is written by hand: nothing is known
of what it should hold."""

from __future__ import annotations

import json
import tomllib
from dataclasses import dataclass

from packaging.requirements import InvalidRequirement, Requirement
from packaging.utils import canonicalize_name

from naavik.launcher.config.requirements import RequirementsError
from naavik.launcher.names import hash_value

PYPROJECT = "pyproject.toml"
COMMAND = "naavik update-requirements"
MARK = f"# Made by `{COMMAND}` from {PYPROJECT}; do not edit."
_INPUTS = "# inputs: "


@dataclass(frozen=True)
class Header:
    """The options the file was made with, and the hash of the dependencies."""

    python_version: str
    extras: tuple[str, ...]
    extra_index_urls: tuple[str, ...]
    resolver: str
    dependencies: str

    def lines(self) -> list[str]:
        return [MARK, _INPUTS + json.dumps({
            "python_version": self.python_version, "extras": list(self.extras),
            "extra_index_urls": list(self.extra_index_urls), "resolver": self.resolver,
            "dependencies": self.dependencies})]


def read_header(text: str) -> Header | None:
    """The header of a requirements file; None: it was written by hand.
    Raises `RequirementsError` when the header was changed by hand."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != MARK:
        return None
    try:
        raw = json.loads(lines[1].removeprefix(_INPUTS))
        texts = [raw["python_version"], raw["resolver"], raw["dependencies"], *raw["extras"],
                 *raw["extra_index_urls"]]
        if not all(isinstance(item, str) for item in texts):
            raise TypeError
        return Header(raw["python_version"], tuple(raw["extras"]), tuple(raw["extra_index_urls"]),
                      raw["resolver"], raw["dependencies"])
    except (IndexError, KeyError, TypeError, ValueError):
        raise RequirementsError(["its header cannot be read"]) from None


def declared_dependencies(pyproject: bytes | None, extras: tuple[str, ...] = ()) -> tuple[str, ...]:
    """The dependencies `pyproject.toml` declares, with those of `extras`
    (which may name the project's other extras), as normalized texts."""
    if pyproject is None:
        raise RequirementsError([f"there is no {PYPROJECT}"])
    try:
        project = tomllib.loads(pyproject.decode()).get("project")
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as error:
        raise RequirementsError([f"{PYPROJECT} cannot be read ({error})"]) from None
    if not isinstance(project, dict):
        raise RequirementsError([f"{PYPROJECT} has no [project] table"])
    dynamic = project.get("dynamic", [])
    if "dependencies" in dynamic or (extras and "optional-dependencies" in dynamic):
        raise RequirementsError([f"{PYPROJECT} says its dependencies are dynamic: only its build knows them"])
    name = canonicalize_name(str(project.get("name", "")))
    optional = {canonicalize_name(key): value for key, value in project.get("optional-dependencies", {}).items()}
    waiting, seen, found = [canonicalize_name(extra) for extra in extras], set(), set()
    texts = list(project.get("dependencies", []))
    while True:
        for text in texts:
            try:
                requirement = Requirement(text)
            except (InvalidRequirement, TypeError) as error:
                raise RequirementsError([f"{PYPROJECT}: {text!r} is not a valid requirement ({error})"]) from None
            if canonicalize_name(requirement.name) == name:
                waiting += [canonicalize_name(extra) for extra in sorted(requirement.extras)]
            else:
                found.add(str(requirement))
        waiting = [extra for extra in waiting if extra not in seen]
        if not waiting:
            return tuple(sorted(found))
        extra = waiting.pop(0)
        seen.add(extra)
        if extra not in optional:
            raise RequirementsError([f"{PYPROJECT} has no extra '{extra}'"])
        texts = optional[extra]


def dependencies_hash(dependencies: tuple[str, ...]) -> str:
    return hash_value(list(dependencies))


def out_of_date(text: str, pyproject: bytes | None, python_version: str | None) -> str | None:
    """Why a requirements file is not what `pyproject.toml` and
    `python_packages.python_version` ask for now; None when it is, or when it
    was written by hand."""
    try:
        header = read_header(text)
        if header is None:
            return None
        if python_version is not None and header.python_version != python_version:
            return f"it is for Python {header.python_version}, and python_packages.python_version is {python_version}"
        if dependencies_hash(declared_dependencies(pyproject, header.extras)) != header.dependencies:
            return f"the dependencies in {PYPROJECT} changed"
    except RequirementsError as error:
        return str(error)
    return None
