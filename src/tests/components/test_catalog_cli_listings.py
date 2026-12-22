"""`naavik components roles|events`: the declared roles and the event
types on the command line, as a table or as JSON."""

import json

from naavik.cli import main as naavik_cli
from naavik.components.catalog import event_catalog, role_catalog


def test_roles_are_listed_with_their_kind_and_as_json(capsys):
    assert naavik_cli(["components", "roles"]) == 0
    table = capsys.readouterr().out
    roles = role_catalog()
    assert roles and all(role.name in table for role in roles)
    assert any(line.endswith("(deprecated)") for line in table.splitlines()) == any(
        role.deprecated for role in roles)
    assert naavik_cli(["components", "roles", "--session-type", "analysis", "--json"]) == 0
    assert json.loads(capsys.readouterr().out) == [role.as_json() for role in role_catalog("analysis")]


def test_event_types_are_listed_with_their_version_and_as_json(capsys):
    assert naavik_cli(["components", "events"]) == 0
    table = capsys.readouterr().out
    assert "checkpoint.saved" in table and " v1 " in table and "(deprecated)" not in table
    assert naavik_cli(["components", "events", "--json"]) == 0
    listed = json.loads(capsys.readouterr().out)
    assert [entry["name"] for entry in listed] == [entry.name for entry in event_catalog()]
    assert all("data_schema" in entry for entry in listed)


def test_a_listing_imports_the_package_it_is_given_first(capsys):
    assert naavik_cli(["components", "events", "--components-package", "no_such_package_here"]) == 2
    assert "cannot import --components-package" in capsys.readouterr().err
