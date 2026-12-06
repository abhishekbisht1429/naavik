import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import { OperationAction } from "./OperationAction";

afterEach(cleanup);

test.each([
  { bytes: 2048, overLimit: true, label: "Upload and launch", detail: "The pending uploads exceed that threshold." },
  { bytes: null, overLimit: false, label: "Upload and launch", detail: "plus uploads of unknown size" },
  { bytes: 512, overLimit: false, label: "Confirm", detail: "512 B to transfer." },
])("launch review shows the upload before using the $label action", async ({ bytes, overLimit, label, detail }) => {
  const bridge = fakeBridge((url) => {
    if (url.pathname.endsWith("/launch/prepare")) return json({
      prepared: "p1", expires: "2026-12-06T12:00:00Z",
      summary: { kind: "launch", would_do: ["on cluster"], uploads: {
        items: [{ name: "images", source: "/local/images", destination: "/remote/images", bytes }],
        known_bytes: bytes ?? 0, limit_bytes: 1024, unknown_size: bytes === null, over_limit: overLimit,
      } },
    });
    if (url.pathname.endsWith("/launch")) return json({
      code: "prepared_gone", message: "expired", problems: [],
    }, 410);
    return undefined;
  });
  const queries = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("token", bridge.fetcher), token: "token", fetcher: bridge.fetcher }}>
          <OperationAction kind="launch" label="Launch" request={{ mission_file: "missions/train.yaml" }} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Launch" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("Pending data uploads")).toBeTruthy();
  expect(dialog.getByText(/confirmation threshold is 1\.0 KiB/).textContent).toContain(detail);
  expect(dialog.getByText(/\/local\/images → \/remote\/images/)).toBeTruthy();
  expect(bridge.sent.filter(({ url }) => url.pathname.endsWith("/launch"))).toHaveLength(0);
  fireEvent.click(dialog.getByRole("button", { name: label }));
  await waitFor(() => expect(bridge.sent.find(({ url }) => url.pathname.endsWith("/launch"))?.body)
    .toEqual({ prepared: "p1" }));
});
