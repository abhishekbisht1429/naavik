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
    name: NAME, values: "", variant: null, state: "done", detail: "", attempt: 1, live: false, in_queue: false,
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

/** The experiment page with `recorded` events and `files` answered by `file`. */
function show(recorded: unknown[], file: (path: string) => Response | undefined) {
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "1", api_version: 1, repository: "/r" });
    if (url.pathname === "/api/v1/annotations") return json({ warnings: [], items: [] });
    if (url.pathname === BASE) return json(DETAIL);
    if (url.pathname === `${BASE}/events`) return eventStream(message("events", "c", { events: recorded, reset: false }), message("end", "c", {}));
    if (url.pathname === `${BASE}/files`) return json(FILES);
    if (url.pathname === `${BASE}/file`) return file(url.searchParams.get("path") ?? "");
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/missions/m/experiments/${NAME}`] }) });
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
  return { filesAsked };
}

const npy = (name: Parameters<typeof npyBytes>[0]) => new Response(npyBytes(name), { headers: { "content-type": "application/octet-stream" } });

async function choose(label: string, option: string) {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  fireEvent.click(await screen.findByRole("option", { name: option, hidden: true }));
}

test("recorded data opens at its newest iteration, drawn as its shape suggests, and is drawn again as chosen", async () => {
  const { filesAsked } = show(RECORDED, (path) => (path.endsWith(".npy") ? npy(path.includes("/2.") ? "float64F" : "float32C")
    : new Response("layer,norm\nfc1,0.5\nfc2,1.5\n")));
  fireEvent.click(await screen.findByRole("tab", { name: "Data (2)" }));
  expect(await screen.findByText("Iteration 2 (newest) · 2 of 2")).toBeTruthy();
  expect(await screen.findByRole("img", { name: "attention as a heatmap" })).toBeTruthy();
  expect(filesAsked()).toEqual(["data/attention/2.npy"]);
  expect(screen.getByText("data/attention/2.npy · float32 [2 × 3]")).toBeTruthy();

  fireEvent.click(screen.getByRole("radio", { name: "Table" }));
  const table = await screen.findByRole("table", { name: "attention as a table" });
  expect(within(table).getAllByRole("row").map((row) => row.textContent)).toEqual(["row012", "0012", "1345"]);

  fireEvent.keyDown(screen.getByRole("slider", { name: "Iteration" }), { key: "ArrowLeft" });
  expect(await screen.findByText("Iteration 1 · 1 of 2")).toBeTruthy();
  await waitFor(() => expect(filesAsked()).toEqual(["data/attention/2.npy", "data/attention/1.npy"]));

  await choose("Recorded value", "layers");
  const layers = await screen.findByRole("table", { name: "layers as a table" });
  expect(within(layers).getAllByRole("row").map((row) => row.textContent)).toEqual(["layernorm", "fc10.5", "fc21.5"]);
});

test("a data file that cannot be read, or is too large to, says why", async () => {
  show([saved(1, "attention", 1)], () => npy("bigEndian"));
  fireEvent.click(await screen.findByRole("tab", { name: "Data (1)" }));
  expect(await screen.findByText(/data\/attention\/1\.npy cannot be read: an \.npy array of >f4 is not read here/)).toBeTruthy();
  cleanup();

  show([saved(1, "attention", 1)], () => json({ code: "too_large", message: "data/attention/1.npy is more than the 52428800 bytes read at once; fetch the mission to open it", problems: [] }, 413));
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
function compare(recorded: Record<string, unknown[]>, file: (experiment: string, path: string) => Response | undefined) {
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "1", api_version: 1, repository: "/r" });
    for (const experiment of [NAME, OTHER]) {
      const base = `/api/v1/missions/m/experiments/${experiment}`;
      if (url.pathname === `${base}/events`) return eventStream(message("events", "c", { events: recorded[experiment], reset: false }), message("end", "c", {}));
      if (url.pathname === `${base}/file`) return file(experiment, url.searchParams.get("path") ?? "");
    }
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

test("two experiments' recorded data are compared at an iteration both recorded, with what only one recorded said", async () => {
  compare({
    [NAME]: [saved(1, "attention", 1), saved(2, "attention", 2), saved(3, "loss_map", 1)],
    [OTHER]: [saved(1, "attention", 2), saved(2, "attention", 3), saved(3, "probe", 1)],
  }, (experiment) => npy(experiment === NAME ? "float32C" : "float32Ones"));
  expect(await screen.findByText("only A recorded loss_map; only B recorded probe")).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Iteration" })).toHaveProperty("value", "2");    // the one both recorded
  expect(await screen.findByLabelText("Difference")).toHaveProperty("textContent", "max |A − B| 4, mean 1.83333; 5 of 6 elements differ");
  for (const label of ["A as a heatmap", "B as a heatmap", "A − B as a heatmap"]) expect(screen.getByRole("img", { name: label })).toBeTruthy();
  expect(screen.getByRole("link", { name: `m · ${OTHER}` }).getAttribute("href")).toBe(`/missions/m/experiments/${OTHER}`);
});

test("two tables are compared joined row by row, and arrays of other shapes are not subtracted", async () => {
  const layers = (seq: number) => saved(seq, "layers", 1, { kind: "table", columns: ["layer", "norm"], shape: [2, 2] });
  compare({ [NAME]: [layers(1), saved(2, "attention", 1)], [OTHER]: [layers(1), saved(2, "attention", 1)] }, (experiment, path) =>
    path.endsWith(".csv")
      ? new Response(experiment === NAME ? "layer,norm\nfc1,0.5\nfc2,1.5\n" : "layer,norm\nfc2,1.0\n")
      : npy(experiment === NAME ? "float32C" : "uint8"));
  const table = await screen.findByRole("table", { name: "Tables compared" });
  expect(within(table).getAllByRole("row").map((row) => row.textContent)).toEqual([
    "layernorm Anorm Bnorm A − B", "fc10.5——", "fc21.51.00.5",
  ]);
  expect(screen.getByText(/Rows matched by/).textContent).toBe("Rows matched by layer");

  await choose("Recorded value", "attention");
  expect(await screen.findByText("Their shapes differ: no difference is drawn.")).toBeTruthy();
  expect(screen.queryByRole("img", { name: /A − B/ })).toBeNull();
});
