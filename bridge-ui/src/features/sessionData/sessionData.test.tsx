import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { event, eventStream, fakeBridge, json, message } from "../../api/testing";
import { routeTree } from "../../app/router";
import { npyBytes } from "./testing";

afterEach(cleanup);

const NAME = "eval/probe/000";
const BASE = `/api/v1/missions/m/experiments/${NAME}`;

const DETAIL = {
  warnings: [],
  host: { transport: "ssh", name: "cluster" },
  experiment: {
    name: NAME, values: "", variant: null, settings: [], state: "done", detail: "", attempt: 1, live: false, in_queue: false,
    waiting: null, config_file: null, blocked_by: null, log: null, waiting_for: null, location: null,
  },
  record: null, config: {}, config_text: "", attempts: [], checkpoints: [], steps: [],
} as unknown as Model<"ExperimentDetail">;

function saved(seq: number, name: string, iteration: number, more: Record<string, unknown> = {}) {
  const kind = more.kind ?? "tensor";
  return event("session.data_saved", seq, {
    name, iteration, kind, path: `data/${name}/${iteration}.${kind === "tensor" ? "npy" : "csv"}`,
    shape: [2, 3], dtype: kind === "tensor" ? "float32" : null, columns: null, view: null, ...more,
  });
}

const RECORDED = [
  saved(1, "attention", 1),
  saved(2, "layers", 1, { kind: "table", columns: ["layer", "norm"], shape: [2, 2] }),
  saved(3, "attention", 2),
];

const FILES: Model<"ExperimentFilesView"> = {
  session_dir: "/batch/tasks/eval/probe/000/sessions/session_1",
  files: [
    { path: "data/attention/1.npy", size: 152, modified: 1_780_000_000 },
    { path: "notes.txt", size: 11, modified: 1_780_000_000 },
    { path: "weights.bin", size: 4, modified: 1_780_000_000 },
  ],
};

/** A recorded value as the bridge presents it. */
function value(more: Partial<Model<"RecordedValueView">>): Model<"RecordedValueView"> {
  return {
    quantity: "attention", kind: "tensor", iteration: 2, iterations: [1, 2], shape: [2, 3], dtype: "float32", columns: null,
    view: "heatmap", views: ["line", "heatmap", "image", "histogram", "table"], at: [], lines: [], cells: null, histogram: null,
    image: null, table: null, scatter: null, picture: null, notes: [], combine: null, batches: null, ...more,
  };
}

const CELLS = { rows: 2, columns: 3, values: [0, 1, 2, 3, 4, 5], low: 0, high: 5, row_axis: "row", column_axis: "column", row_labels: null, column_labels: null };

/** The experiment page with `recorded` events, `files` answered by `file`
 * and a recorded value by `presented` (from what was asked of it). */
