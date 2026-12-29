"""A repository's config file graph kept between reads
(`graph.ConfigFileGraphCache`): asked again with nothing changed, the same
graph is given without reading the files again; a file edited, added or
removed is in the next graph; callers asking at once share one read."""

from __future__ import annotations

import os
import subprocess
import threading
import time

import pytest

from naavik.config_files import LocalFiles
from naavik.config_files.campaigns import campaign_contents, files_outside_campaigns
from naavik.config_files.graph import ConfigFileGraphCache, read_config_file_graph
from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS

SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 1, device: cpu, "
            "components_package: naavik.components.builtin}\n")
LONG_AGO = time.time() - 3600


class CountingFiles(LocalFiles):
    """This machine's files, counting the reads."""

    def __init__(self):
        self.reads = 0
        self._counting = threading.Lock()

    def read(self, path):
        with self._counting:
            self.reads += 1
        return super().read(path)


def written(path, text, *, at=LONG_AGO):
    """`path` written with `text`, last changed `at` (long ago by default:
    a file changed just before a read is read again the next time)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    os.utime(path, (at, at))


@pytest.fixture
def repository(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    written(root / "shared-components" / "hooks.yaml", "data_recorder: {scalars: {call_every: 3}}\n")
    written(root / "configs" / "a.yaml", "includes: [../shared-components/hooks.yaml]\n" + SETTINGS)
    return root


def paths(graph):
    return [item.path for item in graph.files]


def test_the_graph_is_the_one_a_read_gives(repository):
    assert ConfigFileGraphCache(repository, REPOSITORY_KINDS).graph() == read_config_file_graph(
        repository, REPOSITORY_KINDS)


def test_asked_again_with_nothing_changed_no_file_is_read_again(repository):
    files = CountingFiles()
    graphs = ConfigFileGraphCache(repository, REPOSITORY_KINDS, reader=files)
    first = graphs.graph()
    reads = files.reads

    assert graphs.graph() is first
    assert files.reads == reads


def test_a_file_edited_added_or_removed_is_in_the_next_graph(repository):
    graphs = ConfigFileGraphCache(repository, REPOSITORY_KINDS)
    assert paths(graphs.graph()) == ["configs/a.yaml", "shared-components/hooks.yaml"]

    written(repository / "configs" / "a.yaml", SETTINGS, at=LONG_AGO + 1)      # no longer includes it
    assert [reference.target for reference in graphs.graph().references] == []

    written(repository / "configs" / "b.yaml", SETTINGS)
    assert "configs/b.yaml" in paths(graphs.graph())

    (repository / "configs" / "b.yaml").unlink()
    assert "configs/b.yaml" not in paths(graphs.graph())


def test_a_file_changed_just_before_the_read_is_read_again(repository):
    files = CountingFiles()
    graphs = ConfigFileGraphCache(repository, REPOSITORY_KINDS, reader=files)
    written(repository / "configs" / "a.yaml", SETTINGS, at=time.time())
    graphs.graph()
    reads = files.reads

    graphs.graph()

    assert files.reads > reads


def test_callers_asking_at_once_share_one_read(repository):
    files = CountingFiles()
    graphs = ConfigFileGraphCache(repository, REPOSITORY_KINDS, reader=files)
    alone = CountingFiles()
    ConfigFileGraphCache(repository, REPOSITORY_KINDS, reader=alone).graph()

    given = []
    threads = [threading.Thread(target=lambda: given.append(graphs.graph())) for _ in range(3)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(60)

    assert len(given) == 3 and all(graph is given[0] for graph in given)
    assert files.reads == alone.reads


def test_campaign_listings_from_a_graph_read_already_are_those_read_by_themselves(repository):
    written(repository / "campaigns" / "vit" / "campaign.yaml", "description: a campaign\n")
    written(repository / "campaigns" / "vit" / "sessions" / "s.yaml", SETTINGS)
    graph = ConfigFileGraphCache(repository, REPOSITORY_KINDS).graph()

    assert campaign_contents(repository, graph=graph) == campaign_contents(repository)
    assert files_outside_campaigns(repository, graph=graph) == files_outside_campaigns(repository)
