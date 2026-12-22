"""`docs/reference/builtin-components.md` keeps its prose by hand, so it is
checked against the registry (the component catalog): every built-in is
documented on it or on a reference page it links to, and every component
its summary tables list is registered for that session type."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from naavik.components.catalog import SESSION_TYPES, component_catalog

REFERENCE = Path(__file__).resolve().parents[3] / "docs" / "reference"
PAGE = REFERENCE / "builtin-components.md"
#: Each session type's section, from its heading to the next of the same level.
SECTIONS = {"training": "## Training built-ins", "analysis": "## Analysis built-ins"}

_TABLE_ROW = re.compile(r"^\| `([a-z0-9_]+)` \|", re.M)
_LINK = re.compile(r"\]\(([\w\-./]+\.md)(?:#[\w\-]*)?\)")
_NAMED = re.compile(r"`([a-z0-9_]+)`")


def _builtins(session_type: str) -> set[str]:
    return {entry.name for entry in component_catalog(session_type)
            if entry.implementation.startswith("naavik.")}


def _section(session_type: str) -> str:
    text = PAGE.read_text(encoding="utf-8")
    start = text.index(SECTIONS[session_type])
    end = text.find("\n## ", start + 1)
    return text[start:] if end == -1 else text[start:end]


def _summary_table(section: str) -> set[str]:
    """The names in the section's first table: its `| Name | Kind |` one."""
    table = section[section.index("| Name | Kind |"):]
    table = table[:table.find("\n\n")]
    return set(_TABLE_ROW.findall(table))


def _documented_names() -> set[str]:
    text = PAGE.read_text(encoding="utf-8")
    pages = {PAGE}
    for target in _LINK.findall(text):
        linked = (PAGE.parent / target).resolve()
        if linked.parent == REFERENCE and linked.exists():
            pages.add(linked)
    return {name for page in pages for name in _NAMED.findall(page.read_text(encoding="utf-8"))}


@pytest.mark.parametrize("session_type", SESSION_TYPES)
def test_every_builtin_is_documented(session_type, image_datasets):
    assert sorted(_builtins(session_type) - _documented_names()) == []


@pytest.mark.parametrize("session_type", sorted(SECTIONS))
def test_every_listed_component_is_registered(session_type):
    listed = _summary_table(_section(session_type))
    assert listed, "the section's summary table was not found"
    assert sorted(listed - _builtins(session_type)) == []