function show(recorded: unknown[], file: (path: string) => Response | undefined,
  presented: (asked: URLSearchParams) => Response | undefined = () => undefined) {
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "1", api_version: 1, repository: "/r" });
    if (url.pathname === "/api/v1/annotations") return json({ warnings: [], items: [] });
    if (url.pathname === BASE) return json(DETAIL);
    if (url.pathname === `${BASE}/events`) return eventStream(message("events", "c", { events: recorded, reset: false }), message("end", "c", {}));
    if (url.pathname === `${BASE}/files`) return json(FILES);
    if (url.pathname === `${BASE}/file`) return file(url.searchParams.get("path") ?? "");
    if (url.pathname === "/api/v1/presentation/experiment/value") return presented(url.searchParams);
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/launches/m/experiments/${NAME}`] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  const filesAsked = () => bridge.asked.filter((url) => url.pathname === `${BASE}/file`).map((url) => url.searchParams.get("path"));
  const valuesAsked = () => bridge.asked.filter((url) => url.pathname === "/api/v1/presentation/experiment/value")
    .map((url) => [url.searchParams.get("quantity"), url.searchParams.get("iteration"), url.searchParams.get("view")]);
  return { filesAsked, valuesAsked };
}

const npy = (name: Parameters<typeof npyBytes>[0]) => new Response(npyBytes(name), { headers: { "content-type": "application/octet-stream" } });

/** The options of the select `label`, opened (its own dropdown: others may offer the same names). */
async function opened(label: string) {
  const select = screen.getByRole("combobox", { name: label });
  fireEvent.click(select);
  return waitFor(() => document.getElementById(select.getAttribute("aria-controls") ?? "")!);
}

async function choose(label: string, option: string) {
  fireEvent.click(within(await opened(label)).getByRole("option", { name: option, hidden: true }));
}

test("recorded data opens at its newest iteration, drawn as suggested, and is drawn again as chosen", async () => {
  const { valuesAsked } = show(RECORDED, () => undefined, (asked) => {
    if (asked.get("quantity") === "layers") {
      return json(value({ quantity: "layers", kind: "table", iteration: 1, iterations: [1], shape: [2, 2], dtype: null, columns: ["layer", "norm"],
        view: "table", views: ["line", "histogram", "table"], table: { columns: ["layer", "norm"], rows: [["fc1", "0.5"], ["fc2", "1.5"]], total_rows: 2 } }));
    }
    const iteration = Number(asked.get("iteration"));
    return asked.get("view") === "table"
      ? json(value({ iteration, view: "table", table: { columns: ["0", "1", "2"], rows: [[0, 1, 2], [3, 4, 5]], total_rows: 2 } }))
      : json(value({ iteration, cells: CELLS }));
  });
  fireEvent.click(await screen.findByRole("tab", { name: "Data (2)" }));
  expect(await screen.findByText("Iteration 2 (newest) · 2 of 2")).toBeTruthy();
  expect(await screen.findByRole("figure", { name: "attention as a heatmap" })).toBeTruthy();
  expect(valuesAsked()).toEqual([["attention", "2", null]]);                   // as suggested: no view asked for
  expect(screen.getByText("float32 [2 × 3]")).toBeTruthy();

  fireEvent.click(screen.getByRole("radio", { name: "Table" }));
  const table = await screen.findByRole("table", { name: "attention as a table" });
  expect(within(table).getAllByRole("row").map((row) => row.textContent)).toEqual(["row012", "0012", "1345"]);

  fireEvent.keyDown(screen.getByRole("slider", { name: "Iteration of attention" }), { key: "ArrowLeft" });
  expect(await screen.findByText("Iteration 1 · 1 of 2")).toBeTruthy();
  await waitFor(() => expect(valuesAsked().at(-1)).toEqual(["attention", "1", "table"]));

  await choose("Recorded value", "layers");
  const layers = await screen.findByRole("table", { name: "layers as a table" });
  expect(within(layers).getAllByRole("row").map((row) => row.textContent)).toEqual(["rowlayernorm", "0fc10.5", "1fc21.5"]);
});

test("a picture is shown at the iteration slid to, with no choice of how it is drawn, and the ones beside it read ahead", async () => {
  const pictures = [10, 20, 500].map((iteration, at) => saved(at + 1, "plots/fit", iteration, { kind: "picture", path: `data/plots/fit/${iteration}.png`, shape: [6, 8] }));
  const { valuesAsked } = show(pictures, () => undefined, (asked) => json(value({
    quantity: "plots/fit", kind: "picture", iteration: Number(asked.get("iteration")), iterations: [10, 20, 500], shape: [6, 8], dtype: null,
    view: "picture", views: ["picture"], picture: { width: 8, height: 6, png: "" },
  })));
  fireEvent.click(await screen.findByRole("tab", { name: "Data (1)" }));
  expect(await screen.findByRole("figure", { name: "plots/fit" })).toBeTruthy();
  expect(screen.queryByRole("radiogroup", { name: "Drawn as" })).toBeNull();
  const iterationsAsked = () => [...new Set(valuesAsked().map(([, iteration]) => iteration))];
  await waitFor(() => expect(iterationsAsked()).toEqual(["500", "20"]));                  // none after the newest
  fireEvent.keyDown(screen.getByRole("slider", { name: "Iteration of plots/fit" }), { key: "ArrowLeft" });
  expect(await screen.findByText("Iteration 20 · 2 of 3")).toBeTruthy();
  await waitFor(() => expect(iterationsAsked()).toEqual(["500", "20", "10"]));
});

test("a leading axis a view does not draw is chosen with a slider, and a histogram's bins are asked for", async () => {
  const asked: URLSearchParams[] = [];
  show([saved(1, "attention", 1, { shape: [4, 2, 3] })], () => undefined, (query) => {
    asked.push(query);
    return query.get("view") === "histogram"
      ? json(value({ iterations: [1], iteration: 1, shape: [4, 2, 3], view: "histogram", histogram: { edges: [0, 1], counts: [24], nonfinite: 0 } }))
      : json(value({ iterations: [1], iteration: 1, shape: [4, 2, 3], at: [Number(query.get("at") ?? 0)], cells: CELLS }));
  });
  fireEvent.click(await screen.findByRole("tab", { name: "Data (1)" }));
  expect(await screen.findByText("axis 0: 0 of 4")).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("slider", { name: "Index of axis 0" }), { key: "ArrowRight" });
  expect(await screen.findByText("axis 0: 1 of 4")).toBeTruthy();
  expect(asked.at(-1)?.getAll("at")).toEqual(["1"]);
  fireEvent.click(screen.getByRole("radio", { name: "Histogram" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "Bins" }), { target: { value: "12" } });
  await waitFor(() => expect([asked.at(-1)?.get("view"), asked.at(-1)?.get("bins")]).toEqual(["histogram", "12"]));
});

test("a recorded value that cannot be read, or is too large to, says why", async () => {
  show([saved(1, "attention", 1)], () => undefined, () =>
    json({ code: "invalid", message: "data/attention/1.npy cannot be read: an array of complex128 is not presented", problems: [] }, 422));
  fireEvent.click(await screen.findByRole("tab", { name: "Data (1)" }));
  expect(await screen.findByText(/data\/attention\/1\.npy cannot be read: an array of complex128 is not presented/)).toBeTruthy();
  cleanup();

  show([saved(1, "attention", 1)], () => undefined, () =>
    json({ code: "too_large", message: "data/attention/1.npy is more than the 52428800 bytes read at once; fetch the mission to open it", problems: [] }, 413));
  fireEvent.click(await screen.findByRole("tab", { name: "Data (1)" }));
  expect(await screen.findByText(/fetch the mission to open it/)).toBeTruthy();
});

test("an experiment that recorded no data says how a session records some", async () => {
  show([], () => undefined);
  fireEvent.click(await screen.findByRole("tab", { name: "Data (0)" }));
  expect(await screen.findByText(/No data recorded/)).toBeTruthy();
});

test("a session's files are listed and each previewed as what it is", async () => {
  const { filesAsked } = show([], (path) => (path === "notes.txt" ? new Response("hello notes")
    : path.endsWith(".npy") ? npy("float32C") : new Response("bin!")));
  fireEvent.click(await screen.findByRole("tab", { name: "Files" }));
  const listed = await screen.findByRole("table", { name: "Session files" });
  expect(within(listed).getAllByRole("button", { pressed: false }).map((button) => button.textContent))
    .toEqual(["data/attention/1.npy", "notes.txt", "weights.bin"]);
  expect(screen.getByText(FILES.session_dir)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "notes.txt" }));
  const notes = await screen.findByRole("region", { name: "Preview of notes.txt" });
  expect(await within(notes).findByText("hello notes")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "data/attention/1.npy" }));
  expect(await screen.findByText("float32 [2 × 3]: draw it in the Data tab")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "weights.bin" }));
  const binary = await screen.findByRole("region", { name: "Preview of weights.bin" });
  expect(within(binary).getByText("no preview of this kind of file")).toBeTruthy();
  expect(filesAsked()).toEqual(["notes.txt", "data/attention/1.npy"]);   // not read until downloaded
});

const OTHER = "eval/probe/001";

/** The comparison page of A (`NAME`) and B (`OTHER`), each with its events and files. */
function compare(recorded: Record<string, unknown[]>, compared: (asked: URLSearchParams) => Response | undefined) {
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "1", api_version: 1, repository: "/r" });
    for (const experiment of [NAME, OTHER]) {
      const base = `/api/v1/missions/m/experiments/${experiment}`;
      if (url.pathname === `${base}/events`) return eventStream(message("events", "c", { events: recorded[experiment], reset: false }), message("end", "c", {}));
    }
    if (url.pathname === "/api/v1/presentation/experiment/values-compared") return compared(url.searchParams);
    return undefined;
  });
  const search = new URLSearchParams({ a: JSON.stringify({ mission: "m", experiment: NAME }), b: JSON.stringify({ mission: "m", experiment: OTHER }) });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/data-comparison?${search}`] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

