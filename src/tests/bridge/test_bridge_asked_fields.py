"""The places of a session file say what each holds, a mapping or a list too, so that a mission or a launch can be
given its value in the fields the session's form has; given so, it is what runs."""

import subprocess

import pytest
import yaml

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_launch import BASE, bridge, launch_request  # noqa: F401,E402 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)
from naavik.session.ask_at_launch import ASK_AT_LAUNCH  # noqa: E402

CODE = """

from dataclasses import dataclass
from typing import Annotated, Literal, NotRequired, TypedDict

from naavik.components import Resource, configuration_schema, resource
from naavik.components.json_schema import Description


class Head(TypedDict):
    width: Annotated[int, Description("How many channels it has.")]
    bias: NotRequired[bool]


class Line(TypedDict):
    length: int


class Circle(TypedDict):
    radius: float


@dataclass(frozen=True)
class HeadedConfig:
    head: Annotated[Head | None, Description("The last layers.")] = None
    sizes: list[int] | None = None
    kind: Literal["narrow", "wide"] = "narrow"
    other: Head | None = None
    shape: Line | Circle | None = None
    extra: dict | None = None


@resource("headed")
@configuration_schema(HeadedConfig)
class Headed(Resource):
    def setup(self, session): pass
    def teardown(self, session): pass
"""


def add_headed(root, **settings):
    """Commits a component with nested settings to the project at `root`, its session file writing `settings` of it."""
    with (root / "my_project" / "components.py").open("a") as code:
        code.write(CODE)
    written = yaml.safe_load((root / BASE).read_text())
    written["sessions"][0].setdefault("resources", {})["headed"] = settings
    (root / BASE).write_text(yaml.safe_dump(written))
    for command in (["add", "-A"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "headed"]):
        subprocess.run(["git", "-C", str(root), *command], check=True, capture_output=True)


@pytest.fixture
def asking(bridge):  # noqa: F811
    api, root = bridge
    add_headed(root, head=ASK_AT_LAUNCH, sizes=ASK_AT_LAUNCH, other={"width": 1})
    return api


def places(api) -> dict:
    listed = api.get(f"/api/v1/session-addresses/{BASE}").json()["places"]
    return {place["at"][-1]: place for place in listed if "headed" in place["at"] and place["at"][-2:-1] == ["headed"]}


def test_a_mapping_and_a_list_say_what_they_hold_asked_or_written(asking):
    found = places(asking)
    assert {name for name, place in found.items() if place["asked"]} == {"head", "sizes"}
    for name in ("head", "other"):
        schema = found[name]["field_schema"]
        assert "width" in str(schema) and "bias" in str(schema), (name, schema)
    assert "array" in str(found["sizes"]["field_schema"])


def test_an_asked_mapping_and_list_are_given_whole(asking):
    given = [{"path": "resources.headed.head", "value_yaml": '{"width": 8}'},
             {"path": "resources.headed.sizes", "value_yaml": "[4, 5]"}]
    checked = asking.post("/api/v1/configs/check", json=launch_request(asking, *given)).json()
    assert checked["problems"] == [] and checked["would_do"]


def test_a_recipes_row_with_no_value_yet_is_refused_naming_it(asking):
    draft = asking.get(f"/api/v1/mission-draft/{BASE}").json()
    job = next(iter(draft["jobs"].values()))
    job["recipes"][0]["overrides"] = [{"component": "headed", "path": "head"}]
    previewed = asking.post("/api/v1/mission-files/preview", json={"mission": draft, "path": "missions/base.yaml"})
    assert "overrides[0].value is required" in previewed.text


def test_an_argument_of_a_named_class_is_what_that_class_says(asking, bridge):  # noqa: F811
    _, root = bridge
    written = yaml.safe_load((root / BASE).read_text())
    written["sessions"][0]["optimizer"] = {"optimizer": {"name": "AdamW", "kwargs": {"lr": ASK_AT_LAUNCH}}}
    (root / "asks_lr.yaml").write_text(yaml.safe_dump(written))
    listed = asking.get("/api/v1/session-addresses/asks_lr.yaml").json()["places"]
    schemas = {tuple(place["at"]): place["field_schema"] for place in listed}
    assert schemas[("optimizer", "optimizer", "kwargs", "lr")]["type"] == "number"
    assert "betas" in schemas[("optimizer", "optimizer", "kwargs")]["properties"]


def test_a_key_of_one_of_several_classes_is_what_the_class_that_has_it_says(bridge):  # noqa: F811
    api, root = bridge
    add_headed(root, shape={"radius": 2.5}, extra={"any": 1})
    listed = api.get(f"/api/v1/session-addresses/{BASE}").json()["places"]
    schemas = {tuple(place["at"][-2:]): place["field_schema"] for place in listed if "headed" in place["at"]}
    assert schemas[("shape", "radius")] == {"type": "number"}
    assert "length" in str(schemas[("headed", "shape")]) and "radius" in str(schemas[("headed", "shape")])
    assert schemas[("extra", "any")] is None
