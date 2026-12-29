/** Actions done from the control room against a fake bridge: prepared,
 * shown, confirmed, followed; refused, expired, cancelled; listed. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { event, eventStream, fakeBridge, json, message, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { HOST_SLOW_MS } from "../launches/LaunchPage";
import { summaryLines } from "./describe";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const NO_OPERATIONS = { items: [], next_cursor: null };

const STATUS = {
  mission: {
    mission: "sweep-1", created: "2026-11-27T10:00:00Z", host: { transport: "ssh", name: "cluster" },
    batch_dir: "/scratch/sweep-1", description: null, experiment_count: 1, status: "failed", error: null,
    origin: "local", submitted_from: null, now: null, problem: null, attempts: [],
  },
  host: { transport: "ssh", name: "cluster" },
  problem: null,
  warnings: [],
  experiments: [],
  steps: [],
};

const RESUME_SUMMARY = {
  kind: "resume", mission: "sweep-1", attempt: 2, chosen: [], skipped: [],
  would_do: ["attempt 2", "probes/frozen/001 from its config (restarted)"],
};

function prepared(summary: unknown) {
  return { prepared: "p1", kind: "resume", mission: "sweep-1", expires: "2026-11-27T10:10:00Z", summary, warnings: [] };
}

function record(overrides: Partial<Model<"OperationView">> = {}): Model<"OperationView"> {
  return {
    operation: "op-1", kind: "resume", mission: "sweep-1", state: "running", summary: RESUME_SUMMARY as never,
    created: "2026-11-27T10:00:00Z", finished: null, cancel_requested: false, result: null, error: null, question: null,
    ...overrides,
  };
}

type Answer = (url: URL, sent: Sent) => Response | Promise<Response> | undefined;

/** A followed stream: its events, then open until the test ends (a closed
 * one is reopened after its cursor, which the fake bridge does not read). */
function followed(...pieces: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const piece of pieces) controller.enqueue(encoder.encode(piece));
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function renderAt(path: string, answer: Answer, status: unknown = STATUS) {
  const bridge = fakeBridge((url, sent) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === "/api/v1/missions/sweep-1") return json(status);
    if (url.pathname === "/api/v1/missions/sweep-1/events") return eventStream(message("events", "c", { events: [], reset: false }));
    return answer(url, sent) ?? (url.pathname === "/api/v1/operations" ? json(NO_OPERATIONS) : undefined);
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { router, sent: bridge.sent };
}

const posted = (sent: ReturnType<typeof renderAt>["sent"], path: string) =>
  sent.filter((request) => request.method === "POST" && request.url.pathname === path);

test("an action is shown before it is done, then followed to its end", async () => {
  let state = "running";
  const { sent } = renderAt("/launches/sweep-1", (url) => {
    if (url.pathname === "/api/v1/operations/resume/prepare") return json(prepared(RESUME_SUMMARY));
    if (url.pathname === "/api/v1/operations/resume") return json(record(), 202);
    if (url.pathname === "/api/v1/operations/op-1") {
      const now = state;
      state = "succeeded";
      return json(record(now === "running" ? {} : { state: "succeeded", finished: "2026-11-27T10:01:00Z", result: { kind: "resume", attempt: 2, experiments: ["probes/frozen/001"] } }));
    }
    if (url.pathname === "/api/v1/operations/op-1/events") {
      return followed(
        message("events", "e1", {
          events: [event("operation.progress", 1, { text: "submitting" }), event("operation.finished", 2, { state: "succeeded" })],
          reset: false,
        }),
      );
    }
    return undefined;
  });
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const dialog = await screen.findByRole("dialog");
  const wouldDo = within(dialog).getByRole("list", { name: "What it would do" });
  expect(within(wouldDo).getByText("probes/frozen/001 from its config (restarted)")).toBeTruthy();
  expect(posted(sent, "/api/v1/operations/resume/prepare")[0]?.body).toEqual({ mission: "sweep-1" });
  expect(posted(sent, "/api/v1/operations/resume")).toHaveLength(0);

  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  expect(await screen.findByText("submitting")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Operation plan" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Operation log" })).toBeTruthy();
  expect(posted(sent, "/api/v1/operations/resume")[0]?.body).toEqual({ prepared: "p1" });
  expect(await screen.findByText("attempt 2: 1 experiments resubmitted", {}, { timeout: 3000 })).toBeTruthy();
  expect(screen.getByText("finished: succeeded")).toBeTruthy();
});

