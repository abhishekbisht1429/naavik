import { describe, expect, test } from "vitest";

import { firstReading, type Graph, type GraphNode } from "../../ui/graphs";
import { homeGraphStyle, NO_CAMPAIGN, NOT_HERE, NOT_LAUNCHED, SHARED } from "./homeGraphStyle";
import { pageOf } from "./pages";

/** As the bridge serves them for a repository with campaigns (`/graphs/file-and-launch`). */
const KINDS = ["session", "fragment", "mission", "project", "requirements", "other", "missing", "campaign", "launch", "missing_launch"];
const RELATIONS = ["includes", "runs", "uses_project", "installs", "launched_from", "runs_after", "analyses"];

function file(path: string, kind: string, more: { campaign?: string | null; shared?: boolean; problem?: string | null } = {}): GraphNode {
  return {
    id: `file:${path}`, kind, label: path,
    data: { type: "file", path, kind, problem: more.problem ?? null, session_type: null, modified: null, runs_session_types: null,
      campaign: more.campaign ?? null, shared: more.shared ?? false, subfolder: "" },
  };
}

function launch(id: string, created: string, state: string | null, more: { campaign?: string | null; error?: string | null } = {}): GraphNode {
  return {
    id: `launch:${id}`, kind: "launch", label: id,
    data: {
      type: "launch", mission: id, created, host: null, launched_with_host: "gpu-box", batch_dir: null, description: null,
      experiment_count: 1, status: "submitted", error: more.error ?? null, origin: "local", submitted_from: null, now: null, state,
      active: state === "running", experiment_states: null, problem: null, launch_notice: null, attempts: [], campaign: more.campaign ?? null,
      source_missions: [], observed_at: null, state_is_final: false, launched_file: null, file_now: null, mission_file_version: null,
      one_session_file: null, session_values: null,
    },
  };
}

const GRAPH: Graph = {
  kinds: KINDS, relations: RELATIONS,
  nodes: [
    file("campaigns/vit/missions/sweep.yaml", "mission", { campaign: "vit" }),
    file("campaigns/vit/sessions/small.yaml", "session", { campaign: "vit" }),
    file("shared-components/optimizer.yaml", "fragment", { shared: true }),
    file("sessions/old.yaml", "session", { problem: "no such component: Adam" }),
    file("naavik-project.yaml", "project"),
    launch("sweep-1", "2026-12-16T09:00:00Z", "completed", { campaign: "vit" }),
    launch("sweep-2", "2026-12-17T09:00:00Z", "running", { campaign: "vit" }),
    { id: "launch:train-0", kind: "missing_launch", label: "train-0", data: null },
  ],
  edges: [
    { source: "file:campaigns/vit/missions/sweep.yaml", target: "file:campaigns/vit/sessions/small.yaml", relation: "runs" },
    { source: "launch:sweep-1", target: "file:campaigns/vit/missions/sweep.yaml", relation: "launched_from" },
    { source: "launch:sweep-2", target: "file:campaigns/vit/missions/sweep.yaml", relation: "launched_from" },
    { source: "launch:sweep-2", target: "launch:train-0", relation: "analyses" },
  ],
  problems: [],
};

const node = (id: string) => GRAPH.nodes.find((each) => each.id === id)!;

describe("Home's graph style", () => {
  const style = homeGraphStyle(GRAPH);

  test("every kind and relation the bridge serves is styled; launches and the project's own files are hidden at first", () => {
    expect(KINDS.filter((kind) => !(kind in style.kinds))).toEqual([]);
    expect(RELATIONS.filter((relation) => !(relation in style.relations))).toEqual([]);
    expect(firstReading(style).kinds.sort()).toEqual(["fragment", "missing", "mission", "other", "session"]);
  });

  test("dots are coloured by campaign at first, else by kind or by the state of the newest launch", () => {
    expect(Object.keys(style.colourings)).toEqual(["campaign", "kind", "newest launch"]);
    const { campaign, kind } = style.colourings;
    expect(["file:campaigns/vit/missions/sweep.yaml", "file:shared-components/optimizer.yaml", "file:sessions/old.yaml",
      "launch:sweep-1", "launch:train-0"].map((id) => campaign!(node(id)))).toEqual(["vit", SHARED, NO_CAMPAIGN, "vit", NOT_HERE]);
    expect(kind!(node("file:shared-components/optimizer.yaml"))).toBe("Shared components");
    const newest = style.colourings["newest launch"]!;
    expect(["file:campaigns/vit/missions/sweep.yaml", "file:campaigns/vit/sessions/small.yaml", "launch:sweep-1"].map((id) => newest(node(id))))
      .toEqual(["running", NOT_LAUNCHED, "completed"]);
  });

  test("a dot says what it is, where it is and how it stands; one with a problem is ringed", () => {
    expect(style.says(node("file:sessions/old.yaml"))).toEqual(["sessions/old.yaml", "session · in no campaign", "no such component: Adam"]);
    expect(style.says(node("file:shared-components/optimizer.yaml"))).toEqual(["shared-components/optimizer.yaml",
      "shared component · shared by every campaign"]);
    expect(style.says(node("launch:sweep-2")).slice(0, 2)).toEqual(["sweep-2", "running on gpu-box"]);
    expect(style.says(node("launch:train-0"))).toEqual(["train-0", "launch not on this machine"]);
    expect(GRAPH.nodes.filter((each) => style.wrong(each)).map((each) => each.id)).toEqual(["file:sessions/old.yaml"]);
  });
});

test("a node opens its own page; something not there opens none", () => {
  expect(pageOf(node("file:campaigns/vit/missions/sweep.yaml"))).toEqual({ to: "/missions/$", params: { _splat: "campaigns/vit/missions/sweep.yaml" } });
  expect(pageOf(node("file:campaigns/vit/sessions/small.yaml"))?.to).toBe("/sessions/$");
  expect(pageOf(node("file:shared-components/optimizer.yaml"))?.to).toBe("/component-files/$");
  expect(pageOf(node("file:naavik-project.yaml"))?.to).toBe("/configs/$");
  expect(pageOf(node("launch:sweep-1"))).toEqual({ to: "/launches/$launch", params: { launch: "sweep-1" } });
  expect(pageOf(node("launch:train-0"))).toBeNull();
  expect(pageOf(file("gone.yaml", "missing"))).toBeNull();
});