const NOTHING = { a: null, b: null, difference: null, summary: null, table: null, scatter: null, notes: [] };

test("two experiments' recorded data are compared at an iteration both recorded, with what only one recorded said", async () => {
  const asked: URLSearchParams[] = [];
  compare({
    [NAME]: [saved(1, "attention", 1), saved(2, "attention", 2), saved(3, "loss_map", 1)],
    [OTHER]: [saved(1, "attention", 2), saved(2, "attention", 3), saved(3, "probe", 1)],
  }, (query) => {
    asked.push(query);
    const drawn = (label: string) => value({ quantity: label, views: ["line", "heatmap", "image", "histogram"], cells: CELLS });
    return json({ ...NOTHING, quantity: "attention", iteration: 2, iterations: [2], a: drawn("attention"), b: drawn("attention"),
      difference: drawn("attention"), summary: { elements: 6, differing: 5, nonfinite: 0, greatest: 4, mean: 1.83333 } });
  });
  expect(await screen.findByText("only A recorded loss_map; only B recorded probe")).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Iteration" })).toHaveProperty("value", "2");    // the one both recorded
  expect(await screen.findByLabelText("Difference")).toHaveProperty("textContent", "max |A − B| 4, mean 1.83333; 5 of 6 elements differ");
  for (const label of ["A as a heatmap", "B as a heatmap", "A − B as a heatmap"]) expect(screen.getByRole("figure", { name: label })).toBeTruthy();
  expect(screen.getByRole("link", { name: `m · ${OTHER}` }).getAttribute("href")).toBe(`/launches/m/experiments/${OTHER}`);
  expect([asked[0]?.get("experiment"), asked[0]?.get("other_experiment"), asked[0]?.get("quantity"), asked[0]?.get("iteration")]).toEqual(
    [NAME, OTHER, "attention", "2"]);
  fireEvent.click(screen.getByRole("radio", { name: "Histogram" }));
  await waitFor(() => expect(asked.at(-1)?.get("view")).toBe("histogram"));
});

