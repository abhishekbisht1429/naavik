"""The API's contract: the OpenAPI description the UI's client is
generated from, committed as `bridge-ui/openapi.json`, is the API's."""

import json
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

from naavik.bridge.api import API_VERSION, openapi_document  # noqa: E402
from naavik.bridge.api.__main__ import main  # noqa: E402

COMMITTED = Path(__file__).resolve().parents[3] / "bridge-ui" / "openapi.json"


def test_the_committed_contract_is_the_apis():
    assert json.loads(COMMITTED.read_text()) == openapi_document(), (
        "the API changed: regenerate the UI's contract with "
        "`python -m naavik.bridge.api openapi > bridge-ui/openapi.json`, then `npm run api`")


def test_the_contract_has_the_apis_version_not_naaviks():
    document = openapi_document()
    assert document["info"]["version"] == str(API_VERSION)
    assert all(path.startswith(f"/api/v{API_VERSION}/") for path in document["paths"])


def test_the_command_prints_the_contract(capsys):
    assert main(["openapi"]) == 0
    assert json.loads(capsys.readouterr().out) == openapi_document()


def test_every_route_declares_the_one_error_shape():
    document = openapi_document()
    for path, operations in document["paths"].items():
        for operation in operations.values():
            error = operation["responses"]["default"]["content"]["application/json"]["schema"]
            assert error == {"$ref": "#/components/schemas/ErrorBody"}, path


@pytest.mark.parametrize("path", ["/api/v1/nowhere", "/api/v1/missions/nowhere",
                                  "/api/v1/runs?limit=0"])
def test_errors_are_in_the_declared_shape(api, path):
    from naavik.bridge.api.errors import ErrorBody

    response = api.get(path)
    assert response.status_code >= 400
    ErrorBody.model_validate(response.json(), strict=True)
