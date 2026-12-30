"""In a browser: several components of one checkpoint are imported together
from the canvas, each drawn, and taken out one by one."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_e2e import pytestmark, run_flows  # noqa: E402,F401 (pytestmark: skipped alike)


def test_components_of_one_checkpoint_are_imported_together(bridge_repository):
    (bridge_repository / "naavik-project.yaml").write_text("code: {}\n")
    (bridge_repository / "plain.yaml").write_text(
        "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
        "components_package: naavik.components.builtin}\n")
    run_flows(bridge_repository, "listed-imports.spec.ts")
