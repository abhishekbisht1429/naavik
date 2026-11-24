"""Transformer flags are true or false: YAML text such as `"false"` used to be
coerced with `bool()`, which made it True."""

from __future__ import annotations

import pytest

from naavik.components.builtin.transformer import (
    AttentionPooling,
    ConvPatchEmbedding,
    TorchTransformerEncoder,
)

PATCH = {"in_channels": 3, "patch_size": 4, "embed_dim": 8}
ENCODER = {"embed_dim": 8, "num_heads": 2, "num_layers": 1, "dim_feedforward": 16}
POOLING = {"embed_dim": 8, "num_heads": 2}

CASES = [
    (ConvPatchEmbedding, PATCH, "bias"),
    (TorchTransformerEncoder, ENCODER, "norm_first"),
    (TorchTransformerEncoder, ENCODER, "final_norm"),
    (AttentionPooling, POOLING, "bias"),
    (AttentionPooling, POOLING, "need_weights"),
    (AttentionPooling, POOLING, "average_attn_weights"),
]


@pytest.mark.parametrize("component, base, flag", CASES)
@pytest.mark.parametrize("value", ["false", "true", 0, 1, None])
def test_a_flag_that_is_not_a_boolean_is_refused(component, base, flag, value):
    with pytest.raises(ValueError, match=f"{flag} must be true or false; got {value!r}"):
        component({**base, flag: value})


@pytest.mark.parametrize("component, base, flag", CASES)
@pytest.mark.parametrize("value", [True, False])
def test_a_boolean_flag_is_accepted(component, base, flag, value):
    component({**base, flag: value})
