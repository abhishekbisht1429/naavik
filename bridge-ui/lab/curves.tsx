/** Running curves without a bridge: two figures of curves that grow every
 * `?every=<ms>` (200 by default), in one shared range, drawn as the pages
 * draw them; `?scheme=light|dark`. The browser tests follow them
 * (`e2e/figures-conformance.spec.ts`); it is also there to be looked at. */

import "@mantine/core/styles.css";
import "../src/ui/theme.css";

import { MantineProvider, SimpleGrid } from "@mantine/core";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import type { Curves } from "../src/api/presentation";
import { CurvesFigure, SharedRange } from "../src/ui/figures";
import { THEME } from "../src/ui/theme";

const search = new URLSearchParams(location.search);
const every = Number(search.get("every") ?? 200);
const scheme = search.get("scheme") === "dark" ? "dark" : "light";

/** Curves of `last` iterations, a bucket per 100. */
function curves(quantity: string, last: number, scale: number): Curves {
  const buckets = Array.from({ length: Math.floor(last / 100) }, (_, index) => {
    const start = index * 100 + 1;
    const value = scale * (1 / Math.sqrt(start) + 0.02 * Math.sin(start / 900));
    return { start, count: 100, nonfinite: 0, mean: value, low: value * 0.9, low_iteration: start, high: value * 1.1, high_iteration: start + 99,
      first_value: value, first_value_iteration: start, last_value: value, last_value_iteration: start + 99 };
  });
  return { quantity, bucket_width: 100, first_iteration: null, last_iteration: null, notes: [], cursor: String(last),
    lines: [{ session_id: "run", group: null, values: last, nonfinite: 0, buckets, removed: [] }], bands: [] };
}

function Running() {
  const [last, setLast] = useState(30_000);
  useEffect(() => {
    const timer = setInterval(() => setLast((now) => now + 1_000), every);
    return () => clearInterval(timer);
  }, []);
  (window as unknown as { last: number }).last = last;
  return (
    <SharedRange>
      <SimpleGrid cols={2} p="md">
        <CurvesFigure curves={curves("loss", last, 1)} label="loss" live />
        <CurvesFigure curves={curves("grad norm", last, 5)} label="grad norm" live />
      </SimpleGrid>
    </SharedRange>
  );
}

createRoot(document.getElementById("lab")!).render(
  <StrictMode><MantineProvider theme={THEME} forceColorScheme={scheme}><Running /></MantineProvider></StrictMode>,
);
