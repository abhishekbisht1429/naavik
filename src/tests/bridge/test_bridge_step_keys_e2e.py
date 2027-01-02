"""In a browser: a step whose keys cannot be told before it is built keeps the place its `@reads` gives it, says why on
the canvas, and the steps that may run after it have no number until they can."""

from __future__ import annotations

import textwrap

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_e2e import pytestmark, run_flows  # noqa: E402,F401 (pytestmark: skipped alike)
from tests.launcher.test_snapshot import git  # noqa: E402

COMPONENTS = '''
from naavik.components import Step, reads, step, writes


@step("read_images")
@writes("images")
class ReadImages(Step):
    def run(self, session):
        return 1


@step("encode")
@reads("images")
@writes("mask_parameters")
class Encode(Step):
    def run(self, session, images):
        return images


@step("mask_loss")
@reads("mask_parameters")
class MaskLoss(Step):
    def __init__(self):
        super().__init__()
        self._distribution_loss = "loss"

    def context_writes(self):
        return {"loss": self._distribution_loss}

    def run(self, session, mask_parameters):
        return mask_parameters


@step("use_loss")
@reads("loss")
class UseLoss(Step):
    def run(self, session, loss):
        pass
'''

SESSION = '''
session_config: {rng_seed: 1, sessions_dir: out, max_iterations: 2, device: cpu, components_package: proj_keys}
steps:
  use_loss: {}
  mask_loss: {}
  encode: {}
  read_images: {}
'''


def test_a_step_whose_keys_are_not_known_says_why_and_what_waits_for_it_is_not_numbered(tmp_path):
    root = tmp_path / "project"
    (root / "proj_keys").mkdir(parents=True)
    (root / "proj_keys" / "__init__.py").write_text(textwrap.dedent(COMPONENTS))
    (root / "sessions").mkdir()
    (root / "sessions" / "base.yaml").write_text(SESSION)
    (root / ".gitignore").write_text("__pycache__/\n")
    git(root, "init", "-q")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "a project")
    run_flows(root, "step-keys.spec.ts", SESSION_FILE="sessions/base.yaml")
