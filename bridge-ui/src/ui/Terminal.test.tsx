import { MantineProvider } from "@mantine/core";
import { cleanup, render, waitFor } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../api/client";
import { BridgeProvider } from "../api/hooks";
import { event, eventStream, message, scriptedFetch } from "../api/testing";
import { Output } from "../features/experiments/stages";

const screen = vi.hoisted(() => ({ text: "" }));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options = {};
    loadAddon() {}
    open() {}
    reset() { screen.text = ""; }
    write(chunk: string) { screen.text += chunk; }
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

import { Terminal } from "./Terminal";

afterEach(() => {
  cleanup();
  screen.text = "";
  localStorage.clear();
});

test("a restarted output stream replaces retained terminal text before replay", () => {
  const view = render(<MantineProvider><Terminal output={{ generation: 0, first: 0, chunks: ["the log\n"] }} /></MantineProvider>);
  expect(screen.text).toBe("the log\n");

  view.rerender(<MantineProvider><Terminal output={{ generation: 0, first: 0, chunks: [] }} /></MantineProvider>);
  expect(screen.text).toBe("");

  view.rerender(<MantineProvider><Terminal output={{ generation: 0, first: 0, chunks: ["the log\n", "new output\n"] }} /></MantineProvider>);
  expect(screen.text).toBe("the log\nnew output\n");
});

test("a Run log shown in the terminal, as this browser last chose, shows history once when reopened and continues receiving output", async () => {
  localStorage.setItem("naavik.logView", "terminal");
  const history = message("events", "1", { events: [event("output.text", 1, { text: "step\n" })], reset: false });
  const encoder = new TextEncoder();
  let send: (piece: string) => void = () => { throw new Error("stream not started"); };
  // Reopened, the stream goes on after the last cursor it had: the bridge sends what came after.
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      send = (piece) => controller.enqueue(encoder.encode(piece));
    },
  });
  const { fetcher, asked } = scriptedFetch([
    eventStream(history, message("end", "1", {})),
    new Response(body, { headers: { "content-type": "text/event-stream" } }),
  ]);
  const bridge = { client: bridgeClient(null, fetcher), token: null, fetcher };
  const tab = (mode: "visible" | "hidden") => (
    <MantineProvider>
      <BridgeProvider bridge={bridge}>
        <Activity mode={mode}><Output mission="demo" name="run/base/000" attempts={[]} /></Activity>
      </BridgeProvider>
    </MantineProvider>
  );
  const view = render(tab("visible"));
  await waitFor(() => expect(screen.text).toBe("step\n"));
  view.rerender(tab("hidden"));
  view.rerender(tab("visible"));
  await waitFor(() => expect(asked).toHaveLength(2));
  expect(asked[1]?.headers.get("Last-Event-ID")).toBe("1");
  expect(screen.text).toBe("step\n");

  // An identical line at a new position is valid program output.
  send(message("events", "3", {
    events: [event("output.text", 2, { text: "step\n" }), event("output.text", 3, { text: "new output\n" })],
    reset: false,
  }));
  await waitFor(() => expect(screen.text).toBe("step\nstep\nnew output\n"));
  send(message("end", "3", {}));
});
