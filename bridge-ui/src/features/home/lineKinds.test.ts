/** Home's relations between missions and launches are told apart at a glance: each drawn in its own pattern and its
 * own colour, the colour of the kind of piece it leads from. */

import { expect, test } from "vitest";

import { RELATIONS } from "./homeGraphStyle";

const TOLD_APART = ["launched_from", "analyses", "trained_from"] as const;

test("launched from, analyses and trained from each have a pattern and a colour no other of them has", () => {
  const drawn = TOLD_APART.map((name) => RELATIONS[name]!);
  for (const relation of drawn) {
    expect(relation.pattern).toBeDefined();
    expect(relation.colour).toMatch(/^#[0-9a-f]{6}$/i);
  }
  expect(new Set(drawn.map((relation) => relation.pattern)).size).toBe(TOLD_APART.length);
  expect(new Set(drawn.map((relation) => relation.colour!.toLowerCase())).size).toBe(TOLD_APART.length);
});
