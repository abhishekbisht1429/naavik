/** Sides whose components are compared, for tests: three session files (train, the baseline; attn, which adds two
 * components and checkpoints more often; quick, train with fewer steps), their sides answer and their components
 * answer, of the first two or of all three; and the layout's part rendered over a fake bridge and a fake graph
 * renderer, the sides read as the page reads them. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";

import { bridgeClient } from "../../../api/client";
import { BridgeProvider } from "../../../api/hooks";
import { fakeBridge, json, type Sent } from "../../../api/testing";
import { fakeGraphRenderer, GraphRenderersContext } from "../../../ui/graphs";
import { type SidesAsked, useSidesCompared } from "../overview/sidesCompared";
import type { PickedSide, Sides } from "../sides";
import { against, sideOf, sidesAnswer, valueOf } from "../sidesTesting";
import type { Compared } from "./compared";
import { FILES_LAYOUT } from "./index";

const FILES = ["configs/train.yaml", "configs/attn.yaml", "configs/quick.yaml"];
const NAMES = ["train", "attn", "quick"];

export const FACTS = [
  { component: "checkpointer", path: ["every_n_steps"], address: "checkpointer: every_n_steps" },
  { component: "backward", path: ["clip"], address: "backward: clip" },
  { component: null, path: ["max_steps"], address: "max_steps" },
];

/** The sides answer of the first `count` files (2 or 3). */
export function filesAnswer(count: 2 | 3): Sides {
  const three = count === 3;
  const file = (side: number, value: unknown) => [valueOf(value, FILES[side]!)];
  return sidesAnswer({
    sides: NAMES.slice(0, count).map((name, side) => sideOf(name, "", [], null, {
      picks: [{ target: `file:${FILES[side]}`, kind: "session_file", nodes: [`file:${FILES[side]}`], experiments: [] }],
    })),
    cells: [], outcome: null, tags: [], facts: FACTS,
    against: [null, against("unread"), against("unread")].slice(0, count),
    differences: [
      { fact: 0, kind: "between", values: [file(0, 500), file(1, 100), file(2, 500)].slice(0, count), groups: three ? [[0, 2], [1]] : [[0], [1]], lacking: [] },
      { fact: 1, kind: "between", values: [[], file(1, 1), []].slice(0, count), groups: [[1]], lacking: three ? [0, 2] : [0] },
      ...(three ? [{ fact: 2, kind: "between", values: [file(0, 1000), file(1, 1000), file(2, 50)], groups: [[0, 1], [2]], lacking: [] }] : []),
    ],
    components: [
      { component: "checkpointer", facts: [0], groups: three ? [[0, 2], [1]] : [[0], [1]], lacking: [] },
      ...(three ? [{ component: null, facts: [2], groups: [[0, 1], [2]], lacking: [] }] : []),
      { component: "forward_context", facts: [], groups: [[1]], lacking: three ? [0, 2] : [0] },
      { component: "backward", facts: [1], groups: [[1]], lacking: three ? [0, 2] : [0] },
    ],
  });
}

/** Their components: every file has the session's settings, an event emitter and two hooks that need it; attn
 * alone has `backward`, which needs `forward_context`. */
export function componentsAnswer(count: 2 | 3, problems: string[] = []): Compared {
  const all = NAMES.slice(0, count).map((_, side) => side);
  const three = count === 3;
  return {
    warnings: [], kinds: ["step", "hook", "resource", "component", "settings"], relations: ["requires", "wraps", "companion", "reads"],
    nodes: [
      { id: "settings", kind: "settings", label: "session settings", component: null, sides: all, facts: three ? [2] : [], groups: three ? [[0, 1], [2]] : [all] },
      { id: "component:event_emitter", kind: "resource", label: "event_emitter", component: "EventEmitter", sides: all, facts: [], groups: [all] },
      { id: "component:checkpointer", kind: "hook", label: "checkpointer", component: "Checkpointer", sides: all, facts: [0], groups: three ? [[0, 2], [1]] : [[0], [1]] },
      { id: "component:data_recorder", kind: "hook", label: "data_recorder", component: "DataRecorder", sides: all, facts: [], groups: [all] },
      { id: "component:forward_context", kind: "hook", label: "forward_context", component: "ForwardContext", sides: [1], facts: [], groups: [[1]] },
      { id: "component:backward", kind: "step", label: "backward", component: "Backward", sides: [1], facts: [1], groups: [[1]] },
    ],
    edges: [
      { source: "component:checkpointer", target: "component:event_emitter", relation: "requires", sides: all, asked: [] },
      { source: "component:data_recorder", target: "component:event_emitter", relation: "requires", sides: all, asked: [] },
      { source: "component:backward", target: "component:forward_context", relation: "requires", sides: [1], asked: [] },
      { source: "component:backward", target: "component:checkpointer", relation: "reads", sides: [1], asked: ["loss"] },
    ],
    sides: NAMES.slice(0, count), baseline: 0, read_from: FILES.slice(0, count).map((path) => `file:${path}`), problems,
  };
}

const NO_NAMES: string[] = [];
const NO_NUMBERS = new Map<string, number>();
const NOTHING = () => {};

function Part({ asked }: { asked: SidesAsked }) {
  const sides = useSidesCompared(asked, null, NO_NAMES, NO_NUMBERS);
  const Above = FILES_LAYOUT.Above!;
  return <div className="mission-overview">{sides.read && <Above read={sides.read} overview={null} asked={asked} onSelect={NOTHING} />}</div>;
}

/** The layout's part over the ring for the first `count` files (no ring: none of them ran); `components`: what the
 * bridge answers for their components (null: it has none), `answer`: for anything else. */
export function renderFiles(count: 2 | 3, components: Compared | null = componentsAnswer(count),
  answer: (url: URL, sent: Sent) => Response | undefined = () => undefined) {
  const graphs = fakeGraphRenderer();
  const bridge = fakeBridge((url, sent) => {
    if (url.pathname === "/api/v1/comparisons/sides") return json(filesAnswer(count));
    if (url.pathname === "/api/v1/comparisons/components" && sent.method === "POST" && components) return json(components);
    return answer(url, sent);
  });
  const picked: PickedSide[] = NAMES.slice(0, count).map((name, side) => {
    const targets = [`file:${FILES[side]}`];
    return { name, targets, picked: { targets } };
  });
  const asked: SidesAsked = { sides: picked, split: [], onChange: NOTHING };
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <GraphRenderersContext.Provider value={graphs.load}>
            <Part asked={asked} />
          </GraphRenderersContext.Provider>
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  /** The drawing's scene as last drawn. */
  const scene = () => graphs.drawings.at(-1)!.scenes.at(-1)!;
  return { ...bridge, graphs, scene };
}
