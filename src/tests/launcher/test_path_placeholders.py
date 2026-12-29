"""Path placeholders (`${path:NAME}`) of session configs in the launcher:
filled from the host's `paths` when a mission is compiled."""

from __future__ import annotations

import copy

import pytest

from tests.hpc.batch_repo import CLOCK, MANIFEST, PROFILE, TRAINING_CONFIG, FakeFacts, make_repo
from tests.launcher.test_data_requirements import port, requirement
from naavik.launcher.__main__ import main
from naavik.launcher.compile.compiler import compile_plan
from naavik.launcher.config.schema import parse_profiles
from naavik.launcher.errors import PlanError
from naavik.launcher.ports.repository import GitRepository

ROOT = "${path:datasets}/flowers"


def host(paths=None, **changes):
    data = copy.deepcopy(PROFILE)
    data["profiles"]["cluster"].update(changes)
    if paths is not None:
        data["profiles"]["cluster"]["paths"] = paths
    return parse_profiles(data, None, "hosts.yaml")


def repo(tmp_path, root=ROOT, *, rest=None, data_sources=None, session_config=None, recipe=None):
    config = copy.deepcopy(TRAINING_CONFIG)
    session = config["sessions"][0]
    session["flowers102"]["root"] = root
    session["session_config"].update(session_config or {})
    config.update(rest or {})
    manifest = copy.deepcopy(MANIFEST)
    if data_sources:
        manifest["data"] = data_sources
    manifest["groups"]["probes"]["experiments"][0].update(recipe or {})
    return make_repo(tmp_path, config=config, manifest=manifest)


def compiled(root, target, *, facts=None, **ports):
    return compile_plan(manifest_path="batch.yaml", repository=GitRepository(root), profile=target,
                        facts=facts or FakeFacts(root), clock=CLOCK, **ports)


def flowers(result):
    return [task.config["sessions"][0]["flowers102"]["root"] for task in result.plan.tasks]


# Filling --------------------------------------------------------------------------------------


@pytest.mark.parametrize("path, root", [
    ("/scratch/data", "/scratch/data/flowers"), ("/N/project/data/", "/N/project/data/flowers")])
def test_each_host_gives_its_own_path(tmp_path, path, root):
    result = compiled(repo(tmp_path), host({"datasets": path, "unused": "/unused"}))
    assert set(flowers(result)) == {root}
    assert result.plan.preflight["cluster_paths"] == [path.rstrip("/")]


def test_overrides_and_varied_values_are_filled_too(tmp_path):
    root = repo(tmp_path, "/plain", recipe={
        "overrides": [{"component": "fine_tuned_model", "path": "frozen", "value": ["${path:a}/x"]}],
        "matrix": [{"component": "flowers102", "path": "root", "values": ["${path:b}", "/c"]}]})
    result = compiled(root, host({"a": "/a", "b": "/b"}))
    assert flowers(result) == ["/b", "/c"]
    assert result.plan.tasks[0].config["sessions"][0]["fine_tuned_model"]["frozen"] == ["/a/x"]
    assert result.plan.preflight["cluster_paths"] == ["/a", "/b"]


def test_a_placeholder_an_override_replaces_needs_no_path(tmp_path):
    root = repo(tmp_path, recipe={
        "overrides": [{"component": "flowers102", "path": "root", "value": "/plain"}]})
    result = compiled(root, host())
    assert set(flowers(result)) == {"/plain"} and result.plan.preflight["cluster_paths"] == []


def test_experiments_that_fill_to_one_config_are_refused(tmp_path):
    root = repo(tmp_path, recipe={
        "matrix": [{"component": "flowers102", "path": "root", "values": ["${path:a}", "/a"]}]})
    with pytest.raises(PlanError, match="resolve to the same config"):
        compiled(root, host({"a": "/a"}))


def test_the_code_check_gets_the_filled_config(tmp_path):
    seen = []

    def check(sha, manifest, managed, tasks):
        seen.extend(config["sessions"][0]["flowers102"]["root"] for _, config in tasks)
        return port([])(sha, manifest, managed, tasks)

    compiled(repo(tmp_path), host({"datasets": "/d"}), code_facts=check)
    assert set(seen) == {"/d/flowers"}


@pytest.mark.parametrize("paths, has", [(None, "it has: none"), ({"other": "/o", "more": "/m"}, "it has: more, other")])
def test_a_name_the_host_does_not_define_is_refused_once_saying_where(tmp_path, paths, has):
    with pytest.raises(PlanError) as caught:
        compiled(repo(tmp_path), host(paths))
    (problem,) = caught.value.problems
    assert "${path:datasets} (flowers102.root)" in str(problem)
    assert "host 'cluster' does not define datasets in its paths" in str(problem) and has in str(problem)


def test_other_interpolation_is_still_refused(tmp_path):
    with pytest.raises(PlanError, match="interpolation"):
        compiled(repo(tmp_path, "${oc.env:HOME}"), host({"datasets": "/d"}))
    with pytest.raises(PlanError, match="interpolation"):
        compiled(repo(tmp_path / "two", recipe={"matrix": [
            {"component": "flowers102", "path": "root", "values": ["${path:datasets}/${x}"]}]}),
            host({"datasets": "/d"}))


def test_what_is_not_the_session_cannot_have_placeholders(tmp_path):
    with pytest.raises(PlanError, match="a key beside 'sessions'.*anchors.x"):
        compiled(repo(tmp_path, rest={"anchors": {"x": "${path:datasets}"}}), host({"datasets": "/d"}))


def test_sessions_dir_cannot_have_placeholders(tmp_path):
    root = repo(tmp_path, "/plain", session_config={"sessions_dir": "${path:datasets}/runs"})
    with pytest.raises(PlanError, match="sessions_dir cannot have path placeholders"):
        compiled(root, host({"datasets": "/d"}))