test("two tables are compared matched row by row, and tensors of other shapes are not subtracted", async () => {
  const layers = (seq: number) => saved(seq, "layers", 1, { kind: "table", columns: ["layer", "norm"], shape: [2, 2] });
  compare({ [NAME]: [layers(1), saved(2, "attention", 1)], [OTHER]: [layers(1), saved(2, "attention", 1)] }, (query) =>
    query.get("quantity") === "layers"
      ? json({ ...NOTHING, quantity: "layers", iteration: 1, iterations: [1], table: {
        key_column: "layer", columns: [["norm", true]], total_rows: 2, only_a: [], only_b: [],
        rows: [["fc1", ["0.5"], [null], [null]], ["fc2", ["1.5"], ["1.0"], [0.5]]] } })
      : json({ ...NOTHING, quantity: "attention", iteration: 1, iterations: [1], a: value({ cells: CELLS }), b: value({ shape: [3], cells: CELLS }),
        notes: ["their shapes differ: no difference is drawn"] }));
  const table = await screen.findByRole("table", { name: "Tables compared" });
  expect(within(table).getAllByRole("row").map((row) => row.textContent)).toEqual([
    "layernorm Anorm Bnorm A − B", "fc10.5——", "fc21.51.00.5",
  ]);
  expect(screen.getByText(/Rows matched by/).textContent).toBe("Rows matched by layer");

  await choose("Recorded value", "attention");
  expect(await screen.findByText("Their shapes differ: no difference is drawn.")).toBeTruthy();
  expect(screen.queryByRole("figure", { name: /A − B/ })).toBeNull();
});

