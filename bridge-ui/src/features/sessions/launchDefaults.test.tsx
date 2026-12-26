/** The launch dialog says what a launch runs with where nothing is chosen. */
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { json } from "../../api/testing";
import { readChoices } from "./launchChoices";
import { LaunchSession } from "./LaunchSession";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const DEFAULTS = { warnings: [], host: "box", host_from: "project", scheduler: "host", code_from: "commit", gpus: 1, walltime: null, cpus: 4, memory: null, gpu_pool: "all", refused: null };

/** What the dialog posted, by path. */
const posted: { path: string; body: unknown }[] = [];
beforeEach(() => { posted.length = 0; });

/** The launch check's answer to what was asked (null: not served). */
let checking: ((asked: { host: string | null; gpus: number | null }) => Response) | null = null;
beforeEach(() => { checking = null; });

/** The operations' own answers, by path (null, or undefined for a path: not served). */
let operations: ((path: string) => Response | undefined) | null = null;
beforeEach(() => { operations = null; });

async function open(answer: (host: string | null) => Response) {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
    const method = input instanceof Request ? input.method : init?.method ?? "GET";
    const own = operations?.(decodeURIComponent(url.pathname));
    if (method === "POST") {
      const text = input instanceof Request ? await input.clone().text() : String(init?.body ?? "");
      posted.push({ path: decodeURIComponent(url.pathname), body: text ? JSON.parse(text) : null });
      if (url.pathname === "/api/v1/session-edits/launch-check" && checking) return checking(JSON.parse(text));
      if (own) return own;
      // Only what was asked for matters here: the launch itself is not prepared.
      return json({ code: "failed", message: "not prepared in this test", problems: [] }, 400);
    }
    if (own) return own;
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/r" });
    if (url.pathname === "/api/v1/hosts") {
      return json({ warnings: [], items: ["box", "cluster"].map((name) => ({ name, transport: "ssh", scheduler: "host", problem: null })) });
    }
    return decodeURIComponent(url.pathname) === "/api/v1/launch-defaults/configs/a.yaml" ? answer(url.searchParams.get("host")) : json({});
  }) as typeof fetch;
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}>
          <LaunchSession edit={{ base_file: "configs/a.yaml", sources: [], overrides: [], includes: [] }} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  const launch = await screen.findByRole<HTMLButtonElement>("button", { name: "Launch" });
  await waitFor(() => expect(launch.disabled).toBe(false));
  fireEvent.click(launch);
  return within(await screen.findByRole("dialog", { name: "Launch with" }));
}

test("the values that apply are shown with who says them, and follow the host chosen", async () => {
  const dialog = await open((host) => json(host === "cluster"
    ? { ...DEFAULTS, host: "cluster", host_from: "chosen", code_from: "working_tree", gpus: null, gpu_pool: "[0, 1]" } : DEFAULTS));
  expect(await dialog.findByPlaceholderText("box")).toBeTruthy();
  expect(dialog.getAllByText("the project file's earlier quick_run_defaults").length > 0).toBeTruthy();
  expect((dialog.getByLabelText("GPUs") as HTMLInputElement).placeholder).toBe("1");
  expect(dialog.getByText("no limit")).toBeTruthy();
  expect(dialog.getByPlaceholderText("the commit")).toBeTruthy();
  expect(dialog.getByText("Also: 4 CPUs, memory no limit")).toBeTruthy();

  fireEvent.change(dialog.getByLabelText("GPUs"), { target: { value: "2" } });
  expect(await dialog.findByText("chosen here; otherwise 1")).toBeTruthy();
  fireEvent.click(dialog.getByLabelText("Host", { selector: "input" }));
  fireEvent.click(await screen.findByRole("option", { name: "cluster", hidden: true }));
  expect(await dialog.findByPlaceholderText("the working tree, as a snapshot")).toBeTruthy();
  expect((dialog.getByLabelText("GPUs") as HTMLInputElement).placeholder).toBe("the host's pool ([0, 1])");
});

test("a host that needs an allocation takes no session: a mission file is offered", async () => {
  const dialog = await open(() => json({ ...DEFAULTS, scheduler: "slurm", gpus: null, gpu_pool: null, refused: "write a mission file" }));
  expect(await dialog.findByText("write a mission file")).toBeTruthy();
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Preview" }).disabled).toBe(true);
});

test("values that cannot be known say why", async () => {
  const dialog = await open(() => json({ code: "failed", message: "no project file", problems: [] }, 400));
  expect(await dialog.findByText("no project file")).toBeTruthy();
  expect((dialog.getByLabelText("GPUs") as HTMLInputElement).placeholder).toBe("not known");
});

test("engine parameters are remembered with the other choices, and launched with", async () => {
  const withEngine = () => json({ ...DEFAULTS, engine_options: { "--heartbeat-timeout": 30, "--stop-sync-poll-interval": 1 } });
  let dialog = await open(withEngine);
  fireEvent.change(await dialog.findByLabelText("Heartbeat timeout"), { target: { value: "90" } });
  fireEvent.click(dialog.getByLabelText(/Remember these choices/));
  fireEvent.click(dialog.getByRole("button", { name: "Preview" }));
  await waitFor(() => expect(posted.some(({ body }) => JSON.stringify(body).includes("--heartbeat-timeout=90"))).toBe(true));
  cleanup();

  dialog = await open(withEngine);
  expect((await dialog.findByLabelText<HTMLInputElement>("Heartbeat timeout")).value).toBe("90");
  expect(dialog.getByLabelText<HTMLInputElement>("Stop sync poll interval").value).toBe("");
  // Forgotten once unchecked: the next dialog starts from the framework's values.
  fireEvent.click(dialog.getByLabelText(/Remember these choices/));
  fireEvent.click(dialog.getByRole("button", { name: "Preview" }));
  cleanup();
  dialog = await open(withEngine);
  expect((await dialog.findByLabelText<HTMLInputElement>("Heartbeat timeout")).value).toBe("");
});

