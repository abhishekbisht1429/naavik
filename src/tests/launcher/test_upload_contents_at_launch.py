"""A copy from this machine is read for its content key only when the
mission is launched (`check_upload_sources`): compiling never reads it,
and a launch fills the key into the plan (configs, their hashes, preflight
paths, artifacts) before anything is staged or recorded."""

import copy

import pytest

from naavik.data import DataRequirement
from naavik.launcher.actions.missions import check_upload_sources
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.compile.content import ContentSummary
from naavik.launcher.compile.data import (
    CONTENT_KEY_AT_LAUNCH,
    resolve_upload_contents,
    shown_location,
    unresolved_places,
)
from naavik.launcher.errors import HpcError
from naavik.launcher.names import hash_value
from naavik.launcher.services.artifacts import pending_uploads
from tests.hpc.batch_repo import FakeFacts, TRAINING_CONFIG, make_repo
from tests.launcher.test_data_requirements import port, requirement
from tests.launcher.test_named_datasets import REFERENCE
from tests.launcher.test_path_placeholders import compiled, flowers, host

SOURCE = "/work/datasets/flowers"
STAND_IN = f"/scratch/cache/{CONTENT_KEY_AT_LAUNCH}{SOURCE}"
CHECKED = f"/scratch/cache/abc{SOURCE}"


def copying(source=SOURCE, **placement):
    return {"copy_from_here": {"source": source, **placement}}


def _compiled_copy(tmp_path, *, split: bool = True, **placement):
    """A mission whose two components read one named copy (one at a
    subpath); (compiled, facts)."""
    config = copy.deepcopy(TRAINING_CONFIG)
    config["sessions"][0]["flowers102"]["root"] = REFERENCE
    if split:
        config["sessions"][0]["flowers102#test"] = {"root": REFERENCE, "split": "test"}
    project = make_repo(tmp_path, config=config)
    facts = FakeFacts(project, existing=[SOURCE])
    target = host(datasets={"flowers": copying(**placement)}, data_modes={"default": "fetch"})
    root = STAND_IN if "cache_directory" in placement else placement["destination"]
    requirements = [requirement(path=root)]
    if split:
        requirements.append(requirement(DataRequirement("flowers102", "root", "1", subpath="test"),
                                        path=root, component="flowers102#test"))
    return compiled(project, target, facts=facts, code_facts=port(requirements)), facts


def _walks(summaries: dict):
    """`content_of` answering from `summaries`, the paths walked in `.calls`."""
    def content_of(local):
        content_of.calls.append(local)
        return summaries[local]

    content_of.calls = []
    return content_of


def test_compiling_never_reads_a_copy_and_marks_where_its_key_goes(tmp_path):
    result, facts = _compiled_copy(tmp_path, cache_directory="/scratch/cache")
    assert facts.content_calls == []
    assert set(flowers(result)) == {STAND_IN}
    assert result.plan.preflight["cluster_paths"] == [STAND_IN, STAND_IN + "/test"]
    (upload,) = [artifact for artifact in result.plan.artifacts if artifact.kind == "upload"]
    assert (upload.key, upload.location, upload.details["size"]) == (None, STAND_IN, None)
    assert shown_location(upload.location) == f"/scratch/cache/<content key>{SOURCE}"
    assert unresolved_places(result.plan)


def test_a_launch_fills_the_key_wherever_the_compiler_placed_the_copy(tmp_path):
    result, _ = _compiled_copy(tmp_path, cache_directory="/scratch/cache")
    walks = _walks({SOURCE: ContentSummary("abc", 3, 4096)})
    plan = resolve_upload_contents(result.plan, walks)

    assert walks.calls == [SOURCE]
    assert unresolved_places(plan) == []
    assert all(task.config["sessions"][0]["flowers102"]["root"] == CHECKED for task in plan.tasks)
    assert all(task.config["sessions"][0]["flowers102#test"]["root"] == CHECKED for task in plan.tasks)
    assert all(task.config_hash == hash_value(task.config) for task in plan.tasks)
    assert plan.preflight["cluster_paths"] == [CHECKED, CHECKED + "/test"]
    (upload,) = [artifact for artifact in plan.artifacts if artifact.kind == "upload"]
    assert (upload.key, upload.location, upload.location_kind) == ("abc", CHECKED, "key-derived")
    assert (upload.details["files"], upload.details["size"]) == (3, 4096)
    assert "cache_directory" not in upload.details


