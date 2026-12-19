"""A file's subfolder (`campaigns.subfolder_of`): its folder below the
folder its kind of file goes in, in a campaign or outside campaigns, by the
project's layout."""

import pytest

from naavik.config_files.campaigns import subfolder_of
from naavik.launcher.config.schema import Layout

LAYOUT = Layout()
CUSTOM = Layout(sessions="experiments/sessions", missions="runs", campaigns="projects", shared_components="parts")


@pytest.mark.parametrize("path, subfolder", [
    ("campaigns/vit/sessions/exp_2/fine_tuning/frozen.yaml", "exp_2/fine_tuning"),
    ("campaigns/vit/shared-components/exp_2/fine_tuning/common.yaml", "exp_2/fine_tuning"),
    ("campaigns/vit/missions/sweeps/coco.yaml", "sweeps"),
    ("campaigns/vit/missions/coco.yaml", ""),
    ("campaigns/vit/campaign.yaml", ""),
    ("campaigns/vit/notes/extra.yaml", "notes"),
    ("configs/exp_2/pretraining/dino.yaml", "exp_2/pretraining"),
    ("shared-components/optimizer.yaml", ""),
    ("missions/sweep.yaml", ""),
    ("config/experiment_2/hpc/manifest.yaml", "config/experiment_2/hpc"),
    ("naavik-project.yaml", ""),
])
def test_a_files_subfolder_is_below_the_folder_its_kind_goes_in(path, subfolder):
    assert subfolder_of(path, LAYOUT) == subfolder


def test_the_layout_names_those_folders():
    assert subfolder_of("experiments/sessions/a/b.yaml", CUSTOM) == "a"
    assert subfolder_of("runs/x/y.yaml", CUSTOM) == "x"
    assert subfolder_of("projects/vit/parts/a/c.yaml", CUSTOM) == "a"
    assert subfolder_of("projects/vit/sessions/a/c.yaml", CUSTOM) == "a"   # a campaign's own folders keep their names
    assert subfolder_of("configs/a/b.yaml", CUSTOM) == "configs/a"
