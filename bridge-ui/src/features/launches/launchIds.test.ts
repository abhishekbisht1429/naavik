import { expect, test } from "vitest";

import { launchedAt, launchName, utcStamp } from "./launchIds";

/** A launch made at `time` (the reader's local time), as its ID names it. */
const madeAt = (time: Date) => `sweep-${utcStamp(time)}-0123456789ab`;
const local = (day: number, hour: number, minute: number) => new Date(2026, 11, day, hour, minute);
/** Sunday 20 December 2026, 18:00 where the reader is. */
const NOW = local(20, 18, 0);

test("a launch is named by its day as the reader's calendar has it: today, yesterday, its weekday within the week, else its date", () => {
  expect(launchedAt(madeAt(local(20, 15, 7)), NOW)).toBe("today 15:07");
  expect(launchedAt(madeAt(local(19, 0, 26)), NOW)).toBe("yesterday 00:26");
  expect(launchedAt(madeAt(local(18, 9, 5)), NOW)).toBe("Fri 09:05");
  expect(launchedAt(madeAt(local(14, 23, 59)), NOW)).toBe("Mon 23:59");             // six days ago
  expect(launchedAt(madeAt(local(13, 12, 0)), NOW)).toBe("12-13 12:00");             // a week ago: its date
  expect(launchedAt(madeAt(new Date(2025, 11, 20, 15, 7)), NOW)).toBe("12-20 15:07");   // a year ago, the same day
  expect(launchName(madeAt(local(20, 15, 7)), false, NOW)).toBe("Launch today 15:07");
  expect(launchName(madeAt(local(19, 9, 10)), true, NOW)).toBe("Analysis yesterday 09:10");
});

test("its day turns at the reader's midnight, and a launch the reader's clock has not reached yet is named by its date", () => {
  const justAfter = local(21, 0, 1);
  expect(launchedAt(madeAt(local(20, 23, 59)), justAfter)).toBe("yesterday 23:59");
  expect(launchedAt(madeAt(local(21, 0, 0)), justAfter)).toBe("today 00:00");
  expect(launchedAt(madeAt(local(22, 8, 0)), NOW)).toBe("12-22 08:00");
});

test("an older or custom launch ID is its own name", () => {
  expect(launchedAt("sweep-old", NOW)).toBeNull();
  expect(launchName("sweep-old", false, NOW)).toBe("Launch sweep-old");
});
