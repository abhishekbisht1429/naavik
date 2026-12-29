"""A file a mission names that is on disk, but not in the commit that runs."""

import pytest

from naavik.launcher.errors import PlanError
from tests.hpc.batch_repo import compile_repo, make_repo, manifest

ON_DISK = "it is on disk, but not in that commit"
NAMED = {
    "project.yaml": {"project": "project.yaml"},
    "configs/other.yaml": {"training": {"config": "configs/other.yaml"}},
    "requirements/other.txt": {"environment": {"requirements": "requirements/other.txt"}},
}


@pytest.mark.parametrize("on_disk", [True, False])
@pytest.mark.parametrize("path", NAMED)
def test_it_is_said_whether_the_missing_file_is_on_disk(tmp_path, path, on_disk):
    # Ignored by git, so that only the file itself is missing.
    root = make_repo(tmp_path, manifest=manifest(**NAMED[path]), extra_files={".gitignore": f"{path}\n"})
    if on_disk:
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text("{}\n")
    with pytest.raises(PlanError) as refused:
        compile_repo(root)
    assert f"'{path}' does not exist at" in str(refused.value)
    assert (ON_DISK in str(refused.value)) is on_disk
