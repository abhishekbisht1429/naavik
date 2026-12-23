import { expect, test } from "vitest";

import { checkpointText, linkChanges, type Overview, valueNames } from "./overview";
import { FIRST, overviewAnswer, SECOND } from "./overviewTesting";

const PATH = `/scratch/${FIRST}/tasks/probes/sweep/001/sessions/s/checkpoints/20261219_235509_701145412`;
const source = { launch: FIRST, experiment: "probes/sweep/001", iteration: null, checkpoint: "20261219_235509_701145412" };

/** The overview, its first setting a checkpoint's path in its last configuration (one the core told). */
function started(): Overview {
  const answer = overviewAnswer();
  const [fact, ...rest] = answer.facts;
  const values = fact!.values.map((value, index) => (index === 3 ? { ...value, value: PATH, source } : value));
  return { ...answer, facts: [{ ...fact!, values }, ...rest] };
}

test("a checkpoint's path is written by its launch, its run and when it was saved, or its iteration", () => {
  const numbers = new Map([[FIRST, 1], [SECOND, 2]]);
  expect(checkpointText(source, numbers)).toBe("#1 sweep/001 saved Dec 19 23:55");
  expect(checkpointText({ ...source, iteration: 30000, checkpoint: "30000" }, numbers)).toBe("#1 sweep/001 @30k");
  expect(checkpointText({ ...source, launch: "other-20261201T090000Z-000000000009" }, numbers)).toBe("other sweep/001 saved Dec 19 23:55");
});

test("the overview writes a checkpoint's path alike wherever it is written, any other value as before", () => {
  const overview = started();
  const text = valueNames(overview);
  expect(text(PATH)).toBe("#1 sweep/001 saved Dec 19 23:55");
  expect(text(0.0003)).toBe("3e-4");
  expect(text(PATH, false)).toBe("(none)");
  const link = { a: 0, b: 3, settings: [0], file: [], steps: 1, kind: "setting", verdict: "none", difference: null,
    noise: null, step: null, better: null };
  expect(linkChanges(overview, link, 0, 3).join(" ")).toContain("#1 sweep/001 saved Dec 19 23:55");
});
