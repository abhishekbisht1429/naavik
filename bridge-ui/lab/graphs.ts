/** The graph renderer conformance page: fixed graph scenes drawn by any
 * adapter, and a handle (`window.lab`) the conformance spec drives each
 * adapter through (`e2e/graphs-conformance.spec.ts`). */

import type { DotAt, GlowAt, GraphDrawing, NameAt, RingAt, Places } from "../src/ui/graphs/renderers/renderer";
import { GRAPH_ADAPTERS } from "../src/ui/graphs/renderers/registry";
import { NEON_LOOK } from "../src/ui/graphs/look";
import { DEFAULT_FORCES, type GraphScene, type SceneDot } from "../src/ui/graphs/scene";

function dot(id: string, colour: string, more: Partial<SceneDot> = {}): SceneDot {
  return { id, label: id, name: id, size: 14, colour, dashed: false, centreDot: null, wrong: false, lit: false, dimmed: false, named: false, says: [id],
    tier: null, rings: [], ...more };
}

/** A mission running two sessions that include one shared file, and a launch made from the mission. */
function files(): GraphScene {
  return {
    dots: [dot("mission", "#00e5ff", { size: 20 }), dot("small", "#ff2bd6"), dot("large", "#ff2bd6"),
      dot("optimizer", "#a3ff12", { size: 18 }), dot("launch", "#9d6bff", { size: 8, centreDot: "#39ff6a" })],
    lines: [
      { source: "mission", target: "small", says: "runs", dashed: false, dimmed: false },
      { source: "mission", target: "large", says: "runs", dashed: false, dimmed: false },
      { source: "small", target: "optimizer", says: "includes", dashed: false, dimmed: false },
      { source: "large", target: "optimizer", says: "includes", dashed: false, dimmed: false },
      { source: "launch", target: "mission", says: "launched from", dashed: true, dimmed: false },
    ],
    rings: [], look: NEON_LOOK, forces: DEFAULT_FORCES,
  };
}

/** The same, the search lighting `small` and a missing file added, joined to it. */
function searched(): GraphScene {
  const scene = files();
  return {
    ...scene,
    dots: [...scene.dots.map((each) => ({ ...each, lit: each.id === "small", dimmed: each.id !== "small" })),
      dot("gone", "#ff3355", { dashed: true, wrong: true })],
    lines: [...scene.lines, { source: "small", target: "gone", says: "includes", dashed: false, dimmed: false }],
  };
}

/** Two campaigns, each a ring (one with a folder ring inside it), and a shared file in neither, used by both. */
function ringed(): GraphScene {
  const in_ = (...rings: string[]) => ({ rings });
  return {
    dots: [dot("vit-sweep", "#00e5ff", in_("vit")), dot("vit-small", "#ff2bd6", in_("vit", "vit/tuning")),
      dot("vit-large", "#ff2bd6", in_("vit", "vit/tuning")), dot("bert-run", "#00e5ff", in_("bert")),
      dot("bert-base", "#ff2bd6", in_("bert")), dot("shared", "#a3ff12")],
    lines: [
      { source: "vit-sweep", target: "vit-small", says: "runs", dashed: false, dimmed: false },
      { source: "vit-sweep", target: "vit-large", says: "runs", dashed: false, dimmed: false },
      { source: "bert-run", target: "bert-base", says: "runs", dashed: false, dimmed: false },
      { source: "vit-small", target: "shared", says: "includes", dashed: false, dimmed: false },
      { source: "bert-base", target: "shared", says: "includes", dashed: false, dimmed: false },
    ],
    rings: [{ id: "vit", name: "vit", colour: "#3d8bff", parent: null }, { id: "vit/tuning", name: "tuning", colour: "#3d8bff", parent: "vit" },
      { id: "bert", name: "bert", colour: "#ff3df2", parent: null }],
    look: NEON_LOOK, forces: DEFAULT_FORCES,
  };
}

/** The two campaigns with tiers on: a mission, then sessions, then the shared file. */
function tiered(): GraphScene {
  const scene = ringed();
  const tierOf: Record<string, number> = { "vit-sweep": 1, "vit-small": 2, "vit-large": 2, "bert-run": 1, "bert-base": 2, shared: 3 };
  return { ...scene, dots: scene.dots.map((dot) => ({ ...dot, tier: tierOf[dot.id]! })) };
}

