import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { event } from "../../api/testing";
import { LivePanel } from "./LivePanel";
import { foldLive, NOT_LIVE } from "./live";

afterEach(cleanup);

test("a value gone NaN is said as such on the live tiles, apart from one not recorded", () => {
  // As a stream writes them: a number JSON cannot hold by its name, one not recorded as null.
  const live = foldLive(NOT_LIVE, { reset: false, events: [
    event("session.metrics", 1, { iteration: 5000, loss: "NaN", grad_norm: null, lrs: [0.001, "Infinity"],
      values: { "dct/kl": "-Infinity", "dct/entropy": 0.25 } }),
  ] });
  const latest = live.metrics.at(-1)!;
  expect(Number.isNaN(latest.loss)).toBe(true);
  expect([latest.gradNorm, latest.learningRates, latest.values]).toEqual([null, [0.001, Infinity], { "dct/kl": -Infinity, "dct/entropy": 0.25 }]);

  render(<MantineProvider><LivePanel live={{ state: live, epoch: 1, error: null, dropped: null, ended: false }} retrySeconds={10} ended={null} succeeded={false} /></MantineProvider>);
  const tile = (label: string) => screen.getByText(label).parentElement!.lastElementChild!.textContent;
  expect(tile("loss (iteration 5000)")).toBe("NaN");
  expect(tile("grad norm")).toBe("—");
  expect(tile("dct/kl")).toBe("−∞");
  expect(tile("dct/entropy")).toBe("0.25");
});
