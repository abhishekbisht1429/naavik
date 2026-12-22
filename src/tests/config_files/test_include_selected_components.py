"""`includes` items that take only some components of a file:
`{file: PATH, components: [NAME, ...]}`."""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from naavik.config_files import (
    ConfigFileError,
    RepositoryFiles,
    load_session,
    sources_document,
)

SHARED = {
    "optimizer": {"optimizer": {"name": "AdamW", "kwargs": {"lr": 0.001}}},
    "lr_schedule": {"warmup": 10},
    "hooks": {"logger#validation": {"every": 5}, "checkpointer": {"every": 100}},
    "session_config": {"rng_seed": 7},
}


def _write(root: Path, files: dict[str, object]) -> Path:
    for name, content in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content if isinstance(content, str) else yaml.safe_dump(content), encoding="utf-8")
    return root / next(iter(files))


def _load(root: Path, files: dict[str, object]):
    return load_session(_write(root, files))


def _session(root: Path, files: dict[str, object]) -> dict:
    return _load(root, files).session


def test_only_the_named_components_are_taken(tmp_path):
    session = _session(tmp_path, {
        "train.yaml": {"includes": [{"file": "shared.yaml", "components": ["optimizer"]}]},
        "shared.yaml": SHARED,
    })

    assert session == {"optimizer": SHARED["optimizer"]}


def test_a_grouped_component_is_taken_in_its_group_without_its_neighbours(tmp_path):
    session = _session(tmp_path, {
        "train.yaml": {"includes": [{"file": "shared.yaml", "components": ["logger#validation", "lr_schedule"]}]},
        "shared.yaml": SHARED,
    })

    assert session == {"hooks": {"logger#validation": {"every": 5}}, "lr_schedule": {"warmup": 10}}


def test_a_component_the_taken_file_includes_itself_can_be_taken(tmp_path):
    session = _session(tmp_path, {
        "configs/train.yaml": {"includes": [{"file": "../shared/recipe.yaml", "components": ["data_manager"]}]},
        "shared/recipe.yaml": {"includes": ["parts/data.yaml"], "model": {"depth": 2}},
        "shared/parts/data.yaml": {"data_manager": {"batch_size": 8}},
    })

    assert session == {"data_manager": {"batch_size": 8}}


def test_the_including_file_overrides_what_it_takes_and_whole_files_mix_with_selections(tmp_path):
    session = _session(tmp_path, {
        "train.yaml": {
            "includes": ["model.yaml", {"file": "shared.yaml", "components": ["optimizer"]}],
            "optimizer": {"optimizer": {"kwargs": {"lr": 0.0005}}},
        },
        "model.yaml": {"vit": {"depth": 12}},
        "shared.yaml": SHARED,
    })

    assert session == {"vit": {"depth": 12},
                       "optimizer": {"optimizer": {"name": "AdamW", "kwargs": {"lr": 0.0005}}}}


def test_one_file_taken_by_two_items_gives_what_both_take(tmp_path):
    session = _session(tmp_path, {
        "train.yaml": {"includes": [{"file": "shared.yaml", "components": ["optimizer"]},
                                    {"file": "shared.yaml", "components": ["lr_schedule"]}]},
        "shared.yaml": SHARED,
    })

    assert session == {"optimizer": SHARED["optimizer"], "lr_schedule": {"warmup": 10}}


def test_a_value_taken_from_two_files_differently_is_refused_as_for_whole_files(tmp_path):
    with pytest.raises(ConfigFileError, match="two included files set the same value: lr_schedule.warmup"):
        _load(tmp_path, {
            "train.yaml": {"includes": ["schedule.yaml", {"file": "shared.yaml", "components": ["lr_schedule"]}]},
            "schedule.yaml": {"lr_schedule": {"warmup": 20}},
            "shared.yaml": SHARED,
        })


def test_a_component_that_is_not_taken_cannot_clash(tmp_path):
    session = _session(tmp_path, {
        "train.yaml": {"includes": ["schedule.yaml", {"file": "shared.yaml", "components": ["optimizer"]}]},
        "schedule.yaml": {"lr_schedule": {"warmup": 20}},
        "shared.yaml": SHARED,
    })

    assert session["lr_schedule"] == {"warmup": 20}