/** A crowd with tiers on, as Home with every kind shown: five campaigns, each a ring with two missions, the six
 * sessions they run, two launches of each mission and five experiments of each launch; eight shared files below
 * them all, in no ring (168 dots). */
function crowd(): GraphScene {
  const dots: SceneDot[] = [];
  const lines: GraphScene["lines"] = [];
  const line = (source: string, target: string, says: string) => lines.push({ source, target, says, dashed: says === "launched from", dimmed: false });
  for (let shared = 0; shared < 8; shared += 1) dots.push(dot(`shared-${shared}`, "#a3ff12", { tier: 0 }));
  for (let campaign = 0; campaign < 5; campaign += 1) {
    const rings = [`c${campaign}`];
    for (let mission = 0; mission < 2; mission += 1) {
      const id = `c${campaign}-m${mission}`;
      dots.push(dot(id, "#00e5ff", { tier: 1, rings, size: 18 }));
      for (let session = 0; session < 3; session += 1) {
        const runs = `c${campaign}-s${mission * 3 + session}`;
        dots.push(dot(runs, "#ff2bd6", { tier: 2, rings }));
        line(id, runs, "runs");
        line(runs, `shared-${(campaign * 3 + session) % 8}`, "includes");
      }
      for (let launch = 0; launch < 2; launch += 1) {
        const made = `${id}-l${launch}`;
        // The second launch of each mission partly failed: its middle dot half green, half red.
        dots.push(dot(made, "#9d6bff", { tier: 3, rings, size: 10, centreDot: launch === 1 ? ["#39ff6a", "#ff3355"] : "#39ff6a" }));
        line(made, id, "launched from");
        for (let experiment = 0; experiment < 5; experiment += 1) {
          dots.push(dot(`${made}-e${experiment}`, "#9d6bff", { tier: 4, rings, size: 8 }));
          line(`${made}-e${experiment}`, made, "of");
        }
      }
    }
  }
  return { dots, lines, rings: [0, 1, 2, 3, 4].map((at) => ({ id: `c${at}`, name: `campaign ${at}`, colour: "#3d8bff", parent: null })),
    look: NEON_LOOK, forces: DEFAULT_FORCES };
}

/** Rings in rings, as Home's with every kind of ring on: three campaigns, each with three missions (long names, as
 * missions have), each with three launches of four experiments (144 dots); every ring in its kind's colour. */
function nested(): GraphScene {
  const dots: SceneDot[] = [];
  const lines: GraphScene["lines"] = [];
  const rings: GraphScene["rings"] = [];
  for (let campaign = 0; campaign < 3; campaign += 1) {
    const c = `c${campaign}`;
    rings.push({ id: c, name: `campaign ${campaign}`, colour: "#3d8bff", parent: null });
    for (let mission = 0; mission < 3; mission += 1) {
      const m = `${c}/m${mission}`;
      rings.push({ id: m, name: `segmentation-pretraining_using_gmm_loss-${campaign}${mission}`, colour: "#2fd6b5", parent: c });
      dots.push(dot(m, "#00e5ff", { size: 18, rings: [c, m] }));
      for (let launch = 0; launch < 3; launch += 1) {
        const l = `${m}/l${launch}`;
        rings.push({ id: l, name: `Launch yesterday 1${launch}:0${mission}`, colour: "#e0c020", parent: m });
        dots.push(dot(l, "#ffa100", { size: 10, rings: [c, m, l], centreDot: "#39ff6a" }));
        lines.push({ source: l, target: m, says: "launched from", dashed: true, dimmed: false });
        for (let experiment = 0; experiment < 4; experiment += 1) {
          dots.push(dot(`${l}/e${experiment}`, "#ffeecc", { size: 8, rings: [c, m, l] }));
          lines.push({ source: `${l}/e${experiment}`, target: l, says: "of", dashed: false, dimmed: false });
        }
      }
    }
  }
  return { dots, lines, rings, look: NEON_LOOK, forces: DEFAULT_FORCES };
}

/** A campaign as Home draws it with tiers and every kind of ring on: three shared components of its own, ten
 * sessions, and three mission rings, each with its mission over two launch rings of three experiments. */
