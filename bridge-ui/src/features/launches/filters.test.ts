import { expect, test } from "vitest";

import { launchFilters } from "./filters";

test("the filters are read from an address's search, the rest dropped", () => {
  expect(launchFilters({ name: " sweep ", since: "7d", live: "1", active: true, all_hosts: "true", other: "x" })).toEqual({
    name: "sweep",
    since: "7d",
    live: true,
    active: true,
    all_hosts: true,
  });
});

test("a filter given wrong is no filter", () => {
  expect(launchFilters({ name: "  ", since: "forever", live: "0", active: "yes" })).toEqual({});
});
