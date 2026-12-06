import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import { OperationAction } from "./OperationAction";

afterEach(cleanup);

test("missing data is reviewed and confirmed as a download operation", async () => {
  const bridge = fakeBridge((url) => {
    if (url.pathname.endsWith("/launch/prepare")) return json({
      code: "dataset_fetch_required", message: "Review the missing data", problems: [],
    }, 409);
    if (url.pathname.endsWith("/fetch-datasets/prepare")) return json({
      prepared: "download-review", expires: "2026-12-06T12:00:00Z",
      summary: { kind: "fetch-datasets", would_do: ["Download flowers into /local/flowers"] },
    });
    if (url.pathname.endsWith("/fetch-datasets")) return json({
      code: "prepared_gone", message: "expired", problems: [],
    }, 410);
    return undefined;
  });
  const request = { mission_file: "missions/train.yaml", host: "cluster" };
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("token", bridge.fetcher), token: "token", fetcher: bridge.fetcher }}>
          <OperationAction kind="launch" label="Launch" request={request} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Launch" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Review downloads" }));
  expect(await dialog.findByText("Download flowers into /local/flowers")).toBeTruthy();
  expect(bridge.sent.find(({ url }) => url.pathname.endsWith("/fetch-datasets/prepare"))?.body).toEqual(request);
  expect(bridge.sent.some(({ url }) => url.pathname.endsWith("/fetch-datasets"))).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Download on this machine" }));
  await waitFor(() => expect(bridge.sent.find(({ url }) => url.pathname.endsWith("/fetch-datasets"))?.body)
    .toEqual({ prepared: "download-review" }));
  expect(bridge.sent.some(({ url }) => url.pathname.endsWith("/launch"))).toBe(false);
});
