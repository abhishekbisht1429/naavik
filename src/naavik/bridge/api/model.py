"""The base of every model of the API."""

from pydantic import BaseModel, ConfigDict


class ApiModel(BaseModel):
    """A model of the API. A field with a default is required in what the
    bridge answers (it always sends it) and may be left out of what it is
    sent (the default applies): the contract says both, so a client's
    generated types say both."""

    model_config = ConfigDict(json_schema_serialization_defaults_required=True)
