"""The version stores the conformance suite runs against: every store
behaves the same through `VersionTree`."""

from __future__ import annotations

import pytest

from naavik.version_tree import GitVersionStore, VersionTree
from tests.version_tree.memory_store import MemoryVersionStore

#: Every store, by name.
STORES = {"git": GitVersionStore, "memory": MemoryVersionStore}
#: The stores whose versions processes share, one writer at a time across them.
SHARED_BETWEEN_PROCESSES = {"git": GitVersionStore}


@pytest.fixture(params=sorted(STORES))
def store_type(request, tmp_path, monkeypatch):
    """Each store in turn, empty: the Git one under this test's own state folder."""
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    MemoryVersionStore.forget_every_store()
    return STORES[request.param]


@pytest.fixture
def tree(store_type, tmp_path):
    return VersionTree.of("session-configs", str(tmp_path / "checkout"), store_type=store_type)
