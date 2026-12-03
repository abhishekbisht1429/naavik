/** The launch dialog says what a launch runs with where nothing is chosen. */
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { json } from "../../api/testing";
import { LaunchSession } from "./LaunchSession";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const DEFAULTS = { warnings: [], host: "box", host_from: "project", scheduler: "host", code_from: "commit", gpus: 1, walltime: null, cpus: 4, memory: null, gpu_pool: "all", refused: null };

async function open(answer: (host: string | null) => Response) {
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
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
  expect((dialog.getByLabelText("Walltime") as HTMLInputElement).placeholder).toBe("no limit");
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
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Continue" }).disabled).toBe(true);
});

test("values that cannot be known say why", async () => {
  const dialog = await open(() => json({ code: "failed", message: "no project file", problems: [] }, 400));
  expect(await dialog.findByText("no project file")).toBeTruthy();
  expect((dialog.getByLabelText("GPUs") as HTMLInputElement).placeholder).toBe("not known");
});
