import { describe, expect, it } from "vitest";

import { closed, cornerOf, moved, NO_WINDOWS, openedIfFree, readLayout, saveLayout, toggled } from "./toolWindows";

function memory(initial: string | null = null) {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next;
    },
  };
}

describe("tool windows", () => {
  it("open one per corner: opening another at that corner closes the first", () => {
    const sessions = toggled(NO_WINDOWS, "sessions", "left-top");
    const missions = toggled(sessions, "missions", "left-top");
    expect(sessions.open["left-top"]).toBe("sessions");
    expect(missions.open).toEqual({ ...NO_WINDOWS.open, "left-top": "missions" });
  });

  it("close the open one again, which keeps it closed until it is opened", () => {
    const shown = toggled(NO_WINDOWS, "logs", "right-top");
    const hidden = toggled(shown, "logs", "right-top");
    expect(hidden.open["right-top"]).toBeNull();
    expect(openedIfFree(hidden, "logs", "right-top").open["right-top"]).toBeNull();
    expect(openedIfFree(toggled(hidden, "logs", "right-top"), "logs", "right-top").open["right-top"]).toBe("logs");
  });

  it("open by themselves only on a free corner", () => {
    expect(openedIfFree(NO_WINDOWS, "logs", "right-top").open["right-top"]).toBe("logs");
    const busy = toggled(NO_WINDOWS, "operations", "right-top");
    expect(openedIfFree(busy, "logs", "right-top").open["right-top"]).toBe("operations");
  });

  it("close what a corner shows (Esc)", () => {
    expect(closed(toggled(NO_WINDOWS, "runs", "left-bottom"), "left-bottom").open["left-bottom"]).toBeNull();
    expect(closed(NO_WINDOWS, "left-top")).toBe(NO_WINDOWS);
  });

  it("move to another corner, staying open if they were", () => {
    const open = toggled(NO_WINDOWS, "runs", "left-bottom");
    const movedOpen = moved(open, "runs", "left-bottom", "right-top");
    expect(movedOpen.open).toEqual({ ...NO_WINDOWS.open, "right-top": "runs" });
    expect(cornerOf(movedOpen, "runs", "left-bottom")).toBe("right-top");
    expect(cornerOf(movedOpen, "logs", "right-top")).toBe("right-top");
    expect(moved(NO_WINDOWS, "runs", "left-bottom", "left-top").open["left-top"]).toBeNull();
    expect(moved(open, "runs", "left-bottom", "left-bottom")).toBe(open);
  });

  it("are kept per browser, and anything unreadable is none open", () => {
    const storage = memory();
    const layout = moved(toggled(NO_WINDOWS, "logs", "right-top"), "runs", "left-bottom", "left-top");
    saveLayout(layout, storage);
    expect(readLayout(storage)).toEqual(layout);
    expect(readLayout(memory("not json"))).toEqual(NO_WINDOWS);
    expect(readLayout(memory("[1]"))).toEqual(NO_WINDOWS);
    expect(readLayout(memory(JSON.stringify({ open: { "left-top": 3 }, moved: { a: "top", b: "left-top" }, dismissed: [1, "x"] })))).toEqual({
      open: NO_WINDOWS.open,
      moved: { b: "left-top" },
      dismissed: ["x"],
    });
  });

  it("kept by edge, before corners, are read at the corner that edge became", () => {
    const kept = JSON.stringify({ open: { left: "campaigns", right: null, bottom: "runs" }, moved: { runs: "bottom", logs: "up" }, dismissed: ["x"] });
    const storage = { getItem: (key: string) => (key === "naavik.toolWindows.v1" ? kept : null) };
    expect(readLayout(storage)).toEqual({
      open: { ...NO_WINDOWS.open, "left-top": "campaigns", "left-bottom": "runs" },
      moved: { runs: "left-bottom" },
      dismissed: ["x"],
    });
  });
});
