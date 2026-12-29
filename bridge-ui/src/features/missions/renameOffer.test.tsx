/** A saved mission whose file keeps another name than the mission's (its earlier name, or its base session's, as a
 * draft from a session is saved) is offered a rename of its file to the mission's name, till declined. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import type { Mission } from "./draft";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const BASE = "configs/main_config.yaml";

function mission(name: string): Mission {
  return { format_version: 1, name, project_file: "naavik-project.yaml", base: { config_file: BASE },
    jobs: { run: { recipes: [{ name: "base", overrides: [] }] } } };
}

/** The builder on the saved file at `path` holding `held`; the bridge saves and renames as asked. */
function openBuilder(path: string, held: Mission) {
  let sha = 0;
  const bridge = fakeBridge((url: URL, sent: Sent) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === `/api/v1/mission-files/${path}`) return json({ path, sha256: "s0", text: "", mission: held });
    if (url.pathname === "/api/v1/mission-files/preview") return json({ warnings: [], experiments: [], problems: [] });
    if (url.pathname === "/api/v1/mission-files" && sent.method === "POST") {
      sha += 1;
      return json({ path: (sent.body as { path: string }).path, sha256: `s${sha}` }, 201);
    }
    if (url.pathname === "/api/v1/file-renames/plan") {
      const { name } = sent.body as { name: string };
      const destination = `${path.slice(0, path.lastIndexOf("/") + 1)}${name}.yaml`;
      const plan: Model<"FileRenamePlanView"> = { campaign: null, moves: [{ source: path, destination }], rewritten: [], would_write: [],
        problems: [], movable: true, version: null, history_problem: null, mission_names: [] };
      return json(plan);
    }
    if (url.pathname === "/api/v1/file-renames" && sent.method === "POST") {
      const { name } = sent.body as { name: string };
      return json({ moves: [{ source: path, destination: `${path.slice(0, path.lastIndexOf("/") + 1)}${name}.yaml` }] });
    }
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/missions/${path}?edit=true`] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { bridge, router };
}

const offer = () => screen.queryByRole("alert", { name: "Rename its file" }) ?? screen.queryByLabelText("Rename its file");

async function renameTo(name: string) {
  const field = await screen.findByLabelText(/^Name/);
  fireEvent.change(field, { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: "Save mission" }));
}

test("a mission renamed and saved, its file named after its earlier name, is offered its file's rename to the new name", async () => {
  const { bridge, router } = openBuilder("missions/sweep.yaml", mission("sweep"));
  await renameTo("pretraining");
  await waitFor(() => expect(offer()).not.toBeNull());
  expect(within(offer()!).getByText("pretraining")).toBeTruthy();
  fireEvent.click(within(offer()!).getByRole("button", { name: "Rename the file…" }));
  const dialog = await screen.findByRole("dialog");
  expect((within(dialog).getByLabelText(/New name/) as HTMLInputElement).value).toBe("pretraining");
  await waitFor(() => expect((within(dialog).getByRole("button", { name: "Rename" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/missions/pretraining.yaml"));
  expect(bridge.sent.some((each) => each.method === "POST" && each.url.pathname === "/api/v1/file-renames"
    && (each.body as { name: string }).name === "pretraining")).toBe(true);
});

test("a file named after its base session is offered too; declined, it is not asked again; a matching file never is", async () => {
  openBuilder("missions/main_config.yaml", mission("pretraining"));
  await renameTo("pretraining_v2");
  await waitFor(() => expect(offer()).not.toBeNull());
  expect(within(offer()!).getByText(/base session's name/)).toBeTruthy();
  fireEvent.click(within(offer()!).getByRole("button", { name: "Keep its name" }));
  expect(offer()).toBeNull();
  await renameTo("pretraining_v3");
  await waitFor(() => expect(screen.getByLabelText("Where it is launched")).toBeTruthy());
  expect(offer()).toBeNull();
  cleanup();

  // Saved as a file named as the mission: nothing to offer.
  openBuilder("missions/sweep.yaml", mission("sweep"));
  fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: "sweep2" } });
  fireEvent.change(screen.getByLabelText("Mission file"), { target: { value: "missions/sweep2.yaml" } });
  fireEvent.click(screen.getByRole("button", { name: "Save mission as" }));
  await waitFor(() => expect(screen.getByLabelText("Where it is launched")).toBeTruthy());
  expect(offer()).toBeNull();
});
