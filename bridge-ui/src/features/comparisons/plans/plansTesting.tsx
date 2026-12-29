/** For tests of the plans lined up: a `/comparisons/plans` answer made of lines as written here (who agrees
 * worked out from the values, as the bridge does), and the layout's part over the ring rendered over a fake bridge
 * that answers with it, given the sides as the page read them. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { render } from "@testing-library/react";

import { bridgeClient } from "../../../api/client";
import { BridgeProvider } from "../../../api/hooks";
import { fakeBridge, json } from "../../../api/testing";
import type { Overview } from "../overview/overview";
import type { SidesRead } from "../overview/sidesCompared";
import { sideColour } from "../overview/RingGraph";
import type { PickedSide } from "../sides";
import { sideOf, sidesAnswer } from "../sidesTesting";
import type { Model } from "../../../api/models";
import type { PlanLine, PlansCompared } from "./plans";
import type { LayoutParts } from "../overview/sidesLayouts";
import { PLANS_LAYOUT } from "./plansLayout";

/** What a plan does not say at a line. */
export const NOT_SAID = Symbol("not said");

/** A side of a plans answer: its name, what its plan was read from (null: it has none, for `problem`), and what
 * the page calls it (left out: its name). */
export interface PlanSide { name: string; from: string | null; problem?: string; label?: string; targets?: string[] }

/** A plans answer for `sides`: each line by its path (dotted, or its keys) and each side's value of it. */
export function plansAnswer(sides: readonly PlanSide[], lines: readonly [string | string[], ...unknown[]][], baseline = 0): PlansCompared {
  const planned = sides.map((_, index) => index).filter((index) => sides[index]!.from !== null);
  return {
    warnings: [], sides: sides.map((side) => side.name), baseline, read_from: sides.map((side) => side.from),
    no_plan: sides.map((side) => (side.from === null ? `no plan to compare (${side.problem})` : null)),
    problems: sides.flatMap((side) => (side.from === null ? [`${side.name}: no plan to compare (${side.problem})`] : [])),
    lines: lines.map(([path, ...values]): PlanLine => {
      const held = (side: number) => (values[side] === NOT_SAID ? "not said" : JSON.stringify(values[side]));
      const groups = new Map<string, number[]>();
      for (const side of planned) groups.set(held(side), [...(groups.get(held(side)) ?? []), side]);
      return {
        path: typeof path === "string" ? path.split(".") : path, groups: [...groups.values()],
        values: sides.map((side, index) => (side.from === null || values[index] === NOT_SAID ? { present: false, value: null } : { present: true, value: values[index] })),
      };
    }),
  };
}

/** The sides as the page read them: `focus` shown against `baseline`. */
export function readOf(sides: readonly PlanSide[], focus = 1, baseline = 0): SidesRead {
  const picked = sides.map((side): PickedSide => {
    const targets = side.targets ?? (side.from ? [side.from] : [`experiment:${side.name}/000`]);
    return { name: side.name, targets, picked: { targets } };
  });
  return {
    answer: sidesAnswer({ sides: sides.map((side) => sideOf(side.name, side.name, [], null)), cells: [], against: sides.map(() => null), baseline }),
    picked, labels: sides.map((side) => side.label ?? side.name), colours: sides.map((_, index) => sideColour(index)), focus,
    dotOf: () => undefined, cellName: () => "?", pairNames: () => [], scoreSays: () => "no score", format: String, settings: () => "nothing",
    tag: null, nodeSays: (node) => node,
  };
}

/** The plans' part over the ring, for `sides` as read (`focus` against `baseline`), the bridge answering with
 * `answer` (undefined: it cannot); `overview`: the ring's (null: there is none); `text`: how the text of two
 * sources differs (left out: the bridge cannot say). */
export function renderPlans(sides: readonly PlanSide[], answer: PlansCompared | undefined,
  { focus = 1, baseline = 0, overview = null, text, layout = PLANS_LAYOUT }: {
    focus?: number; baseline?: number; overview?: Overview | null;
    /** The layout whose part over the configurations is rendered (left out: the plans lined up). */
    layout?: LayoutParts;
    text?: (left: string, right: string) => Partial<Model<"TextDifferenceView">>;
  } = {}) {
  const bridge = fakeBridge((url, sent) => {
    if (url.pathname === "/api/v1/comparisons/plans" && answer) return json(answer);
    if (url.pathname === "/api/v1/comparisons/text-difference" && text) {
      const { left, right } = sent.body as { left: string; right: string };
      return json({ warnings: [], left, right, same: false, difference: "", problems: [], ...text(left, right) });
    }
    return undefined;
  });
  const Above = layout.Above!;
  const part = (
    <div className="mission-overview">
      <Above read={readOf(sides, focus, baseline)} overview={overview} onSelect={() => {}}
        asked={{ sides: [], baseline: baseline ? sides[baseline]!.name : undefined, split: [], onChange: () => {} }} />
    </div>
  );
  const router = createRouter({ routeTree: createRootRoute({ component: () => part }), history: createMemoryHistory({ initialEntries: ["/"] }) });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  /** What the plans were asked by, each time. */
  const askedPlans = () => bridge.sent.filter((each) => each.url.pathname === "/api/v1/comparisons/plans").map((each) => each.body);
  /** The texts whose difference was asked for, each time. */
  const askedTexts = () => bridge.sent.filter((each) => each.url.pathname === "/api/v1/comparisons/text-difference").map((each) => each.body);
  return { ...bridge, askedPlans, askedTexts };
}
