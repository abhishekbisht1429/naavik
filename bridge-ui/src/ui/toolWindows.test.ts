import { describe, expect, it } from "vitest";

import { closed, edgeOf, moved, NO_WINDOWS, openedIfFree, readLayout, saveLayout, toggled } from "./toolWindows";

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
  it("open one per edge: opening another on that edge closes the first", () => {
    const sessions = toggled(NO_WINDOWS, "sessions", "left");
    const missions = toggled(sessions, "missions", "left");
    expect(sessions.open.left).toBe("sessions");
    expect(missions.open).toEqual({ left: "missions", right: null, bottom: null });
  });

  it("close the open one again, which keeps it closed until it is opened", () => {
    const shown = toggled(NO_WINDOWS, "logs", "right");
    const hidden = toggled(shown, "logs", "right");
    expect(hidden.open.right).toBeNull();
    expect(openedIfFree(hidden, "logs", "right").open.right).toBeNull();
    expect(openedIfFree(toggled(hidden, "logs", "right"), "logs", "right").open.right).toBe("logs");
  });

  it("open by themselves only on a free edge", () => {
    expect(openedIfFree(NO_WINDOWS, "logs", "right").open.right).toBe("logs");
    const busy = toggled(NO_WINDOWS, "operations", "right");
    expect(openedIfFree(busy, "logs", "right").open.right).toBe("operations");
  });

  it("close what an edge shows (Esc)", () => {
    expect(closed(toggled(NO_WINDOWS, "runs", "bottom"), "bottom").open.bottom).toBeNull();
    expect(closed(NO_WINDOWS, "left")).toBe(NO_WINDOWS);
  });

  it("move to another edge, staying open if they were", () => {
    const open = toggled(NO_WINDOWS, "runs", "bottom");
    const movedOpen = moved(open, "runs", "bottom", "right");
    expect(movedOpen.open).toEqual({ left: null, right: "runs", bottom: null });
    expect(edgeOf(movedOpen, "runs", "bottom")).toBe("right");
    expect(edgeOf(movedOpen, "logs", "right")).toBe("right");
    expect(moved(NO_WINDOWS, "runs", "bottom", "left").open.left).toBeNull();
    expect(moved(open, "runs", "bottom", "bottom")).toBe(open);
  });

  it("are kept per browser, and anything unreadable is none open", () => {
    const storage = memory();
    const layout = moved(toggled(NO_WINDOWS, "logs", "right"), "runs", "bottom", "left");
    saveLayout(layout, storage);
    expect(readLayout(storage)).toEqual(layout);
    expect(readLayout(memory("not json"))).toEqual(NO_WINDOWS);
    expect(readLayout(memory("[1]"))).toEqual(NO_WINDOWS);
    expect(readLayout(memory(JSON.stringify({ open: { left: 3 }, moved: { a: "top", b: "left" }, dismissed: [1, "x"] })))).toEqual({
      open: { left: null, right: null, bottom: null },
      moved: { b: "left" },
      dismissed: ["x"],
    });
  });
});
