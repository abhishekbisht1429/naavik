"""In a browser: a model a component needs is left to choose on the canvas,
and what the session adds by itself can be replaced from its card."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_e2e import pytestmark, run_flows  # noqa: E402,F401 (pytestmark: skipped alike)

COMPONENTS = '''
import naavik.components.builtin  # noqa: F401
from naavik.components import Resource, requires_resource, resource


class Plain(Resource):
    def setup(self, session): pass
    def teardown(self, session): pass


for name in ("my_backbone", "prompt_cache", "my_cache"):
    resource(name)(type(name, (Plain,), {}))


@requires_resource("pooled_patch_transformer")
@requires_resource("prompt_cache")
@resource("prompted_model")
class PromptedModel(Plain):
    pass
'''


def test_a_model_is_chosen_and_a_helper_replaced_on_the_canvas(bridge_repository):
    (bridge_repository / "naavik-project.yaml").write_text("code: {}\n")
    (bridge_repository / "tuned_components.py").write_text(COMPONENTS)
    (bridge_repository / "tuned.yaml").write_text(
        "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
        "components_package: tuned_components}\n"
        "my_backbone: {}\nmy_cache: {}\nprompted_model: {}\n")
    run_flows(bridge_repository, "added-by-itself.spec.ts")
    saved = (bridge_repository / "tuned.yaml").read_text()
    assert "pooled_patch_transformer: my_backbone" in saved and "prompt_cache: my_cache" in saved
