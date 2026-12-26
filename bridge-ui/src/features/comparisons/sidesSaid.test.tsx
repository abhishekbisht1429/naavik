import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { against, cellOf, comparisonsPath, FIRST, OVERVIEW, renderComparisons, SECOND, sideOf, sidesAnswer, verdict } from "./sidesTesting";
import type { Sides } from "./sides";

afterEach(() => { cleanup(); window.localStorage.clear(); });

const run = (launch: string, cell: number) => [`experiment:${launch}/c${cell}/000`, `experiment:${launch}/c${cell}/001`];
const SLOW = { name: "slow", targets: run(FIRST, 0) };
const FAST = { name: "fast", targets: run(FIRST, 1) };
const OTHER = { name: "other", targets: [`launch:${SECOND}`] };

/** The sides asked, each of one configuration (A0, A1, then B1), each read against the first as a pair. */
function pairs(asked: { side: string[] }): Sides {
  const names = asked.side.map((side) => side.slice(0, side.indexOf("=")));
  const cells = [cellOf(0, FIRST, 0.7), cellOf(1, FIRST, 0.73), cellOf(3, SECOND, 0.75)].slice(0, names.length);
  return sidesAnswer({
    sides: names.map((name, index) => sideOf(name, index < 2 ? FIRST : SECOND, [index], index, {
      picks: asked.side[index]!.slice(name.length + 1).split(",").map((target) => ({ target, kind: target.slice(0, target.indexOf(":")), nodes: [], experiments: [] })),
    })),
    cells,
    against: names.map((_, index) => (index === 0 ? null : against("pair", { verdict: verdict(cells[index]!.score.mean - 0.7, index), apart: [0] }))),
  });
}

test("sides said in the address are compared as said: each on a line by its name, asked of the bridge by its targets, the ring of all they name", async () => {
  const { askedSides, asked } = renderComparisons(comparisonsPath({ sides: [SLOW, FAST], lens: "overview" }), pairs);

  const frame = within(await screen.findByRole("region", { name: "What is compared" }));
  const slow = within(await frame.findByRole("listitem", { name: "Side slow" }));
  const fast = within(frame.getByRole("listitem", { name: "Side fast" }));
  expect(slow.getByText(new RegExp(`2 experiments of launch ${FIRST} · 2 runs of 1 configuration · 0.700`))).toBeTruthy();
  expect(slow.getByLabelText("How it reads").textContent).toBe("baseline");
  expect(fast.getByLabelText("How it reads").textContent).toBe("1 setting apart · ahead by 0.030");
  expect(askedSides()[0]).toEqual({ side: [`slow=${SLOW.targets.join(",")}`, `fast=${FAST.targets.join(",")}`], baseline: null });
  // The ring is of everything the sides name.
  const overview = asked.find((url) => url.pathname === "/api/v1/missions/overview")!;
  expect(overview.searchParams.getAll("target")).toEqual([...SLOW.targets, ...FAST.targets]);
  const ring = within(screen.getByRole("img", { name: "Configurations on the mission ring" }));
  expect(within(ring.getByRole("button", { name: /^A0 / })).getByLabelText("Of slow")).toBeTruthy();
  expect(ring.getByLabelText("Pair A0 – A1").hasAttribute("data-ahead")).toBe(true);
  expect(within(screen.getByRole("region", { name: "The verdict of the sides" })).getByLabelText("Which is read against which").textContent)
    .toBe("fast against slow (baseline)");
});

test("a side said in the address is taken out on its line: the address drops it, and its baseline with it", async () => {
  const { askedSides, router } = renderComparisons(comparisonsPath({ sides: [SLOW, FAST, OTHER], lens: "overview", baseline: "fast" }), pairs);

  const frame = within(await screen.findByRole("region", { name: "What is compared" }));
  // A whole launch said is called as one picked is: by its number.
  expect(await frame.findByRole("listitem", { name: "Side #2" })).toBeTruthy();
  fireEvent.click(frame.getByRole("button", { name: "Remove fast" }));

  await waitFor(() => expect(router.state.location.search).toMatchObject({ sides: [SLOW, OTHER] }));
  expect("baseline" in router.state.location.search).toBe(false);
  await waitFor(() => expect(askedSides().at(-1)!.side.map((side) => side.slice(0, side.indexOf("=")))).toEqual(["slow", "other"]));
  await waitFor(() => expect(frame.queryByRole("listitem", { name: "Side fast" })).toBeNull());

  // The last but one taken out: the one left is overviewed as ever, and can still be taken out.
  fireEvent.click(await frame.findByRole("button", { name: "Remove #2" }));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ sides: [SLOW] }));
  expect(await screen.findByRole("region", { name: "Launch history" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "The verdict of the sides" })).toBeNull();
  fireEvent.click(within(screen.getByRole("region", { name: "What is compared" })).getByRole("button", { name: "Remove slow" }));
  expect(await screen.findByText("Pick missions to compare their sessions.")).toBeTruthy();
});

test("launches and tags picked form sides as ever, with no control to take one out of the address", async () => {
  renderComparisons(comparisonsPath({ mission: [FIRST, SECOND], lens: "overview" }), (asked) => {
    expect(asked.side).toEqual([`${FIRST}=launch:${FIRST}`, `${SECOND}=launch:${SECOND}`]);
    return pairs(asked);
  });

  const frame = within(await screen.findByRole("region", { name: "What is compared" }));
  expect(await frame.findByRole("button", { name: "make baseline" })).toBeTruthy();
  expect(frame.queryByRole("button", { name: /^Remove / })).toBeNull();
});

test("sides whose picks have no run to draw are read without the ring: what is compared and the reading, and that is said", async () => {
  const files = [{ name: "quick", targets: ["file:configs/quick.yaml"] }, { name: "draft", targets: ["file:configs/draft.yaml"] }];
  renderComparisons(comparisonsPath({ sides: files, lens: "overview" }), () => sidesAnswer({
    sides: files.map((file) => sideOf(file.name, FIRST, [], null, {
      runs: "nothing", picks: [{ target: file.targets[0]!, kind: "session_file", nodes: file.targets, experiments: [] }], files: [0],
    })),
    cells: [], against: [null, against("unread", { reason: "neither side has a run to read", apart: [0] })],
  }), { overview: () => ({ ...OVERVIEW, launches: [], configurations: [], experiments: [], links: [], starts: [], facts: [], best: null, path: [], path_links: [] }) });

  expect(await screen.findByText("Nothing picked has a run here to draw on the ring: the sides are read without it.")).toBeTruthy();
  const frame = within(await screen.findByRole("region", { name: "What is compared" }));
  expect(within(await frame.findByRole("listitem", { name: "Side draft" })).getByText(/session file configs\/draft.yaml · nothing run/)).toBeTruthy();
  expect(within(frame.getByRole("listitem", { name: "Side draft" })).getByLabelText("How it reads").textContent).toBe("1 setting apart · not read");
  const reading = within(await screen.findByRole("region", { name: "The verdict of the sides" }));
  expect(reading.getByLabelText("Why there is no verdict").textContent).toBe("Neither side has a run to read.");
  expect(screen.queryByRole("img", { name: "Configurations on the mission ring" })).toBeNull();
});