test("an action the bridge refuses says why, and nothing is confirmed", async () => {
  const { sent } = renderAt("/launches/sweep-1", (url) =>
    url.pathname === "/api/v1/operations/cancel/prepare"
      ? json({ code: "mission_locked", message: "another action holds sweep-1", problems: [] }, 409)
      : undefined,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Cancel all" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("another action holds sweep-1")).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: "Confirm" })).toBeNull();
  expect(posted(sent, "/api/v1/operations/cancel")).toHaveLength(0);
});

test("an action with nothing to do cannot be confirmed", async () => {
  renderAt("/launches/sweep-1", (url) =>
    url.pathname === "/api/v1/operations/resume/prepare" ? json(prepared({ ...RESUME_SUMMARY, would_do: [] })) : undefined,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Nothing to do.")).toBeTruthy();
  expect((within(dialog).getByRole("button", { name: "Confirm" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a confirmation that came too late is prepared again", async () => {
  let prepares = 0;
  renderAt("/launches/sweep-1", (url) => {
    if (url.pathname === "/api/v1/operations/resume/prepare") {
      prepares += 1;
      return json(prepared(RESUME_SUMMARY));
    }
    if (url.pathname === "/api/v1/operations/resume") {
      return json({ code: "prepared_gone", message: "no prepared resume 'p1': it expired", problems: [] }, 410);
    }
    return undefined;
  });
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  expect(await within(dialog).findByText("no prepared resume 'p1': it expired")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Prepare again" }));
  await waitFor(() => expect(prepares).toBe(2));
  expect(await within(dialog).findByRole("button", { name: "Confirm" })).toBeTruthy();
});

test("a running operation can be cancelled from its page, and says it was asked", async () => {
  let asked = false;
  const { sent } = renderAt("/operations/op-1", (url) => {
    if (url.pathname === "/api/v1/operations/op-1/cancel") {
      asked = true;
      return json(record({ cancel_requested: true }));
    }
    if (url.pathname === "/api/v1/operations/op-1") return json(record({ cancel_requested: asked }));
    if (url.pathname === "/api/v1/operations/op-1/events") return eventStream(message("events", "e", { events: [], reset: false }));
    return undefined;
  });
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(await screen.findByRole("button", { name: "Cancel asked: stopping at its next step" })).toBeTruthy();
  expect(posted(sent, "/api/v1/operations/op-1/cancel")).toHaveLength(1);
});

test("an operation that failed says why", async () => {
  renderAt("/operations/op-1", (url) => {
    if (url.pathname === "/api/v1/operations/op-1") {
      return json(record({
        state: "failed", finished: "2026-11-27T10:01:00Z",
        error: { code: "plan_changed", message: "sweep-1 changed since this was prepared", problems: [] },
      }));
    }
    if (url.pathname === "/api/v1/operations/op-1/events") return eventStream(message("events", "e", { events: [], reset: false }));
    return undefined;
  });
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("It failed")).toBeTruthy();
  expect(within(alert).getByText("sweep-1 changed since this was prepared")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
});

test("the operations are listed, each linked to its page and its mission", async () => {
  renderAt("/operations", (url) =>
    url.pathname === "/api/v1/operations"
      ? json({ items: [record(), record({ operation: "op-2", kind: "sync", mission: null, summary: { kind: "sync", mission: null, hosts: ["a"] } })], next_cursor: null })
      : undefined,
  );
  const table = await screen.findByRole("table", { name: "Action history" });
  expect(within(table).getByRole("link", { name: "op-1" }).getAttribute("href")).toBe("/operations/op-1");
  expect(within(table).getByRole("link", { name: "sweep-1" }).getAttribute("href")).toBe("/launches/sweep-1");
  expect(within(table).getByText("sync")).toBeTruthy();
});

test("an operation opens where what it acted on is followed, from its page and from the list", async () => {
  const done = record({
    state: "succeeded",
    finished: "2026-11-27T10:01:00Z",
    result: { kind: "resume", attempt: 2, experiments: ["probes/frozen/001"] },
  });
  renderAt("/operations/op-1", (url) =>
    url.pathname === "/api/v1/operations/op-1"
      ? json(done)
      : url.pathname === "/api/v1/operations/op-1/events"
        ? followed(message("events", "e1", { events: [], reset: false }))
        : undefined,
  );
  const follow = await screen.findByLabelText("Follow it");
  expect(
    within(follow)
      .getByRole("link", { name: "Open experiment probes/frozen/001" })
      .getAttribute("href"),
  ).toBe("/launches/sweep-1/experiments/probes/frozen/001");
  expect(
    within(follow)
      .getByRole("link", { name: "Open launch" })
      .getAttribute("href"),
  ).toBe("/launches/sweep-1");
  cleanup();

  renderAt("/operations", (url) =>
    url.pathname === "/api/v1/operations"
      ? json({
          items: [
            done,
            record({
              operation: "op-2",
              kind: "sync",
              mission: null,
              state: "succeeded",
              summary: { kind: "sync", mission: null, hosts: ["a"] },
              result: { kind: "sync", hosts: [] },
            }),
          ],
          next_cursor: null,
        })
      : undefined,
  );
  const table = await screen.findByRole("table", { name: "Action history" });
  expect(
    within(table)
      .getByRole("link", { name: "Open experiment probes/frozen/001" })
      .getAttribute("href"),
  ).toBe("/launches/sweep-1/experiments/probes/frozen/001");
  expect(within(table).queryByRole("link", { name: "Open run records" })).toBeNull();
});

test("a mission's page lists its own operations", async () => {
  renderAt("/launches/sweep-1", (url) =>
    url.pathname === "/api/v1/operations" && url.searchParams.get("mission") === "sweep-1"
      ? json({ items: [record()], next_cursor: null })
      : undefined,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Action history", expanded: false }));
  const table = await screen.findByRole("table", { name: "Action history" });
  expect(within(table).getByRole("link", { name: "op-1" })).toBeTruthy();
});

test("resume or restart asks to run again those without a checkpoint", async () => {
  const { sent } = renderAt("/launches/sweep-1", (url) =>
    url.pathname === "/api/v1/operations/resume/prepare" ? json(prepared(RESUME_SUMMARY)) : undefined,
  );
  fireEvent.click(await screen.findByText("More actions", { selector: "summary" }));
  fireEvent.click(await screen.findByRole("button", { name: "Resume or restart" }));
  await screen.findByRole("dialog");
  expect(posted(sent, "/api/v1/operations/resume/prepare")[0]?.body).toEqual({ mission: "sweep-1", restart: true });
});

function withExperimentsIn(...states: string[]) {
  return {
    ...STATUS,
    experiments: states.map((state, index) => ({
      name: `run/${index}`, values: "", variant: null, settings: [], state, detail: "", attempt: 1, live: false, in_queue: false,
      waiting: null, config_file: null, blocked_by: null, log: null, waiting_for: null, location: null,
    })),
  };
}

test("a cancelled mission can be resumed: its jobs may still be ending, and resume decides when asked", async () => {
  renderAt("/launches/sweep-1", () => undefined, withExperimentsIn("cancelled", "done"));
  fireEvent.click(await screen.findByText("More actions", { selector: "summary" }));
  expect((await screen.findByRole("button", { name: "Resume" }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole("button", { name: "Resume or restart" }) as HTMLButtonElement).disabled).toBe(false);
});

test("a mission whose experiments all finished has nothing to resume", async () => {
  renderAt("/launches/sweep-1", () => undefined, withExperimentsIn("done", "failed"));
  fireEvent.click(await screen.findByText("More actions", { selector: "summary" }));
  expect((await screen.findByRole("button", { name: "Resume" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Resume or restart" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a mission launched from here shows its launch as it goes: how far, what it asks, Cancel, its log", async () => {
  const launch = record({
    kind: "launch", mission: "sweep-1",
    question: {
      question_id: "q1", question: "confirm_uploads", text: "Upload 1 data source(s) to the host?",
      choices: ["upload_and_launch", "do_not_upload"], default: "do_not_upload", timeout_seconds: 600,
      answer_by: "2026-11-27T10:10:00Z",
      details: { items: [], known_bytes: 0, limit_bytes: 1, unknown_size: false, over_limit: true },
    },
  });
  renderAt("/launches/sweep-1", (url) => {
    if (url.pathname === "/api/v1/operations" && url.searchParams.get("mission") === "sweep-1") {
      return json({ items: [launch], next_cursor: null });
    }
    if (url.pathname === "/api/v1/operations/op-1") return json(launch);
    if (url.pathname === "/api/v1/operations/op-1/events") return eventStream(message("events", "e", { events: [
      event("operation.progress", 1, { text: "uploading data source 'imagenet'" }),
      event("operation.amount_done", 2, {
        activity: "upload", target: "/remote/imagenet", done: 1024, total: 4096, unit: "bytes",
        bytes_done: 1024, elapsed_seconds: 5, finished: false, details: {},
      }),
    ], reset: false }));
    return undefined;
  });
  await screen.findByRole("button", { name: "Resume" });                 // the page as the host says it is
  const launchSection = within(screen.getByRole("region", { name: /Launch/ }));
  expect(await launchSection.findByLabelText("It asks")).toBeTruthy();
  expect(await launchSection.findByText("Uploading to /remote/imagenet: 1.0 KiB of 4.0 KiB in place")).toBeTruthy();
  expect(launchSection.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
  expect(launchSection.getByText("uploading data source 'imagenet'")).toBeTruthy();
  expect(launchSection.getByRole("button", { name: "Cancel" })).toBeTruthy();
  fireEvent.click(launchSection.getByRole("button", { name: "Hide launch log" }));
  expect(launchSection.queryByText("uploading data source 'imagenet'")).toBeNull();
  expect(launchSection.getByRole("progressbar")).toBeTruthy();          // how far it is stays in view
});

const UPLOADING = [
  event("operation.progress", 1, { text: "uploading data source 'imagenet'" }),
  event("operation.amount_done", 2, {
    activity: "upload", target: "/remote/imagenet", done: 1024, total: 4096, unit: "bytes",
    bytes_done: 1024, elapsed_seconds: 5, finished: false, details: {},
  }),
];

test("a launch's own page sends to its mission for its log, and keeps its plan", async () => {
  const launch = record({ kind: "launch" });
  renderAt("/operations/op-1", (url) => {
    if (url.pathname === "/api/v1/operations/op-1") return json(launch);
    if (url.pathname === "/api/v1/operations/op-1/events") return eventStream(message("events", "e", { events: UPLOADING, reset: false }));
    return undefined;
  });
  const follow = within(await screen.findByLabelText("Follow it"));
  expect(follow.getByRole("link", { name: "Open launch" }).getAttribute("href")).toBe("/launches/sweep-1");
  expect(screen.getByText("Launch plan")).toBeTruthy();
  expect(screen.getByText(summaryLines(launch.summary)[0]!)).toBeTruthy();
  expect(screen.queryByText("Launch log")).toBeNull();
  expect(screen.queryByLabelText("How far it is")).toBeNull();
  expect(screen.queryByText("uploading data source 'imagenet'")).toBeNull();
});

test("a launch's own page still shows what it asks, so it is never left to time out unseen", async () => {
  const launch = record({
    kind: "launch",
    question: {
      question_id: "q1", question: "confirm_uploads", text: "Upload 1 data source(s) to the host?",
      choices: ["upload_and_launch", "do_not_upload"], default: "do_not_upload", timeout_seconds: 600,
      answer_by: "2026-11-27T10:10:00Z",
      details: { items: [], known_bytes: 0, limit_bytes: 1, unknown_size: false, over_limit: true },
    },
  });
  renderAt("/operations/op-1", (url) => (url.pathname === "/api/v1/operations/op-1" ? json(launch) : undefined));
  expect(await screen.findByLabelText("It asks")).toBeTruthy();
});

test("a launch not yet with its mission shows its log on its own page", async () => {
  renderAt("/operations/op-1", (url) => {
    if (url.pathname === "/api/v1/operations/op-1") return json(record({ kind: "launch", mission: null }));
    if (url.pathname === "/api/v1/operations/op-1/events") return eventStream(message("events", "e", { events: UPLOADING, reset: false }));
    return undefined;
  });
  expect(await screen.findByText("uploading data source 'imagenet'")).toBeTruthy();
  expect(screen.getByLabelText("How far it is")).toBeTruthy();
});

test("a mission's page shows its launch's plan on asking", async () => {
  const launch = record({ kind: "launch", state: "succeeded" });
  renderAt("/launches/sweep-1", (url) => {
    if (url.pathname === "/api/v1/operations" && url.searchParams.get("mission") === "sweep-1") {
      return json({ items: [launch], next_cursor: null });
    }
    if (url.pathname === "/api/v1/operations/op-1") return json(launch);
    return undefined;
  });
  await screen.findByRole("button", { name: "Resume" });                 // the page as the host says it is
  const launchSection = within(screen.getByRole("region", { name: /Launch/ }));
  const line = summaryLines(launch.summary)[0]!;
  fireEvent.click(await launchSection.findByRole("button", { name: "Show launch plan" }));
  expect(launchSection.getByText(line)).toBeTruthy();
  fireEvent.click(launchSection.getByRole("button", { name: "Hide launch plan" }));
  expect(launchSection.queryByText(line)).toBeNull();
});

test.each([
  { host: "is slow to answer", status: () => new Promise<Response>(() => {}) },
  { host: "cannot be read", status: () => json({ code: "host_unreachable", message: "ssh: timed out", problems: [] }, 502) },
])("a mission's launch shows while its host $host", async ({ status }) => {
  const launch = record({ kind: "launch", mission: "busy-1" });
  renderAt("/launches/busy-1", (url) => {
    if (url.pathname === "/api/v1/missions/busy-1") return status();
    if (url.pathname === "/api/v1/missions/busy-1/events") return eventStream(message("events", "c", { events: [], reset: false }));
    if (url.pathname === "/api/v1/operations" && url.searchParams.get("mission") === "busy-1") {
      return json({ items: [launch], next_cursor: null });
    }
    if (url.pathname === "/api/v1/operations/op-1") return json(launch);
    if (url.pathname === "/api/v1/operations/op-1/events") return eventStream(message("events", "e", { events: UPLOADING, reset: false }));
    return undefined;
  });
  const launchSection = within(await screen.findByRole("region", { name: /Launch/ }, { timeout: HOST_SLOW_MS + 2000 }));
  expect(await launchSection.findByText("uploading data source 'imagenet'")).toBeTruthy();
  expect(launchSection.getByLabelText("How far it is")).toBeTruthy();
  expect(launchSection.getByRole("button", { name: "Cancel" })).toBeTruthy();
  expect(screen.getByText("Launch: busy-1")).toBeTruthy();
});

test("some of a launch's active experiments are cancelled: only those ticked, from the active ones", async () => {
  const row = (name: string, state: string, in_queue: boolean) => ({
    name, values: "", variant: null, settings: [], state, detail: "", attempt: 1, live: in_queue, in_queue,
    waiting: null, config_file: null, blocked_by: null, log: null, waiting_for: null, location: null,
  });
  const status = { ...STATUS, mission: { ...STATUS.mission, status: "submitted" }, experiments: [
    row("job_0/lr/000", "running", true), row("job_0/lr/001", "queued", true), row("job_0/lr/002", "done", false),
  ] };
  const { sent } = renderAt("/launches/sweep-1", () => undefined, status);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel some…" }));
  const picker = await screen.findByRole("dialog", { name: "Cancel some experiments" });
  const offered = within(picker).getAllByRole("checkbox").map((box) => box.getAttribute("value"));
  expect(offered).toEqual(["job_0/lr/000", "job_0/lr/001"]);                                   // the ended one is not offered
  expect((within(picker).getByRole("button", { name: "Cancel ticked experiments" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(picker).getByRole("checkbox", { name: /job_0\/lr\/001/ }));
  fireEvent.click(within(picker).getByRole("button", { name: "Cancel 1 experiment" }));
  await waitFor(() => expect(posted(sent, "/api/v1/operations/cancel/prepare")[0]?.body)
    .toEqual({ mission: "sweep-1", experiments: ["job_0/lr/001"] }));
});

test("nothing active: Cancel some is not offered", async () => {
  renderAt("/launches/sweep-1", () => undefined);
  expect((await screen.findByRole("button", { name: "Cancel some…" }) as HTMLButtonElement).disabled).toBe(true);
});

test("the launch's resume names the experiments shown stopped, so one cancelled by itself runs again too", async () => {
  const { sent } = renderAt(
    "/launches/sweep-1",
    (url) => (url.pathname === "/api/v1/operations/resume/prepare" ? json(prepared(RESUME_SUMMARY)) : undefined),
    withExperimentsIn("cancelled", "done", "interrupted", "failed"),
  );
  fireEvent.click(await screen.findByText("More actions", { selector: "summary" }));
  fireEvent.click(await screen.findByRole("button", { name: "Resume or restart" }));
  await screen.findByRole("dialog");
  expect(posted(sent, "/api/v1/operations/resume/prepare")[0]?.body).toEqual({
    mission: "sweep-1", experiments: ["run/0", "run/2"], restart: true,
  });
});