function rowed(): GraphScene {
  const dots: SceneDot[] = [];
  const lines: GraphScene["lines"] = [];
  const rings: GraphScene["rings"] = [{ id: "vit", name: "vit", colour: "#3d8bff", parent: null }];
  const line = (source: string, target: string, says: string) => lines.push({ source, target, says, dashed: false, dimmed: false });
  for (let at = 0; at < 3; at += 1) dots.push(dot(`component-${at}`, "#a3ff12", { tier: 1, rings: ["vit"] }));
  for (let at = 0; at < 10; at += 1) {
    dots.push(dot(`session-${at}`, "#ff2bd6", { tier: 2, rings: ["vit"] }));
    line(`session-${at}`, `component-${at % 3}`, "includes");
  }
  for (let mission = 0; mission < 3; mission += 1) {
    const m = `vit/m${mission}`;
    rings.push({ id: m, name: `mission ${mission}`, colour: "#2fd6b5", parent: "vit" });
    dots.push(dot(m, "#00e5ff", { tier: 3, size: 18, rings: ["vit", m] }));
    for (let session = mission * 3; session < mission * 3 + 4; session += 1) line(m, `session-${session}`, "runs");
    for (let launch = 0; launch < 2; launch += 1) {
      const l = `${m}/l${launch}`;
      rings.push({ id: l, name: `launch ${launch}`, colour: "#e0c020", parent: m });
      dots.push(dot(l, "#ffa100", { tier: 4, size: 10, rings: ["vit", m, l] }));
      line(l, m, "launched from");
      for (let experiment = 0; experiment < 3; experiment += 1) {
        dots.push(dot(`${l}/e${experiment}`, "#ffeecc", { tier: 5, size: 8, rings: ["vit", m, l] }));
        line(`${l}/e${experiment}`, l, "of");
      }
    }
  }
  return { dots, lines, rings, look: NEON_LOOK, forces: DEFAULT_FORCES };
}

/** `rowed` with a session file launched on its own: its launch, in its file's ring (which the session is not in), hangs
 * from the session, two tiers up. */
function ownLaunch(): GraphScene {
  const scene = rowed();
  const own = "vit/session-9.yaml";
  const launch = `${own}/l`;
  return {
    ...scene,
    rings: [...scene.rings, { id: own, name: "session 9", colour: "#2fd6b5", parent: "vit" }],
    dots: [...scene.dots, dot(launch, "#ffa100", { tier: 4, size: 10, rings: ["vit", own] }),
      ...[0, 1].map((at) => dot(`${launch}/e${at}`, "#ffeecc", { tier: 5, size: 8, rings: ["vit", own] }))],
    lines: [...scene.lines, { source: launch, target: "session-9", says: "launched from", dashed: true, dimmed: false },
      ...[0, 1].map((at) => ({ source: `${launch}/e${at}`, target: launch, says: "of", dashed: false, dimmed: false }))],
  };
}

/** `rowed` with the launches of a mission file that is gone: its dot (a missing file, in no campaign) outside the
 * campaign's ring, its ring in it standing for a mission with nothing above it there. */
/** Dots at work (a launch running and three of its experiments, one dimmed by a search) among two that are not. */
function busy(): GraphScene {
  return {
    dots: [dot("mission", "#2fd6b5", { size: 20 }), dot("run", "#7569ab", { size: 10, centreDot: "#4da3ff", busy: true }),
      dot("over", "#7569ab", { size: 10, centreDot: "#39ff6a" }),
      dot("run/000", "#4da3ff", { size: 8, busy: true, dimmed: true }),
      dot("run/001", "#4da3ff", { size: 8, busy: true }), dot("run/002", "#4da3ff", { size: 8, busy: true })],
    lines: [
      { source: "run", target: "mission", says: "launched from", dashed: true, dimmed: false },
      { source: "over", target: "mission", says: "launched from", dashed: true, dimmed: false },
      { source: "run/000", target: "run", says: "is an experiment of", dashed: false, dimmed: true },
      { source: "run/001", target: "run", says: "is an experiment of", dashed: false, dimmed: false },
      { source: "run/002", target: "run", says: "is an experiment of", dashed: false, dimmed: false },
    ],
    rings: [], look: NEON_LOOK, forces: DEFAULT_FORCES,
  };
}