@pytest.mark.parametrize(("item", "message"), [
    ({"file": "shared.yaml", "components": ["optimizer"], "only": True}, r"includes\[0\] has keys it does not know \(only\)"),
    ({"file": "shared.yaml"}, r"includes\[0\] names no components"),
    ({"components": ["optimizer"]}, r"includes\[0\]\.file must be a file path"),
    ({"file": "", "components": ["optimizer"]}, r"includes\[0\]\.file must be a file path"),
    ({"file": "shared.yaml", "components": []}, r"includes\[0\]\.components must be a list of one or more"),
    ({"file": "shared.yaml", "components": "optimizer"}, r"includes\[0\]\.components must be a list of one or more"),
    ({"file": "shared.yaml", "components": ["optimizer", ""]}, r"includes\[0\]\.components must be a list of one or more"),
    ({"file": "shared.yaml", "components": ["optimizer", "optimizer"]}, r"names optimizer more than once"),
    ({"file": "shared.yaml", "components": ["scheduler"]}, r"takes the component 'scheduler' from shared\.yaml, which lists no such component"),
    ({"file": "shared.yaml", "components": ["session_config"]}, r"takes the component 'session_config'"),
])
def test_an_item_that_cannot_be_read_is_refused_with_its_place(tmp_path, item, message):
    with pytest.raises(ConfigFileError, match=message):
        _load(tmp_path, {"train.yaml": {"includes": [item]}, "shared.yaml": SHARED})


def test_a_path_placeholder_in_an_item_is_refused(tmp_path):
    with pytest.raises(ConfigFileError, match="includes cannot have path placeholders"):
        load_session(_write(tmp_path, {
            "train.yaml": {"includes": [{"file": "${path:shared}/a.yaml", "components": ["optimizer"]}]},
        }), allow_path_placeholders=True)


def test_includes_that_form_a_cycle_through_an_item_are_refused(tmp_path):
    with pytest.raises(ConfigFileError, match="includes form a cycle"):
        _load(tmp_path, {
            "train.yaml": {"includes": ["a.yaml"]},
            "a.yaml": {"includes": [{"file": "a.yaml", "components": ["optimizer"]}], "optimizer": {}},
        })


def test_the_sources_say_what_was_taken_and_a_whole_file_is_written_as_before(tmp_path):
    loaded = _load(tmp_path, {
        "train.yaml": {"includes": ["model.yaml", {"file": "shared.yaml", "components": ["optimizer", "lr_schedule"]}]},
        "model.yaml": {"vit": {"depth": 12}},
        "shared.yaml": SHARED,
    })

    written = sources_document(loaded.sources)["sources"]
    assert [sorted(source) for source in written] == [
        ["included_by", "path", "sha256"],
        ["included_by", "path", "sha256"],
        ["components", "included_by", "path", "sha256"],
    ]
    assert written[2]["components"] == ["optimizer", "lr_schedule"]
    assert loaded.sources[2].components == ("optimizer", "lr_schedule")
    assert loaded.sources[1].components is None


def test_a_file_in_the_earlier_form_takes_some_components(tmp_path):
    loaded = _load(tmp_path, {
        "train.yaml": {"sessions": [{"includes": [{"file": "shared.yaml", "components": ["optimizer"]}]}]},
        "shared.yaml": SHARED,
    })

    assert loaded.wrapped and loaded.session == {"optimizer": SHARED["optimizer"]}


def test_a_commits_files_take_some_components_and_stay_inside_the_repository():
    files = {
        "configs/train.yaml": yaml.safe_dump(
            {"includes": [{"file": "../shared-components/training.yaml", "components": ["optimizer"]}]}).encode(),
        "shared-components/training.yaml": yaml.safe_dump(SHARED).encode(),
    }
    reader = RepositoryFiles(files.get)

    assert load_session("configs/train.yaml", reader=reader).session == {"optimizer": SHARED["optimizer"]}

    files["configs/out.yaml"] = yaml.safe_dump(
        {"includes": [{"file": "../../elsewhere.yaml", "components": ["optimizer"]}]}).encode()
    with pytest.raises(ConfigFileError, match="leaves the repository"):
        load_session("configs/out.yaml", reader=RepositoryFiles(files.get))
