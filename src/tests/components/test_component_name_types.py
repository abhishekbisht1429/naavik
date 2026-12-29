"""Component and role names must be non-empty strings: another type would be
registered and then never match a configuration key."""

from __future__ import annotations

import pytest

from naavik.components import Resource, Step, hook, requires_resource, resource, role, step


@pytest.mark.parametrize("name", [None, 3, 2.5, ("a",)])
@pytest.mark.parametrize("declare", [resource, step, hook])
def test_a_component_name_that_is_not_a_string_is_refused(declare, name):
    with pytest.raises(TypeError, match="must be a string"):
        declare(name)


@pytest.mark.parametrize("name", [None, 2])
def test_a_role_name_that_is_not_a_string_is_refused(name):
    with pytest.raises(TypeError, match="Role name must be a string"):
        role(name, Resource)


def test_a_required_name_that_is_not_a_string_is_refused():
    with pytest.raises(TypeError, match="must be a string"):
        requires_resource(7)


@pytest.mark.parametrize("name", ["", "   "])
def test_an_empty_name_is_refused(name):
    with pytest.raises(ValueError, match="must not be empty"):
        resource(name)


def test_a_string_name_still_registers():
    class Named(Step):
        def __init__(self, config):
            pass

        def run(self, session):
            pass

    assert step("name_types_ok")(Named) is Named
