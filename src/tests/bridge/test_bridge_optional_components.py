"""`GET /catalog/optional-components`: the optional built-ins, each with
whether the repository's code can use it (its package imported there, as
naming one in a session would), so the control room offers them."""

import pytest

from naavik.components.optional import OPTIONAL_COMPONENTS


def test_the_optional_built_ins_are_listed_with_their_entries(api, bridge_repository):
    pytest.importorskip("torchvision")

    listed = api.get("/api/v1/catalog/optional-components")

    assert listed.status_code == 200, listed.text
    found = {item["name"]: item for item in listed.json()}
    assert set(found) == set(OPTIONAL_COMPONENTS)
    cifar = found["cifar10"]
    assert (cifar["kind"], cifar["group"], cifar["extra"], cifar["unavailable"]) == (
        "resource", "resources", "vision", None)
    assert cifar["entry"]["name"] == "cifar10" and cifar["entry"]["origin"] == "framework"
    assert "split" in cifar["entry"]["config_schema"]["properties"]