/** Tags lit: a launch and its experiments, named, some in one lit tag, two, three or four (each a glow round it in their
 * colours), one in none (dimmed), and the mission they were launched from lit for them, in none. */
function tagsLit(): GraphScene {
  const [lime, violet, orange, sky] = ["#8cf834", "#d972f8", "#f87f02", "#50d0f2"];
  const glows: Record<string, string[]> = { mission: [], run: [orange], "run/000": [lime], "run/001": [lime, sky],
    "run/002": [sky], "run/003": [lime, sky, orange], "run/004": [], "run/005": [violet, lime, sky, orange] };
  const scene = tagsUnlit();
  return { ...scene, dots: scene.dots.map((each) => ({ ...each, glow: glows[each.id]!, dimmed: each.id === "run/004" })),
    lines: scene.lines.map((line) => ({ ...line, dimmed: line.source === "run/004" })) };
}

/** `tagsLit` with no tag lit. */
function tagsUnlit(): GraphScene {
  const experiments = ["run/000", "run/001", "run/002", "run/003", "run/004", "run/005"];
  return {
    dots: [dot("mission", "#2fd6b5", { size: 20, named: true }), dot("run", "#7569ab", { size: 10, centreDot: "#4da3ff", named: true }),
      ...experiments.map((id) => dot(id, "#4da3ff", { size: 8, named: true }))],
    lines: [{ source: "run", target: "mission", says: "launched from", dashed: true, dimmed: false },
      ...experiments.map((id) => ({ source: id, target: "run", says: "is an experiment of", dashed: false, dimmed: false }))],
    rings: [], look: NEON_LOOK, forces: DEFAULT_FORCES,
  };
}

function goneMission(): GraphScene {
  const scene = rowed();
  const ring = "vit/gone.yaml";
  const launch = `${ring}/l`;
  return {
    ...scene,
    rings: [...scene.rings, { id: ring, name: "gone", colour: "#2fd6b5", parent: "vit", tier: 3 }],
    dots: [...scene.dots, dot("gone.yaml", "#8a8f98", { tier: 1, dashed: true }), dot(launch, "#ffa100", { tier: 4, size: 10, rings: ["vit", ring] }),
      ...[0, 1].map((at) => dot(`${launch}/e${at}`, "#ffeecc", { tier: 5, size: 8, rings: ["vit", ring] }))],
    lines: [...scene.lines, { source: launch, target: "gone.yaml", says: "launched from", dashed: true, dimmed: false },
      ...[0, 1].map((at) => ({ source: `${launch}/e${at}`, target: launch, says: "of", dashed: false, dimmed: false }))],
  };
}

/** The same campaign with tiers off. */
function rowedUntiered(): GraphScene {
  const scene = rowed();
  return { ...scene, dots: scene.dots.map((each) => ({ ...each, tier: null })) };
}

/** The same numbers each time (a linear congruential generator from `seed`). */
function steady(seed: number): (least: number, most: number) => number {
  let state = seed;
  return (least, most) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return least + Math.floor((state / 2147483648) * (most - least + 1));
  };
}

/** A crowded campaign as Home draws it with tiers and every kind of ring on: 24 shared components, 44 sessions each
 * including one to three of them, and 12 mission rings, each with its mission running one to three sessions over one
 * to four launch rings of two to eight experiments. */
