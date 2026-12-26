/** Tests only: the launch box of an analysis (`LaunchAnalysis`) on a fake bridge: what the bridge answers it
 * with, and what the launch it previews was asked to do. */

import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect } from "vitest";

import { json, type Sent } from "../../api/testing";

const PREPARE = "/api/v1/operations/launch/prepare";

/** The fake bridge's answers to the box's own questions (the session file it launches, what it runs with where
 * nothing is chosen, its GPUs checked); the launch it previews is refused, so nothing goes further. */
export const LAUNCH_DEFAULTS = { warnings: [], host: "cluster", host_from: "hosts_file", scheduler: "host", code_from: "commit", gpus: null,
  walltime: null, cpus: null, memory: null, gpu_pool: "all", refused: null, engine_options: {} };

export function launchBoxAnswer(url: URL): Response | undefined {
  if (url.pathname.startsWith("/api/v1/configs/")) {
    const path = url.pathname.slice("/api/v1/configs/".length);
    return json({ warnings: [], path, text: "", sha256: "a", sources: [{ path, sha256: "a" }], session: {}, problems: [] });
  }
  if (url.pathname.startsWith("/api/v1/launch-defaults/")) {
    return json(LAUNCH_DEFAULTS);
  }
  if (url.pathname === "/api/v1/session-edits/launch-check") return json({ warnings: [], gpus_needed: 0, problems: [] });
  if (url.pathname === PREPARE) return json({ code: "failed", message: "stop here", problems: [] }, 400);
  return undefined;
}

/** `button` (one of the card's ways to start an analysis) pressed and the box it opens previewed: the box's
 * title, and what the launch it prepares was asked (`sent`: the fake bridge's requests). `first`: what is waited
 * for in the box before it is previewed. */
export async function analysisPrepared(button: HTMLElement, sent: (Sent & { url: URL })[], first?: (dialog: HTMLElement) => Promise<unknown>) {
  const before = sent.filter((item) => item.url.pathname === PREPARE).length;
  fireEvent.click(button);
  const dialog = await screen.findByRole("dialog");
  await first?.(dialog);
  const preview = await within(dialog).findByRole<HTMLButtonElement>("button", { name: "Preview" });
  await waitFor(() => expect(preview.disabled).toBe(false));
  fireEvent.click(preview);
  await waitFor(() => expect(sent.filter((item) => item.url.pathname === PREPARE).length).toBe(before + 1));
  const title = dialog.querySelector(".mantine-Modal-title")?.textContent ?? "";
  return { title, asked: sent.filter((item) => item.url.pathname === PREPARE).at(-1)!.body as Record<string, unknown> };
}
