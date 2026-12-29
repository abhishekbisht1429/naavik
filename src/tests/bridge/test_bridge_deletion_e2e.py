"""A file deleted and restored in a browser, against the real `naavik
bridge` serving the built UI (`bridge-ui/e2e/deletion.spec.ts`). Skipped
when the UI is not built or Playwright is not installed."""

import pytest

pytest.importorskip("fastapi")

from naavik.bridge import web  # noqa: E402
from naavik.config_files.new_files import new_campaign  # noqa: E402
from tests.bridge.test_bridge_e2e import UI, run_flows  # noqa: E402

pytestmark = [
    pytest.mark.skipif(not web.built(), reason=f"the UI is not built: {web.BUILD_COMMAND}"),
    pytest.mark.skipif(not (UI / "node_modules" / "@playwright" / "test").is_dir(),
                       reason="Playwright is not installed: cd bridge-ui && npm ci"),
]

SESSION = "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, " \
          "components_package: naavik.components.builtin}\n"


def test_a_session_is_deleted_and_restored_in_a_browser(bridge_repository):
    root = bridge_repository
    (root / "naavik-project.yaml").write_text("code: {}\n")
    new_campaign(root, "vit")
    sessions = root / "campaigns/vit/sessions"
    sessions.mkdir(parents=True)
    (sessions / "small.yaml").write_text(SESSION)

    run_flows(root, "deletion.spec.ts")

    assert (sessions / "small.yaml").read_text() == SESSION
