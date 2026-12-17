import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import type { Campaign, Reference } from "../campaigns/campaigns";
import { PinFile, usePinnedFiles } from "../configs/pinnedFiles";
import { SessionPicker } from "./SessionPicker";
import type { ConfigFile } from "./sessions";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/picker-repo" };
const CAMPAIGN: Campaign = { name: "ICML", description: "", folder: "campaigns/ICML", problem: null, sessions: [], missions: [],
  shared_components: [] };

const session = (path: string, sessionType: string | null, modified: string | null = null): ConfigFile =>
  ({ path, kind: "session", problem: null, session_type: sessionType, modified, runs_session_types: null, declared_name: null });

const FILES = [
  session("campaigns/ICML/sessions/config/experiment_1/vit_small.yaml", "training"),
  session("campaigns/ICML/sessions/config/experiment_1/vit_large.yaml", "training"),
  session("campaigns/ICML/sessions/config/experiment_2/analysis/voc_segmentation.yaml", "analysis"),
  session("campaigns/ICML/sessions/config/experiment_2/analysis/object_extraction_analysis.yaml", "analysis"),
  session("campaigns/ICML/sessions/base.yaml", "training"),
];
const REFERENCES: Reference[] = [
  { source: "campaigns/ICML/missions/probe.yaml", target: "campaigns/ICML/sessions/config/experiment_2/analysis/voc_segmentation.yaml", relation: "runs", at: null },
];

/** A pin beside the picker: the way a page pins a file. */
function Pin({ path }: { path: string }) {
  return <PinFile path={path} pins={usePinnedFiles()} />;
}

function renderPicker(onTake = vi.fn(), onClose = vi.fn()) {
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname.startsWith("/api/v1/configs/")) {
      const path = decodeURIComponent(url.pathname.slice("/api/v1/configs/".length));
      return json({ path, sha256: "s", text: "", sources: [], problems: [], session: { kind: "mapping", entries: [] },
        components: [{ instance: "segmenter", component: "unet", path: ["segmenter"] }, { instance: "data", component: "voc", path: ["data"] }] });
    }
    return undefined;
  });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <Pin path={FILES[1]!.path} />
          <SessionPicker campaign={CAMPAIGN} files={FILES} references={REFERENCES} types={["analysis", "training"]}
            onTake={onTake} onClose={onClose} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { onTake, onClose };
}

const sessions = () => within(screen.getByLabelText("Sessions"));
const cardNames = () => sessions().queryAllByRole("button").map((card) => card.getAttribute("aria-label"));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("sessions are grouped by type (Training first, with counts) and by folder from the campaign's", () => {
  renderPicker();
  const types = within(screen.getByLabelText("Session types"));
  expect(types.getAllByRole("button").map((item) => item.textContent)).toEqual(["Training3", "Analysis2"]);
  // Training opens first: its folders, sorted, each headed from the campaign's folder.
  expect(sessions().getByLabelText("Folder campaigns/ICML/sessions").textContent).toContain("sessions/");
  expect(within(sessions().getByLabelText("Folder campaigns/ICML/sessions/config/experiment_1")).getByText("sessions/config/experiment_1/")).toBeTruthy();
  expect(cardNames()).toEqual([FILES[4]!.path, FILES[1]!.path, FILES[0]!.path]);

  fireEvent.click(types.getByRole("button", { name: /Analysis/ }));
  expect(cardNames()).toEqual([FILES[3]!.path, FILES[2]!.path]);
});

test("a search looks through every type and opens one with a match; types without one are dimmed", () => {
  renderPicker();
  fireEvent.change(screen.getByLabelText("Search sessions"), { target: { value: "segment" } });
  expect(cardNames()).toEqual([FILES[2]!.path]);
  const types = within(screen.getByLabelText("Session types"));
  expect(types.getByRole("button", { name: /Training/ }).textContent).toBe("Training0");
  // A type clicked stays open, empty, until the search changes.
  fireEvent.click(types.getByRole("button", { name: /Training/ }));
  expect(sessions().getByText("No session matches")).toBeTruthy();
});

test("pinned sessions come first", async () => {
  renderPicker();
  const pin = await screen.findByRole("button", { name: `Pin ${FILES[1]!.path}` });
  // Pins are kept per repository: the pin waits until the bridge says which.
  await waitFor(() => expect(pin.hasAttribute("disabled")).toBe(false));
  fireEvent.click(pin);
  await waitFor(() => expect(cardNames()[0]).toBe(FILES[1]!.path));
  expect(sessions().getByLabelText("Pinned")).toBeTruthy();
});

test("the chosen session is said: where it is, its components, the missions that run it; Build it takes it", async () => {
  const { onTake } = renderPicker();
  const build = screen.getByRole("button", { name: "Build it" });
  expect(build.hasAttribute("disabled")).toBe(true);
  fireEvent.click(within(screen.getByLabelText("Session types")).getByRole("button", { name: /Analysis/ }));
  fireEvent.click(sessions().getByRole("button", { name: FILES[2]!.path }));
  const chosen = within(screen.getByLabelText("Chosen session"));
  expect(chosen.getByText(FILES[2]!.path)).toBeTruthy();
  expect(chosen.getByText(/Analysis session/)).toBeTruthy();
  expect(await chosen.findByText("segmenter")).toBeTruthy();
  expect(chosen.getByText("campaigns/ICML/missions/probe.yaml")).toBeTruthy();
  fireEvent.click(build);
  expect(onTake).toHaveBeenCalledWith(FILES[2]!.path);
});

test("a double click takes a session; the arrow keys move the choice and Enter takes it", () => {
  const { onTake } = renderPicker();
  fireEvent.doubleClick(sessions().getByRole("button", { name: FILES[0]!.path }));
  expect(onTake).toHaveBeenLastCalledWith(FILES[0]!.path);

  const search = screen.getByLabelText("Search sessions");
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(sessions().getByRole("button", { name: FILES[1]!.path }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(search, { key: "ArrowUp" });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(onTake).toHaveBeenLastCalledWith(FILES[4]!.path);
});

test("Cancel closes", () => {
  const { onClose, onTake } = renderPicker();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onClose).toHaveBeenCalled();
  expect(onTake).not.toHaveBeenCalled();
});
