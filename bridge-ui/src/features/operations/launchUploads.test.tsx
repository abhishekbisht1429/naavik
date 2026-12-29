/** Data copied from this machine at a launch: the dialog lists the copies
 * (read when the launch runs); the running launch shows how far reading
 * them is, and asks before uploading over the host's threshold. */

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
import { OperationAction } from "./OperationAction";

afterEach(cleanup);

const COPY = { name: "images", source: "/local/images", destination: "/remote/<content key>/local/images", bytes: null };

const LAUNCH_SUMMARY = {
  kind: "launch", mission: null, session_file: null, mission_file: "missions/train.yaml", host: "cluster",
  experiments: ["a"], would_do: ["on cluster"], copies: [COPY],
};

const QUESTION = {
  question_id: "q1", question: "confirm_uploads", text: "Upload 1 data source(s) to the host (over the threshold)?",
  choices: ["upload_and_launch", "do_not_upload"], default: "do_not_upload", timeout_seconds: 600,
  answer_by: "2026-12-06T12:10:00Z",
  details: {
    items: [{ name: "images", source: "/local/images", destination: "/remote/abc/local/images", bytes: 2048 }],
    known_bytes: 2048, limit_bytes: 1024, unknown_size: false, over_limit: true,
  },
};

function running(question: typeof QUESTION | null, state = "running"): Model<"OperationView"> {
  return {
    operation: "op-1", kind: "launch", mission: null, state, summary: LAUNCH_SUMMARY as never,
    created: "2026-12-06T12:00:00Z", finished: null, cancel_requested: false, result: null, error: null, question,
  };
}

function withProviders(fetcher: ReturnType<typeof fakeBridge>["fetcher"], children: React.ReactNode) {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return (
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("token", fetcher), token: "token", fetcher }}>
          {children}
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>
  );
}