function crowdedCampaign(): GraphScene {
  const pick = steady(7);
  const dots: SceneDot[] = [];
  const lines: GraphScene["lines"] = [];
  const rings: GraphScene["rings"] = [{ id: "vision", name: "vision", colour: "#3d8bff", parent: null }];
  const line = (source: string, target: string, says: string) => lines.push({ source, target, says, dashed: false, dimmed: false });
  for (let at = 0; at < 24; at += 1) dots.push(dot(`component-${at}`, "#a3ff12", { tier: 1, rings: ["vision"] }));
  for (let at = 0; at < 44; at += 1) {
    dots.push(dot(`session-${at}`, "#ff2bd6", { tier: 2, rings: ["vision"] }));
    for (let count = pick(1, 3); count > 0; count -= 1) line(`session-${at}`, `component-${pick(0, 23)}`, "includes");
  }
  for (let mission = 0; mission < 12; mission += 1) {
    const m = `vision/m${mission}`;
    rings.push({ id: m, name: `mission ${mission}`, colour: "#2fd6b5", parent: "vision" });
    dots.push(dot(m, "#00e5ff", { tier: 3, size: 18, rings: ["vision", m] }));
    for (let count = pick(1, 3); count > 0; count -= 1) line(m, `session-${pick(0, 43)}`, "runs");
    for (let launch = pick(1, 4); launch > 0; launch -= 1) {
      const l = `${m}/l${launch}`;
      rings.push({ id: l, name: `Launch today 19:2${launch}`, colour: "#e0c020", parent: m });
      dots.push(dot(l, "#ffa100", { tier: 4, size: 10, rings: ["vision", m, l] }));
      line(l, m, "launched from");
      for (let experiment = pick(2, 8); experiment > 0; experiment -= 1) {
        dots.push(dot(`${l}/e${experiment}`, "#ffeecc", { tier: 5, size: 8, rings: ["vision", m, l] }));
        line(`${l}/e${experiment}`, l, "of");
      }
    }
  }
  return { dots, lines, rings, look: NEON_LOOK, forces: DEFAULT_FORCES };
}

/** Many experiments with tiers on and no rings: three missions, ten launches each, 282 experiments in families of one
 * to thirty. */
function manyExperiments(): GraphScene {
  const sizes = [2, 3, 30, 5, 12, 8, 1, 20, 6, 4, 16, 2, 9, 25, 3, 7, 10, 2, 14, 5, 18, 4, 6, 11, 3, 22, 8, 5, 9, 12];
  const dots: SceneDot[] = [];
  const lines: GraphScene["lines"] = [];
  for (let mission = 0; mission < 3; mission += 1) {
    const m = `m${mission}`;
    dots.push(dot(m, "#00e5ff", { tier: 3, size: 18 }));
    for (let launch = 0; launch < 10; launch += 1) {
      const l = `${m}/l${launch}`;
      dots.push(dot(l, "#ffa100", { tier: 4, size: 10 }));
      lines.push({ source: l, target: m, says: "launched from", dashed: false, dimmed: false });
      for (let experiment = 0; experiment < sizes[mission * 10 + launch]!; experiment += 1) {
        dots.push(dot(`${l}/e${experiment}`, "#ffeecc", { tier: 5, size: 8 }));
        lines.push({ source: `${l}/e${experiment}`, target: l, says: "of", dashed: false, dimmed: false });
      }
    }
  }
  return { dots, lines, rings: [], look: NEON_LOOK, forces: DEFAULT_FORCES };
}

/** The crowded campaign seen from one mission's page: its dot is the page the reader is at. */
function campaignHere(): GraphScene {
  const scene = crowdedCampaign();
  return { ...scene, dots: scene.dots.map((each) => (each.id === "vision/m3" ? { ...each, mark: "here" as const } : each)) };
}

/** A campaign as a real one draws with tiers and its rings of every kind: 25 shared components, a ring of 20 training
 * sessions (each including two to five of them) and one of 8 analysis sessions, four training mission rings (each
 * running three to six training sessions, over one to three launch rings of two to five experiments) and five small
 * analysis missions (each running an analysis session, its one launch analysing a training launch's checkpoints). */