# Data -----------------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", ["copy_from_here", "already_on_host"])
def test_a_data_source_and_a_placeholder_for_one_value_are_refused(tmp_path, kind):
    earlier = {"copy_from_here": "upload", "already_on_host": "cluster"}[kind]
    root = repo(tmp_path, data_sources=[
        {"name": "flowers", "address": {"component": "flowers102", "path": "root"}, earlier: {}}])
    with pytest.raises(PlanError, match="data source 'flowers': .*named path of the host"):
        compiled(root, host({"datasets": "/d"}), facts=FakeFacts(root, existing=["/d/flowers"]))


def test_filled_paths_are_not_suggested_as_data_sources(tmp_path):
    root = repo(tmp_path)
    facts = FakeFacts(root, existing=["/d/flowers"])
    assert compiled(root, host({"datasets": "/d"}), facts=facts).suggestions == []
    plain = repo(tmp_path / "plain", "/d/flowers")
    assert compiled(plain, host(), facts=FakeFacts(plain, existing=["/d/flowers"])).suggestions


MAPPED = {"/d": "/elsewhere"}


def test_declared_data_there_already_is_used_where_the_host_says(tmp_path):
    result = compiled(repo(tmp_path), host({"datasets": "/d"}, path_map=MAPPED, data_modes={"default": "present"}),
                      code_facts=port([requirement(path="/d/flowers")]))
    assert set(flowers(result)) == {"/d/flowers"}
    assert result.plan.preflight["cluster_paths"] == ["/d", "/d/flowers"]


def test_declared_data_is_downloaded_where_the_host_says(tmp_path):
    result = compiled(repo(tmp_path), host({"datasets": "/d"}, path_map=MAPPED, data_modes={"default": "fetch"}),
                      code_facts=port([requirement(path="/d/flowers")]))
    (artifact,) = [item for item in result.plan.artifacts if item.kind == "prepare"]
    assert artifact.location == "/d/flowers" and set(flowers(result)) == {"/d/flowers"}
    # The named directory must exist; the dataset in it need not yet.
    assert result.plan.preflight["cluster_paths"] == ["/d"]


def test_a_path_without_a_placeholder_is_mapped_as_ever_beside_one_with_it(tmp_path):
    root = repo(tmp_path, recipe={"matrix": [
        {"component": "flowers102", "path": "root", "values": ["${path:datasets}/flowers", "/d/flowers"]}]})
    target = host({"datasets": "/d"}, path_map=MAPPED, data_modes={"default": "present"})
    # They fill to one config, so they cannot be one mission's; alone each is as it should be.
    with pytest.raises(PlanError, match="resolve to the same config"):
        compiled(root, host({"datasets": "/d"}))
    result = compiled(root, target, code_facts=port([requirement(path="/d/flowers")]))
    assert flowers(result) == ["/d/flowers", "/elsewhere/flowers"]


def test_data_copied_from_here_cannot_be_where_the_host_says_and_nothing_is_fetched(tmp_path):
    fetched = []
    with pytest.raises(PlanError, match="flowers102.*cannot be copied from this machine.*already_on_host") as caught:
        compiled(repo(tmp_path), host({"datasets": "/d"}, data_modes={"default": "upload"}),
                 code_facts=port([requirement(path="/d/flowers")]),
                 fetch_data_here=lambda *given: fetched.append(given))
    assert len(caught.value.problems) == 1 and fetched == []


def test_data_copied_from_here_is_fetched_once_nothing_is_wrong(tmp_path):
    root = repo(tmp_path, "/here/flowers")
    facts, fetched = FakeFacts(root), []

    def fetch(sha, manifest, tasks, found):
        fetched.append([name for name, _ in tasks])
        facts.existing.add("/here/flowers")

    result = compiled(root, host(data_modes={"default": "upload"}), facts=facts,
                      code_facts=port([requirement(path="/here/flowers")]), fetch_data_here=fetch)
    assert fetched == [[task.name for task in result.plan.tasks]]


# The host's paths -----------------------------------------------------------------------------


@pytest.mark.parametrize("paths, message", [
    (["/a"], "paths must map names"), ("/a", "paths must map names"),
    ({"a b": "/a"}, "a path's name"), ({1: "/a"}, "a path's name"),
    ({"a": "relative"}, "paths.a must be an absolute path"), ({"a": None}, "paths.a must be an absolute path"),
    ({"a": "~/x"}, "paths.a must be an absolute path"),
    ({"a": "/x/${path:b}"}, r"paths.a cannot have \$\{"), ({"a": "/x\\y"}, "or a backslash"),
])
def test_bad_paths_are_refused(paths, message):
    with pytest.raises(PlanError, match=message):
        host(paths)


def test_a_host_without_paths_has_none():
    assert dict(host().paths) == {} and dict(host({"root": "/"}).paths) == {"root": "/"}


# naavik run -----------------------------------------------------------------------------------


@pytest.mark.parametrize("text, options", [
    ("data: {root: '${path:imagenet}/train'}\n", []),
    ("data: {root: /x}\n", ["--override", "data.root=${path:imagenet}/train"]),
])
def test_naavik_run_says_a_host_gives_the_paths(tmp_path, capsys, monkeypatch, text, options):
    monkeypatch.chdir(tmp_path)
    (tmp_path / "train.yaml").write_text(text)
    assert main(["run", "train.yaml", *options]) != 0
    said = capsys.readouterr().err
    assert "${path:imagenet} (data.root)" in said
    assert "launch it on a host that defines imagenet: naavik launch --session train.yaml" in said
