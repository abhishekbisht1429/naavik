"""The hosts file (`hosts.yaml`) as text: its YAML read, nothing of what it
means (`names` has the earlier names, `schema` the settings)."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import yaml

from naavik.launcher.errors import Item, Location, PlanError, Problem, ProblemKind

#: The tag of `<<`, which may be written several times.
_MERGE = "tag:yaml.org,2002:merge"


def read_hosts_file(text: str, source: str) -> Any:
    """The value of a hosts file's `text`. Refused (`PlanError`, naming
    `source`): text that is not YAML, and a key written twice in one
    mapping, of which YAML would silently keep the last."""
    try:
        root = yaml.compose(text, Loader=yaml.SafeLoader)
        repeated = list(_repeated_keys(root)) if root is not None else []
        if not repeated:
            return yaml.safe_load(text)
    except yaml.YAMLError as error:
        raise PlanError([Problem(f"{source} is not valid YAML: {error}", ProblemKind.INVALID_VALUE,
                                 Location(source))]) from None
    problems = []
    for path, first, second in repeated:
        at = Location(source, path, file_separator=":")
        problems.append(Problem(
            f"{at} is written twice (lines {first.start_mark.line + 1} and "
            f"{second.start_mark.line + 1}); keep one", ProblemKind.CONFLICT, at))
    raise PlanError(problems)


def _repeated_keys(root: yaml.Node) -> Iterator[tuple]:
    """(path, first key, second key) of each key written again in its
    mapping. As written: what `<<` merges in is another mapping's, and a key
    beside it overrides it. A mapping used again by an alias is looked at once."""
    seen: set[int] = set()

    def walk(node: yaml.Node, path: tuple) -> Iterator[tuple]:
        if id(node) in seen:
            return
        seen.add(id(node))
        if isinstance(node, yaml.SequenceNode):
            for index, item in enumerate(node.value):
                yield from walk(item, (*path, Item(index)))
        elif isinstance(node, yaml.MappingNode):
            first: dict[tuple[str, str], yaml.Node] = {}
            for key, value in node.value:
                if not isinstance(key, yaml.ScalarNode):    # reading refuses it
                    continue
                here = (*path, key.value)
                name = (key.tag, key.value)
                if name in first and key.tag != _MERGE:
                    yield here, first[name], key
                first.setdefault(name, key)
                yield from walk(value, here)

    yield from walk(root, ())