function realCampaign(): GraphScene {
  const pick = steady(11);
  const dots: SceneDot[] = [];
  const lines: GraphScene["lines"] = [];
  const rings: GraphScene["rings"] = [{ id: "icml", name: "ICML", colour: "#3d8bff", parent: null }];
  const line = (source: string, target: string, says: string, dashed = false) => lines.push({ source, target, says, dashed, dimmed: false });
  for (let at = 0; at < 25; at += 1) dots.push(dot(`component-${at}`, "#a3ff12", { tier: 1, rings: ["icml"] }));
  for (let at = 0; at < 20; at += 1) {
    dots.push(dot(`training-${at}`, "#ff2bd6", { tier: 2, rings: ["icml"] }));
    for (let count = pick(2, 5); count > 0; count -= 1) line(`training-${at}`, `component-${pick(0, 24)}`, "includes");
  }
  for (let at = 0; at < 8; at += 1) {
    dots.push(dot(`analysis-${at}`, "#9d40ff", { tier: 2, rings: ["icml"] }));
    for (let count = pick(1, 3); count > 0; count -= 1) line(`analysis-${at}`, `component-${pick(0, 24)}`, "includes");
  }
  const trainingLaunches: string[] = [];
  for (let mission = 0; mission < 4; mission += 1) {
    const m = `icml/m${mission}`;
    rings.push({ id: m, name: `training mission ${mission}`, colour: "#2fd6b5", parent: "icml" });
    dots.push(dot(m, "#00e5ff", { tier: 3, size: 18, rings: ["icml", m] }));
    for (let count = pick(3, 6); count > 0; count -= 1) line(m, `training-${pick(0, 19)}`, "runs");
    for (let launch = pick(1, 3); launch > 0; launch -= 1) {
      const l = `${m}/l${launch}`;
      trainingLaunches.push(l);
      rings.push({ id: l, name: `Launch Thu 1${launch}:0${mission}`, colour: "#e0c020", parent: m });
      dots.push(dot(l, "#ffa100", { tier: 4, size: 10, rings: ["icml", m, l], centreDot: "#39ff6a" }));
      line(l, m, "launched from", true);
      for (let experiment = pick(2, 5); experiment > 0; experiment -= 1) {
        dots.push(dot(`${l}/e${experiment}`, "#ffeecc", { tier: 5, size: 8, rings: ["icml", m, l] }));
        line(`${l}/e${experiment}`, l, "of");
      }
    }
  }
  for (let mission = 0; mission < 5; mission += 1) {
    const m = `icml/a${mission}`;
    rings.push({ id: m, name: `analysis mission ${mission}`, colour: "#2fd6b5", parent: "icml" });
    dots.push(dot(m, "#3d8bff", { tier: 3, size: 14, rings: ["icml", m] }));
    line(m, `analysis-${pick(0, 7)}`, "runs");
    dots.push(dot(`${m}/l`, "#ffa100", { tier: 4, size: 10, rings: ["icml", m], centreDot: "#39ff6a" }));
    line(`${m}/l`, m, "launched from", true);
    dots.push(dot(`${m}/l/e`, "#ffeecc", { tier: 5, size: 8, rings: ["icml", m] }));
    line(`${m}/l/e`, `${m}/l`, "of");
    line(`${m}/l`, trainingLaunches[pick(0, trainingLaunches.length - 1)]!, "analyses the checkpoints of", true);
  }
  // A session file launched on its own: its launch is in its file's ring, which the session's dot is not in.
  const own = "icml/training-3.yaml";
  rings.push({ id: own, name: "training session 3", colour: "#2fd6b5", parent: "icml" });
  dots.push(dot(`${own}/l`, "#ffa100", { tier: 4, size: 10, rings: ["icml", own], centreDot: "#39ff6a" }));
  line(`${own}/l`, "training-3", "launched from", true);
  dots.push(dot(`${own}/l/e`, "#ffeecc", { tier: 5, size: 8, rings: ["icml", own] }));
  line(`${own}/l/e`, `${own}/l`, "of");
  return { dots, lines, rings, look: NEON_LOOK, forces: DEFAULT_FORCES };
}

/** `make`'s scene with no rings (every kind of ring switched off). */
const unringed = (make: () => GraphScene) => (): GraphScene => {
  const scene = make();
  return { ...scene, rings: [], dots: scene.dots.map((each) => ({ ...each, rings: [] })) };
};

const SCENES: Record<string, () => GraphScene> = {
  files, searched, ringed, tiered, crowd, nested, rowed, rowedUntiered, crowdedCampaign, manyExperiments, campaignHere,
  crowdedCampaignUnringed: unringed(crowdedCampaign),
};
/** Scenes drawn on asking (`draw`) but not among `scenes`, which a law draws every one of: large ones, to look at, and
 * ones only a law of their own draws. */
const PROBES: Record<string, () => GraphScene> = {
  ownLaunch, ownLaunchUnringed: unringed(ownLaunch), goneMission, realCampaign, busy, tagsLit, tagsUnlit,
};
const sceneOf = (name: string): GraphScene => (SCENES[name] ?? PROBES[name]!)();
const lab = document.getElementById("lab") as HTMLElement;

