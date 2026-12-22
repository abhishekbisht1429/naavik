import { describe, expect, it } from "vitest";

import { isRecent, RECENT_DAYS } from "./recent";

describe("a file shown a week at a time", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const daysAgo = (days: number) => new Date(now - days * 24 * 3600 * 1000).toISOString();

  it("is shown when it changed within the week, hidden when before", () => {
    expect(isRecent(daysAgo(RECENT_DAYS - 0.5), now)).toBe(true);
    expect(isRecent(daysAgo(RECENT_DAYS + 0.5), now)).toBe(false);
  });

  it("is shown when it changed is not known", () => {
    expect(isRecent(null, now)).toBe(true);
    expect(isRecent(undefined, now)).toBe(true);
    expect(isRecent("not a time", now)).toBe(true);
  });
});