test("a remembered engine value that is not a non-negative number is dropped", () => {
  localStorage.setItem("naavik.launchChoices.v1:/r", JSON.stringify({ engine: { "--heartbeat-timeout": -1, "--stop-sync-grace-period": 5, "x": 3, "--process_timeout_on_join": "9" } }));
  expect(readChoices("/r")?.engine).toEqual({ "--stop-sync-grace-period": 5 });
});

test("GPUs that do not fit the session's ddp are refused before Preview, as the launch would refuse them", async () => {
  checking = ({ gpus }) => json({ warnings: [], gpus_needed: 2,
    problems: gpus === 2 ? [] : [`ddp backend 'nccl' needs world_size == gpus >= 1; got world_size 2, gpus ${gpus ?? 1}`] });
  const dialog = await open(() => json(DEFAULTS));
  const proceed = () => dialog.getByRole<HTMLButtonElement>("button", { name: "Preview" });
  expect(await dialog.findByText(/got world_size 2, gpus 1/)).toBeTruthy();
  expect(dialog.getByText(/The session needs 2/)).toBeTruthy();
  expect(proceed().disabled).toBe(true);

  fireEvent.change(dialog.getByLabelText("GPUs"), { target: { value: "2" } });
  await waitFor(() => expect(proceed().disabled).toBe(false));
  expect(dialog.queryByText(/got world_size 2/)).toBeNull();
  // What was checked is the launch's edit, on the host and GPUs chosen.
  expect(posted.filter(({ path }) => path === "/api/v1/session-edits/launch-check").at(-1)?.body).toEqual({
    edit: { base_file: "configs/a.yaml", sources: [], overrides: [], includes: [] }, host: null, gpus: 2 });

  fireEvent.change(dialog.getByLabelText("GPUs"), { target: { value: "3" } });
  expect(await dialog.findByText(/got world_size 2, gpus 3/)).toBeTruthy();
  expect(proceed().disabled).toBe(true);
});

test("a session is launched from one box: what launching would do is shown there once previewed, and a choice changed since holds Launch back", async () => {
  const summary = { kind: "launch", mission: null, session_file: "configs/a.yaml", mission_file: null, host: "box",
    experiments: ["run/base/000"], would_do: ["start run/base/000 on box"], copies: [] };
  const started = { operation: "op-1", kind: "launch", mission: null, state: "running", summary, created: "2026-12-06T12:00:00Z",
    finished: null, cancel_requested: false, result: null, error: null, question: null };
  operations = (path) => (path === "/api/v1/operations/launch/prepare"
    ? json({ prepared: "p1", kind: "launch", mission: null, expires: "2026-12-06T12:10:00Z", warnings: [], summary })
    : path === "/api/v1/operations/launch" || path === "/api/v1/operations/op-1" ? json(started) : undefined);
  const prepared = () => posted.filter(({ path }) => path === "/api/v1/operations/launch/prepare");
  const dialog = await open(() => json(DEFAULTS));
  const launch = () => dialog.getByRole<HTMLButtonElement>("button", { name: "Launch" });

  // Nothing is prepared, and nothing can be launched, before it is previewed.
  expect(launch().disabled).toBe(true);
  const preview = dialog.getByRole<HTMLButtonElement>("button", { name: "Preview" });
  await waitFor(() => expect(preview.disabled).toBe(false));
  expect(prepared()).toHaveLength(0);
  fireEvent.click(preview);
  expect(await dialog.findByText("start run/base/000 on box")).toBeTruthy();
  await waitFor(() => expect(launch().disabled).toBe(false));
  expect(screen.getAllByRole("dialog")).toHaveLength(1);        // no second box to confirm in

  // A choice changed: what is shown is of the earlier ones, so it is held until previewed again.
  fireEvent.change(dialog.getByLabelText("Note"), { target: { value: "second try" } });
  expect(launch().disabled).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Preview again" }));
  await waitFor(() => expect(launch().disabled).toBe(false));
  expect(prepared().at(-1)!.body).toMatchObject({ note: "second try" });

  // Launch runs it as shown, and it is followed in the same box.
  fireEvent.click(launch());
  await waitFor(() => expect(posted.find(({ path }) => path === "/api/v1/operations/launch")?.body).toEqual({ prepared: "p1" }));
  expect(await dialog.findByText("Launch plan")).toBeTruthy();
  expect(dialog.queryByLabelText("Note")).toBeNull();
});

test("a check that cannot be made says so and refuses nothing", async () => {
  const dialog = await open(() => json(DEFAULTS));
  expect(await dialog.findByText(/could not be checked against the session/)).toBeTruthy();
  await waitFor(() => expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Preview" }).disabled).toBe(false));
});