test("a scatter's points are coloured by a value recorded with one per point, a table's by a column, its coordinates chosen", async () => {
  const asked: URLSearchParams[] = [];
  show([saved(1, "latent", 1, { shape: [4, 2] }), saved(2, "classes", 1, { shape: [4] }), saved(3, "other", 1, { shape: [3] }),
    saved(4, "points", 1, { kind: "table", columns: ["loss", "acc", "depth"], shape: [4, 3] })], () => undefined, (query) => {
    asked.push(query);
    const columns = query.getAll("column");
    const scatter = { x_axis: columns[0] ?? "x", y_axis: columns[1] ?? "y", z_axis: columns[2] ?? null, x: [1, 2, 3, 4], y: [1, 2, 3, 4],
      z: columns[2] ? [1, 2, 3, 4] : null, colour_by: query.get("colour_by"), labels: null, label_order: [], shades: null, recorded: 4, paths: null };
    return query.get("quantity") === "points"
      ? json(value({ quantity: "points", kind: "table", iteration: 1, iterations: [1], shape: [4, 3], dtype: null, columns: ["loss", "acc", "depth"],
        view: "scatter", views: ["line", "histogram", "scatter", "table"], scatter: { ...scatter, x_axis: columns[0] ?? "loss", y_axis: columns[1] ?? "acc" } }))
      : json(value({ quantity: "latent", iteration: 1, iterations: [1], shape: [4, 2], view: "scatter", views: ["line", "heatmap", "histogram", "scatter", "table"], scatter }));
  });
  fireEvent.click(await screen.findByRole("tab", { name: "Data (4)" }));
  expect(await screen.findByRole("figure", { name: "latent as a scatter" })).toBeTruthy();
  const offered = await opened("Colour by");
  expect(within(offered).getAllByRole("option", { hidden: true }).map((option) => option.textContent)).toEqual(["classes"]);  // one value per point
  fireEvent.click(within(offered).getByRole("option", { name: "classes", hidden: true }));
  await waitFor(() => expect(asked.at(-1)?.get("colour_by")).toBe("classes"));
  expect(screen.queryByRole("combobox", { name: "x" })).toBeNull();
  await choose("Recorded value", "points");
  expect(await screen.findByRole("figure", { name: "points as a scatter" })).toBeTruthy();
  await choose("z (drawn in 3-D)", "depth");
  await waitFor(() => expect(asked.at(-1)?.getAll("column")).toEqual(["loss", "acc", "depth"]));
  await choose("Colour by", "loss");
  await waitFor(() => expect([asked.at(-1)?.get("colour_by"), asked.at(-1)?.getAll("column")]).toEqual(["loss", ["loss", "acc", "depth"]]));
});

test("two experiments' points are drawn in one figure, A's and B's apart, and not subtracted", async () => {
  const points = (x: number[]) => ({ x_axis: "x", y_axis: "y", z_axis: null, x, y: x, z: null, colour_by: null, labels: null, label_order: [],
    shades: null, recorded: x.length, paths: null });
  compare({ [NAME]: [saved(1, "latent", 1, { shape: [2, 2] })], [OTHER]: [saved(1, "latent", 1, { shape: [3, 2] })] }, () =>
    json({ ...NOTHING, quantity: "latent", iteration: 1, iterations: [1], a: value({ shape: [2, 2], view: "scatter", scatter: points([1, 2]) }),
      b: value({ shape: [3, 2], view: "scatter", scatter: points([3, 4, 5]) }) }));
  const figure = await screen.findByRole("figure", { name: "A and B" });
  expect(within(figure).getByRole("button", { name: "Join in order" })).toBeTruthy();
  expect(screen.queryByText("Their shapes differ: no difference is drawn.")).toBeNull();
  expect(screen.queryByRole("figure", { name: /A as a/ })).toBeNull();
});