test("the launch dialog lists the copies, read only when the launch runs", async () => {
  const bridge = fakeBridge((url) => {
    if (url.pathname.endsWith("/launch/prepare")) return json({
      prepared: "p1", kind: "launch", mission: null, expires: "2026-12-06T12:10:00Z", summary: LAUNCH_SUMMARY, warnings: [],
    });
    if (url.pathname.endsWith("/launch")) return json({ code: "prepared_gone", message: "expired", problems: [] }, 410);
    return undefined;
  });
  render(withProviders(bridge.fetcher,
    <OperationAction kind="launch" label="Launch" request={{ mission_file: "missions/train.yaml" }} />));
  fireEvent.click(screen.getByRole("button", { name: "Launch" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("Data copied from this machine")).toBeTruthy();
  expect(dialog.getByText(/\/local\/images → \/remote\/<content key>\/local\/images \(read when the launch runs\)/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(bridge.sent.find(({ url }) => url.pathname.endsWith("/launch"))?.body)
    .toEqual({ prepared: "p1" }));
});

function renderOperation(question: typeof QUESTION | null, events: ReturnType<typeof event>[] = [], state = "running") {
  let answered: unknown = null;
  const bridge = fakeBridge((url, sent) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/r" });
    if (url.pathname === "/api/v1/operations/op-1/answer") {
      answered = sent.body;
      return json(running(null));
    }
    if (url.pathname === "/api/v1/operations/op-1") return json(running(answered ? null : question, state));
    if (url.pathname === "/api/v1/operations/op-1/events") return eventStream(message("events", "e", { events, reset: false }));
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/operations/op-1"] }) });
  render(withProviders(bridge.fetcher, <RouterProvider router={router} />));
  return { answers: () => bridge.sent.filter(({ url }) => url.pathname === "/api/v1/operations/op-1/answer") };
}

test.each([
  { choice: "Upload and launch", answer: "upload_and_launch" },
  { choice: "Don't upload", answer: "do_not_upload" },
])("a launch asking before uploading shows the uploads and takes $choice", async ({ choice, answer }) => {
  const { answers } = renderOperation(QUESTION);
  const asks = within(await screen.findByLabelText("It asks"));
  expect(asks.getByText(QUESTION.text)).toBeTruthy();
  expect(within(asks.getByRole("table", { name: "Pending uploads" })).getByText("2.0 KiB")).toBeTruthy();
  expect(asks.getByText(/This host’s confirmation threshold is 1\.0 KiB\. The pending uploads exceed that threshold\./))
    .toBeTruthy();
  expect(asks.getByText(/it takes “Don't upload”/)).toBeTruthy();
  fireEvent.click(asks.getByRole("button", { name: choice }));
  await waitFor(() => expect(answers().map(({ body }) => body)).toEqual([{ question_id: "q1", answer }]));
  await waitFor(() => expect(screen.queryByLabelText("It asks")).toBeNull());
});

test("reading a copy shows how far it is, and its latest amount only", async () => {
  const amount = (seq: number, done: number, finished = false) => event("operation.amount_done", seq, {
    activity: "check_upload_source", target: "/local/images", done, total: 400, unit: "files",
    bytes_done: 1024 * done, elapsed_seconds: seq, finished, details: { newly_hashed: 10 },
  });
  renderOperation(null, [amount(1, 100), amount(2, 200)]);
  const far = within(await screen.findByLabelText("How far it is"));
  const bar = far.getByRole("progressbar");
  expect(bar.getAttribute("aria-valuenow")).toBe("50");
  expect(far.getByText("Checking /local/images: 200 / 400 files, 200 KiB (10 read, the rest unchanged since the last check)"))
    .toBeTruthy();
  expect(far.queryByText(/100 \/ 400/)).toBeNull();
});

test("an upload shows how much of the data source is on the host, and its time left", async () => {
  const GIB = 1024 ** 3;
  renderOperation(null, [event("operation.amount_done", 1, {
    activity: "upload", target: "/remote/abc/local/images", done: 66 * GIB, total: 155 * GIB, unit: "bytes",
    bytes_done: 66 * GIB, elapsed_seconds: 30, finished: false,
    details: { bytes_per_second: 2.5 * 1024 ** 2, seconds_left: 3 * 3600 + 5 * 60 + 9 },
  })]);
  const far = within(await screen.findByLabelText("How far it is"));
  expect(Number(far.getByRole("progressbar").getAttribute("aria-valuenow"))).toBeCloseTo((100 * 66) / 155, 5);
  expect(far.getByText("Uploading to /remote/abc/local/images: 66 GiB of 155 GiB in place, 2.5 MiB/s, about 3:05:09 left"))
    .toBeTruthy();
});

const upload = (seq: number, done: number, { finished = false, checking = false } = {}) =>
  event("operation.amount_done", seq, {
    activity: "upload", target: "/remote/images", done, total: 4096, unit: "bytes", bytes_done: done,
    elapsed_seconds: seq, finished, details: checking ? { checking: true } : {},
  });

test("an upload checking what the host has says so, not 0 B", async () => {
  renderOperation(null, [upload(1, 0, { checking: true })]);
  const far = within(await screen.findByLabelText("How far it is"));
  expect(far.getByText("Uploading to /remote/images: checking which files are there already (4.0 KiB)")).toBeTruthy();
  expect(far.queryByText(/0 B/)).toBeNull();
});

test("a finished upload's bar says it is done", async () => {
  renderOperation(null, [upload(1, 1024), upload(2, 4096, { finished: true })], "succeeded");
  const far = within(await screen.findByLabelText("How far it is"));
  expect(far.getByText("Uploaded to /remote/images: 4.0 KiB of 4.0 KiB in place")).toBeTruthy();
  expect(far.getByLabelText("done")).toBeTruthy();
  expect(far.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
});

test.each([
  { state: "failed", mark: "failed" },
  { state: "cancelled", mark: "stopped" },
])("an upload its launch ended ($state) before it finished says so", async ({ state, mark }) => {
  renderOperation(null, [upload(1, 1024)], state);
  const far = within(await screen.findByLabelText("How far it is"));
  expect(await far.findByLabelText(mark)).toBeTruthy();
  expect(far.queryByLabelText("done")).toBeNull();
  expect(far.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");     // how far it got
});

test("an upload still running has no end mark", async () => {
  renderOperation(null, [upload(1, 1024)]);
  const far = within(await screen.findByLabelText("How far it is"));
  expect(far.queryByLabelText(/^(done|failed|stopped)$/)).toBeNull();
});

const CHECKPOINT_COPY = {
  name: "short/base/000 at iteration 2000 of arch-1", source: "/repo/hpc-results/arch-1/tasks/short/base/000/checkpoints/2000",
  destination: "/remote/checkpoint-copies/<content key>/arch-1/tasks/short/base/000/checkpoints/2000", bytes: null,
  copied_from: {
    host: "bigred", on_this_machine: false, fetch_only: false,
    checkpoint: "/scratch/arch-1/tasks/short/base/000/checkpoints/2000",
  },
};

test("the launch dialog says which checkpoints it copies to the host, and from where", async () => {
  const summary = { ...LAUNCH_SUMMARY, copies: [CHECKPOINT_COPY] };
  const bridge = fakeBridge((url) => {
    if (url.pathname.endsWith("/launch/prepare")) return json({
      prepared: "p1", kind: "launch", mission: null, expires: "2026-12-06T12:10:00Z", summary, warnings: [],
    });
    return undefined;
  });
  render(withProviders(bridge.fetcher,
    <OperationAction kind="launch" label="Launch" request={{ mission_file: "missions/eval.yaml" }} />));
  fireEvent.click(screen.getByRole("button", { name: "Launch" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("Checkpoints copied to the host")).toBeTruthy();
  expect(dialog.queryByText("Data copied from this machine")).toBeNull();
  expect(dialog.getByText(
    "Copy checkpoint short/base/000 at iteration 2000 of arch-1 from host bigred, through " +
    "/repo/hpc-results/arch-1/tasks/short/base/000/checkpoints/2000, → " +
    "/remote/checkpoint-copies/<content key>/arch-1/tasks/short/base/000/checkpoints/2000 " +
    "(when the launch runs, unless the host has it)",
  )).toBeTruthy();
});

test("a launch asking before copying checkpoints names them and the host they come from", async () => {
  const question = {
    ...QUESTION, text: "Upload 1 checkpoint copy to the host (over the host's confirm_uploads_over)?",
    details: { ...QUESTION.details, items: [{ ...CHECKPOINT_COPY, destination: "/remote/abc/arch-1/2000", bytes: 2048 }] },
  };
  renderOperation(question);
  const table = within(await screen.findByRole("table", { name: "Pending uploads" }));
  expect(table.getByText("checkpoint short/base/000 at iteration 2000 of arch-1")).toBeTruthy();
  expect(table.getByText(/host bigred →/)).toBeTruthy();
});

test("a checkpoint fetched before it is copied on shows how much of it is here", async () => {
  const MIB = 1024 ** 2;
  renderOperation(null, [event("operation.amount_done", 1, {
    activity: "download", target: "/repo/hpc-results/arch-1", done: 30 * MIB, total: 120 * MIB, unit: "bytes",
    bytes_done: 30 * MIB, elapsed_seconds: 3, finished: false, details: { bytes_per_second: 10 * MIB, seconds_left: 9 },
  })]);
  const far = within(await screen.findByLabelText("How far it is"));
  expect(far.getByText("Fetching into /repo/hpc-results/arch-1: 30 MiB of 120 MiB in place, 10 MiB/s, about 0:00:09 left"))
    .toBeTruthy();
});

test("a launch on this machine says it fetches the checkpoint into the training's fetched copy", async () => {
  const fetched = "/repo/hpc-results/arch-1/tasks/short/base/000/checkpoints/2000";
  const copy = { ...CHECKPOINT_COPY, destination: fetched, copied_from: { ...CHECKPOINT_COPY.copied_from, fetch_only: true } };
  const bridge = fakeBridge((url) => {
    if (url.pathname.endsWith("/launch/prepare")) return json({
      prepared: "p1", kind: "launch", mission: null, expires: "2026-12-06T12:10:00Z",
      summary: { ...LAUNCH_SUMMARY, host: "workstation", copies: [copy] }, warnings: [],
    });
    return undefined;
  });
  render(withProviders(bridge.fetcher,
    <OperationAction kind="launch" label="Launch" request={{ mission_file: "missions/eval.yaml" }} />));
  fireEvent.click(screen.getByRole("button", { name: "Launch" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(
    `Fetch checkpoint short/base/000 at iteration 2000 of arch-1 from host bigred into ${fetched} (when the launch runs)`,
  )).toBeTruthy();
});
