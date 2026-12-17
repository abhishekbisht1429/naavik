"""A file renamed in a browser, against the real `naavik bridge` serving
the built UI (`bridge-ui/e2e/rename.spec.ts`). Skipped when the UI is not
built or Playwright is not installed."""

import pytest
import yaml

pytest.importorskip("fastapi")

from naavik.bridge import web  # noqa: E402
from naavik.config_files.new_files import new_campaign  # noqa: E402
from tests.bridge.test_bridge_e2e import UI, run_flows  # noqa: E402

pytestmark = [
    pytest.mark.skipif(not web.built(), reason=f"the UI is not built: {web.BUILD_COMMAND}"),
    pytest.mark.skipif(not (UI / "node_modules" / "@playwright" / "test").is_dir(),
                       reason="Playwright is not installed: cd bridge-ui && npm ci"),
]


def test_a_session_is_renamed_from_its_card_in_a_browser(bridge_repository):
    root = bridge_repository
    (root / "naavik-project.yaml").write_text("code: {}\n")
    new_campaign(root, "vit")
    sessions, missions = root / "campaigns/vit/sessions", root / "campaigns/vit/missions"
    sessions.mkdir(parents=True)
    missions.mkdir(parents=True)
    (sessions / "small.yaml").write_text(
        "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
        "components_package: naavik.components.builtin}\n")
    (missions / "sweep.yaml").write_text(
        "jobs:\n  j:\n    recipes:\n      - config_file: campaigns/vit/sessions/small.yaml\n")

    run_flows(root, "rename.spec.ts")

    assert not (sessions / "small.yaml").exists() and (sessions / "tiny.yaml").exists()
    assert yaml.safe_load((missions / "sweep.yaml").read_text())["jobs"]["j"]["recipes"][0]["config_file"] == (
        "campaigns/vit/sessions/tiny.yaml")
