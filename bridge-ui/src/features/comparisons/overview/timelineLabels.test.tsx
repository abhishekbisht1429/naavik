import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { MISSION_PATH, renderOverviewAt } from "./overviewPageTesting";
import { overviewAnswer } from "./overviewTesting";
import { labelFit } from "./timelineLabels";

afterEach(cleanup);

test("launch labels fit their columns: whole with room, then fitted, then a number under every few", () => {
  expect(labelFit(200, 120)).toEqual({ mode: "whole" });
  // Less room than the widest needs: each is cut to its column; its date goes first, then what it varied.
  expect(labelFit(120, 160)).toMatchObject({ mode: "fitted", date: true });
  expect(labelFit(70, 160)).toEqual({ mode: "fitted", date: false, varied: 9 });
  expect(labelFit(44, 160)).toEqual({ mode: "fitted", date: false, varied: 0 });
  // No room for a number each: a number under every few, the fewer the less room there is.
  const [tight, tighter] = [labelFit(20, 160), labelFit(6, 160)];
  expect(tight).toEqual({ mode: "numbers", every: 3 });
  expect(tighter).toEqual({ mode: "numbers", every: 8 });
});

/** The mission's history, of `count` launches: the answer's first, launched again and again. */
function manyLaunches(count: number) {
  const whole = overviewAnswer();
  const first = whole.launches[0]!;
  const launches = Array.from({ length: count }, (_, at) => (at < whole.launches.length ? whole.launches[at]! : {
    ...first, launch: `again-${String(at).padStart(3, "0")}`, number: at + 1, experiments: [], best_so_far: null,
    created: new Date(Date.UTC(2026, 11, 6, 9) + at * 3_600_000).toISOString(),
  }));
  return { ...whole, launches };
}

test("a history of many launches writes no label over another: a number under every few, each launch still a link, the one pointed at said whole", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`, () => manyLaunches(60));
  const drawing = await screen.findByRole("img", { name: "Mission history" });
  const timeline = within(drawing);

  // Every launch is still there to open.
  expect(timeline.getAllByRole("link", { name: /^Launch #\d+'s page$/ })).toHaveLength(60);
  // Fewer numbers than launches, none nearer the next than a number is wide.
  const written = [...drawing.querySelectorAll("[data-launch-label]")];
  expect(written.length).toBeGreaterThan(3);
  expect(written.length).toBeLessThan(60);
  const places = written.map((label) => Number(label.getAttribute("x")));
  const widths = written.map((label) => label.textContent!.length * 6.5);
  for (let at = 1; at < places.length; at += 1) expect(places[at]! - places[at - 1]!).toBeGreaterThan((widths[at]! + widths[at - 1]!) / 2);

  // The launch pointed at is said whole: its number, its date, what it varied.
  expect(drawing.querySelector("[data-launch-whole]")).toBeNull();
  fireEvent.mouseEnter(timeline.getByLabelText("Launch #7"));
  expect(drawing.querySelector("[data-launch-whole]")!.getAttribute("aria-label")).toMatch(/^Launch #7 · \S+ \d+: /);
});

test("a history of few launches says each whole, as before", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`, () => overviewAnswer());
  const drawing = await screen.findByRole("img", { name: "Mission history" });

  expect([...drawing.querySelectorAll("[data-launch-label]")].map((label) => label.textContent)).toEqual([
    expect.stringMatching(/^#1 · \S+ \d+$/), expect.stringMatching(/^#2 · \S+ \d+ ⟳$/),
  ]);
});