def test_a_copy_to_a_chosen_destination_keeps_its_place_and_gets_its_key(tmp_path):
    result, _ = _compiled_copy(tmp_path, split=False, destination="/scratch/flowers")
    assert set(flowers(result)) == {"/scratch/flowers"}
    plan = resolve_upload_contents(result.plan, _walks({SOURCE: ContentSummary("abc", 3, 4096)}))
    (upload,) = [artifact for artifact in plan.artifacts if artifact.kind == "upload"]
    assert (upload.key, upload.location, upload.location_kind) == ("abc", "/scratch/flowers", "user-chosen")
    assert [task.config for task in plan.tasks] == [task.config for task in result.plan.tasks]


def _two_copies_into_one_destination(tmp_path):
    config = copy.deepcopy(TRAINING_CONFIG)
    config["sessions"][0]["flowers102"]["root"] = REFERENCE
    config["sessions"][0]["flowers102#extra"] = {"root": "${dataset:extra}", "split": "test"}
    project = make_repo(tmp_path, config=config)
    extra = "/work/datasets/extra"
    target = host(datasets={"flowers": copying(destination="/remote/flowers"),
                            "extra": copying(extra, destination="/remote/flowers")})
    return compiled(project, target, facts=FakeFacts(project, existing=[SOURCE, extra])), extra


def test_two_copies_into_one_destination_upload_once_when_their_content_is_the_same(tmp_path):
    result, extra = _two_copies_into_one_destination(tmp_path)
    same = ContentSummary("abc", 3, 4096)
    plan = resolve_upload_contents(result.plan, _walks({SOURCE: same, extra: same}))
    assert [artifact.location for artifact in plan.artifacts if artifact.kind == "upload"] == ["/remote/flowers"]


def test_an_unreadable_copy_is_refused_naming_its_source(tmp_path):
    result, _ = _compiled_copy(tmp_path, cache_directory="/scratch/cache")

    def unreadable(local):
        raise ValueError(f"{local}/link is a symbolic link to a directory")

    with pytest.raises(HpcError, match="data source 'flowers': .*symbolic link"):
        resolve_upload_contents(result.plan, unreadable)


def test_the_launch_step_reports_each_copy_once_and_what_it_found(tmp_path):
    result, _ = _compiled_copy(tmp_path, cache_directory="/scratch/cache")
    report, asked = RecordingReporter(), []

    def content_of(local, told):
        asked.append(local)
        assert told is report
        return ContentSummary("abcdef0123456789", 1431168, 150 * 2**30)

    plan = check_upload_sources(result.plan, content_of, report)
    assert asked == [SOURCE] and unresolved_places(plan) == []
    assert report.texts("progress") == [f"checking the upload source {SOURCE} (its content key)"]
    assert report.texts("info") == [f"upload source {SOURCE}: 1,431,168 file(s), 150.0 GiB, "
                                    "content key abcdef012345"]


def test_nothing_looks_up_or_stages_a_copy_whose_key_is_not_worked_out(tmp_path):
    result, _ = _compiled_copy(tmp_path, cache_directory="/scratch/cache")
    with pytest.raises(HpcError, match="worked out when the mission is launched"):
        pending_uploads(result.plan, filesystem=None)


from tests.hpc.test_end_to_end import environment, session  # noqa: E402,F401 (fixture)
from tests.launcher.test_data_requirements import checked, data_project, with_modes  # noqa: E402,F401
from tests.launcher.test_host_end_to_end import here  # noqa: E402,F401
from naavik.cli import main as naavik_cli  # noqa: E402


def test_validate_reads_the_copies_only_when_asked(tmp_path, here, checked, capsys):
    data_root = tmp_path / "datasets" / "fake"
    data_root.mkdir(parents=True)
    (data_root / "data.bin").write_text("contents")
    with_modes(here, {"fake": "upload"})
    root = data_project(tmp_path, data_root)

    assert naavik_cli(["validate", str(root / "batch.yaml"), "--targets", str(here)]) == 0, capsys.readouterr().err
    assert "content key" not in capsys.readouterr().out

    assert naavik_cli(["validate", str(root / "batch.yaml"), "--targets", str(here), "--check-uploads"]) == 0
    (line,) = [text for text in capsys.readouterr().out.splitlines() if text.startswith("upload fake: ")]
    assert line.startswith(f"upload fake: {data_root} -> ") and "(8 B, content key " in line
    assert CONTENT_KEY_AT_LAUNCH not in line
