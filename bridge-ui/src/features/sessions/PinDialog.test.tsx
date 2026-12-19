import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { PinDialog } from "./PinDialog";
import type { Pin, Wiring } from "./wiring";

afterEach(cleanup);

const pin: Pin = { name: "optimizer", category: "resource", local: false, description: null, state: "unfilled", filler: null };
const wiring: Wiring = { pins: new Map(), roles: [], roleOf: new Map(), categories: new Map([["train", "step"]]) };

function show(named?: { component: string; needs: string[] }) {
  const onAddNamed = vi.fn();
  render(
    <MantineProvider>
      <PinDialog consumer="train" pin={pin} wiring={wiring} named={named} onAddNamed={named && onAddNamed}
        onWire={vi.fn()} onUnwire={vi.fn()} onClose={vi.fn()} />
    </MantineProvider>,
  );
  return onAddNamed;
}

test("an unfilled pin offers first the component of its name, with the fields its config needs", () => {
  const onAddNamed = show({ component: "optimizer", needs: ["optimizer", "lr_scale"] });
  const offer = within(screen.getByLabelText("Add optimizer"));
  expect(offer.getByText(/fills it by its name/)).toBeTruthy();
  expect(offer.getByText("optimizer", { selector: "code" })).toBeTruthy();
  expect(offer.getByText("lr_scale", { selector: "code" })).toBeTruthy();
  fireEvent.click(offer.getByRole("button", { name: "Add optimizer" }));
  expect(onAddNamed).toHaveBeenCalledOnce();
});

test("without such a component nothing is offered by name", () => {
  show();
  expect(screen.queryByLabelText("Add optimizer")).toBeNull();
  expect(screen.getByText("nothing fills it")).toBeTruthy();
});
