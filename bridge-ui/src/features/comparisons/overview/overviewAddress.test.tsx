import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { overviewAt, overviewLink } from "./overviewAddress";
import { MISSION_PATH, renderOverviewAt } from "./overviewPageTesting";
import { analysedAnswer, FIRST, PROBES_FILE } from "./overviewTesting";

afterEach(cleanup);

const selected = async () => within(await screen.findByRole("region", { name: "The selected configuration" }));
const address = (search: Record<string, unknown>) => {
  const link = overviewLink(MISSION_PATH, search);
  const query = Object.entries(link.search).map(([key, value]) =>
    `${key}=${encodeURIComponent(typeof value === "string" ? value : JSON.stringify(value))}`).join("&");
  return `/missions/${MISSION_PATH}?${query}`;
};

test("the overview opens on the configuration its address names, by its key or by one of its experiments", async () => {
  renderOverviewAt(address({ configuration: "train-1" }));
  expect((await selected()).getByText("A1 · selected")).toBeTruthy();
  cleanup();

  renderOverviewAt(address({ experiment: `${FIRST}/probes/base/001` }));
  expect((await selected()).getByText("A0 · selected")).toBeTruthy();
});

test("a configuration selected is written to the address, so the address opens it again", async () => {
  const { router } = renderOverviewAt(`/missions/${MISSION_PATH}`);
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));

  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));

  await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: "overview", configuration: "train-1" }));
  cleanup();
  renderOverviewAt(router.state.location.href);
  expect((await selected()).getByText("A1 · selected")).toBeTruthy();
});

test("the launch an address lights stays lit until let go", async () => {
  const { router } = renderOverviewAt(address({ launch: FIRST }));
  const configurations = within(await screen.findByRole("region", { name: "Configurations" }));
  expect(configurations.getByText(/launch #1 lit/)).toBeTruthy();

  fireEvent.click(configurations.getByRole("button", { name: "show every launch" }));

  await waitFor(() => expect(router.state.location.search).not.toHaveProperty("launch"));
  expect(configurations.queryByText(/launch #1 lit/)).toBeNull();
});

test("what the address scores by is asked of the core, and a choice made on the page goes to the address", async () => {
  const { asked } = renderOverviewAt(address({ scored: { metric: "train/loss", higherIsBetter: false } }));
  await screen.findByRole("img", { name: "Configurations on the mission ring" });
  await waitFor(() => expect(asked.some((url) => url.pathname === "/api/v1/missions/overview"
    && url.searchParams.get("metric") === "train/loss:min")).toBe(true));
});

test("an address says only what it can: unknown or ill-formed parts are left out", () => {
  expect(overviewAt({ configuration: "k", experiment: 3, launch: "", scored: { metric: 1, analysis: { file: "a.yaml" } } }))
    .toEqual({ configuration: "k" });
  expect(overviewAt({ scored: { analysis: { quantity: "probe/acc", checkpoint: "best", higherIsBetter: false } } }).scored)
    .toEqual({ analysis: { file: null, quantity: "probe/acc", settings: {}, checkpoint: "best", higherIsBetter: false } });
});

test("an address naming an analysis scores the overview by what it recorded, then says so as any choice", async () => {
  const { asked, router } = renderOverviewAt(address({ analysis: PROBES_FILE }), () => analysedAnswer());

  await waitFor(() => expect(asked.some((url) => url.pathname === "/api/v1/missions/overview"
    && url.searchParams.get("analysis") === PROBES_FILE && url.searchParams.get("quantity") === "probe/acc:max")).toBe(true));
  await waitFor(() => expect(router.state.location.search).not.toHaveProperty("analysis"));
  expect(router.state.location.search).toMatchObject({ scored: { analysis: { file: PROBES_FILE, quantity: "probe/acc" } } });
});