/** What the spec drives. */
const handle = {
  adapters: Object.keys(GRAPH_ADAPTERS),
  scenes: Object.keys(SCENES),
  available: false,
  drawing: null as GraphDrawing | null,
  element: null as HTMLElement | null,
  hovered: [] as (string | null)[],
  selected: [] as (string | null)[],
  /** Those of them clicked with Cmd or Ctrl held. */
  apart: [] as (string | null)[],
  /** Where the dots of the drawing before this one were. */
  places: undefined as Places | undefined,
  opened: [] as string[],
  /** `again`: with the dots where the last drawing left them; `settled`: its first scene drawn settled. */
  async mount(adapter: string, again?: string, settled?: string) {
    handle.places = handle.drawing?.places();
    const renderer = await GRAPH_ADAPTERS[adapter]!();
    handle.available = renderer.available();
    const element = document.createElement("div");
    element.style.cssText = "width: 600px; height: 400px";
    lab.replaceChildren(element);
    handle.element = element;
    handle.hovered = [];
    handle.selected = [];
    handle.apart = [];
    handle.opened = [];
    const drawing = renderer.mount(element, { ...(again && handle.places ? { places: handle.places } : {}), settled: Boolean(settled) });
    drawing.onHover((id) => handle.hovered.push(id));
    drawing.onSelect((id, apart) => { handle.selected.push(id); if (apart) handle.apart.push(id); });
    drawing.onOpen((id) => handle.opened.push(id));
    handle.drawing = drawing;
  },
  draw(name: string) {
    handle.drawing!.draw(sceneOf(name));
  },
  /** A scene's dots, each with the rings it is in (outermost first) and its tier. */
  dotsOf(name: string): { id: string; rings: string[]; tier: number | null }[] {
    return sceneOf(name).dots.map((dot) => ({ id: dot.id, rings: dot.rings, tier: dot.tier }));
  },
  /** A scene's lines, each its two ends. */
  linesOf(name: string): [string, string][] {
    return sceneOf(name).lines.map((line) => [line.source, line.target]);
  },
  /** What a scene's line from `source` to `target` says. */
  lineSays(name: string, source: string, target: string): string | null {
    return sceneOf(name).lines.find((line) => line.source === source && line.target === target)?.says ?? null;
  },
  /** A scene's rings, each with the ring it is inside. */
  ringsOf(name: string): { id: string; parent: string | null }[] {
    return sceneOf(name).rings.map((ring) => ({ id: ring.id, parent: ring.parent }));
  },
  whereIs(id: string): DotAt | null {
    return handle.drawing!.whereIs(id);
  },
  whereIsRing(id: string): RingAt | null {
    return handle.drawing!.whereIsRing(id);
  },
  /** The lines the drawing drew last, and the ways they took. */
  linesDrawn() {
    return handle.drawing!.linesDrawn();
  },
  /** The names the drawing wrote last, and where. */
  namesWritten(): NameAt[] {
    return handle.drawing!.namesWritten();
  },
  /** The glows round dots in lit tags the drawing drew last. */
  glowsDrawn(): GlowAt[] {
    return handle.drawing!.glowsDrawn();
  },
  /** A scene's dots' glows (their lit tags' colours; null: no tag lit) and whether each is dimmed. */
  glowsOf(name: string): { id: string; glow: string[] | null; dimmed: boolean }[] {
    return sceneOf(name).dots.map((dot) => ({ id: dot.id, glow: dot.glow ? [...dot.glow] : null, dimmed: dot.dimmed }));
  },
  /** The colour (red, green, blue) the drawing's canvas has at (`left`, `top`), in the drawing's pixels. */
  colourAt(left: number, top: number): [number, number, number] {
    const canvas = handle.element!.querySelector("canvas")!;
    const ratio = canvas.width / canvas.getBoundingClientRect().width;
    const [red, green, blue] = canvas.getContext("2d")!.getImageData(Math.round(left * ratio), Math.round(top * ratio), 1, 1).data;
    return [red!, green!, blue!];
  },
  /** The forces every scene settles under, for a spec changing some of them. */
  forces: DEFAULT_FORCES,
  dispose() {
    handle.drawing!.dispose();
    return handle.element!.childElementCount;
  },
};
(window as unknown as { lab: typeof handle }).lab = handle;
