"""In a browser: connections to what an import given at launch is to bring
beside what it names are drawn as expected, and go with the import."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_e2e import pytestmark, run_flows  # noqa: E402,F401 (pytestmark: skipped alike)


def test_parts_an_import_given_at_launch_is_to_bring_are_drawn_as_expected(bridge_repository):
    (bridge_repository / "naavik-project.yaml").write_text("code: {}\n")
    (bridge_repository / "tuned.yaml").write_text(
        "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
        "components_package: naavik.components.builtin}\n"
        "import_components:\n"
        "  pooled_patch_transformer: {checkpoint: ask_at_launch}\n"
        "resources:\n"
        "  patch_transformer:\n"
        "    dependency_bindings:\n"
        "      patch_embedding: conv_patch_embedding#imported\n"
        "      positional_embedding: learned_positional_embedding_2d#imported\n"
        "      sequence_encoder: torch_transformer_encoder#imported\n")
    run_flows(bridge_repository, "expected-parts.spec.ts")
