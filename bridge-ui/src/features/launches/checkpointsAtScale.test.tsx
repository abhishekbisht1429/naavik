import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";

import { CheckpointGrid } from "./Checkpoints";
import type { Listed } from "./checkpointGrid";

afterEach(cleanup);

/** `experiments` experiments, each with a checkpoint every 100 iterations up to `per` of them. */
function listing(experiments: number, per: number): Listed {
  return {
    warnings: [], mission: "m", where: "here",
    experiments: Array.from({ length: experiments }, (_, index) => ({
      experiment: `cpu/sweep/${String(index).padStart(3, "0")}`, variant: [{ address: { path: ["lr"] }, value: index }],
      checkpoints: Array.from({ length: per }, (_, k) => ({ path: `/p/${index}/${k}`, iteration: (k + 1) * 100, total_iterations: per * 100, created_at: null })),
    })),
  };
}

function Picking({ listed }: { listed: Listed }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  return <CheckpointGrid listed={listed} pick={{ picked, onPicked: setPicked }} />;
}

const box = (name: string) => screen.queryByRole("checkbox", { name }) as HTMLInputElement | null;

test("a launch of many checkpoints draws those in view, and the rest as they are scrolled to", async () => {
  render(<MantineProvider><Picking listed={listing(230, 83)} /></MantineProvider>);
  expect(screen.getByText("83 iterations by 230 experiments; scroll to see them all.")).toBeTruthy();
  expect(box("Pick cpu/sweep/000 at 100")).toBeTruthy();
  expect(box("Pick cpu/sweep/229 at 8300")).toBeNull();                                  // far out of view: not drawn
  expect(screen.getAllByRole("checkbox").length).toBeLessThan(1000);

  fireEvent.click(box("Pick cpu/sweep/000 at 100")!);
  const scroller = screen.getByRole("table", { name: "Checkpoints" }).parentElement!;
  Object.defineProperties(scroller, { clientHeight: { value: 400, configurable: true }, clientWidth: { value: 900, configurable: true } });
  const scrollTo = (top: number, left: number) => {
    scroller.scrollTop = top;
    scroller.scrollLeft = left;
    fireEvent.scroll(scroller);
  };
  scrollTo(80 * 34, 225 * 150);
  await waitFor(() => expect(box("Pick cpu/sweep/229 at 8300")).toBeTruthy());
  expect(box("Pick cpu/sweep/000 at 100")).toBeNull();
  scrollTo(0, 0);
  await waitFor(() => expect(box("Pick cpu/sweep/000 at 100")?.checked).toBe(true));     // what was picked stays picked
});
