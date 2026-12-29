"""`@configuration_schema`: the dataclass a component's configuration is
parsed into, declared on the class rather than in its body."""

from dataclasses import dataclass

import pytest

from naavik.components import Resource, component_config_problems, configuration_schema, singleton


@dataclass(frozen=True)
class _Schema:
    width: int
    label: str = "default"


@dataclass(frozen=True)
class _OtherSchema:
    depth: int


class _Plain(Resource):
    def setup(self, session):
        pass

    def teardown(self, session):
        pass


def test_a_component_is_given_its_configuration_parsed():
    @configuration_schema(_Schema)
    class Decorated(_Plain):
        name = "decorated"

    assert Decorated({"width": 4})._cfg == _Schema(4)
    [unknown] = component_config_problems(Decorated, {"width": 4, "depth": 2})
    assert "Invalid decorated config" in unknown and "['depth']" in unknown
    assert component_config_problems(_Plain, {"anything": 1}) == ()     # the base has none still


def test_it_goes_with_other_decorators_in_either_order():
    @singleton
    @configuration_schema(_Schema)
    class Above(_Plain):
        pass

    @configuration_schema(_Schema)
    @singleton
    class Below(_Plain):
        pass

    for component in (Above, Below):
        assert component({"width": 4})._cfg == _Schema(4) and component.singleton


def test_a_subclass_inherits_the_schema_or_has_its_own():
    @configuration_schema(_Schema)
    class Parent(_Plain):
        pass

    class Same(Parent):
        pass

    @configuration_schema(_OtherSchema)
    class Own(Parent):
        pass

    assert Same({"width": 4})._cfg == _Schema(4)
    assert Own({"depth": 2})._cfg == _OtherSchema(2)
    assert Parent({"width": 4})._cfg == _Schema(4)


def test_a_schema_given_twice_is_refused():
    with pytest.raises(TypeError, match="Twice is given a configuration schema twice"):
        @configuration_schema(_Schema)
        class Twice(_Plain):
            config_schema = _OtherSchema


@pytest.mark.parametrize("schema", [dict, {"width": int}, _Schema(4), None])
def test_what_is_not_a_dataclass_is_refused_where_the_class_is_defined(schema):
    with pytest.raises(TypeError, match="must be a dataclass"):
        @configuration_schema(schema)
        class Refused(_Plain):
            pass


def test_a_field_the_component_would_never_be_given_is_refused():
    @dataclass(frozen=True)
    class Reserved:
        dependency_bindings: dict

    with pytest.raises(TypeError, match="reserved"):
        @configuration_schema(Reserved)
        class Refused(_Plain):
            pass


def test_it_is_for_components_and_takes_the_dataclass():
    with pytest.raises(TypeError, match="can only be applied to"):
        configuration_schema(_Schema)(_OtherSchema)
    with pytest.raises(TypeError, match=r"@configuration_schema\(MyConfig\)"):
        @configuration_schema
        class Refused(_Plain):
            pass
