import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { KeptStore, useKept, useRemembered } from "./kept";

afterEach(cleanup);

test("what is remembered is there for a component mounted later: a reload, another page, the next day", () => {
  const first = renderHook(() => useRemembered<string[]>("view:hidden:one", []));
  expect(first.result.current[0]).toEqual([]);
  act(() => first.result.current[1](["failed"]));
  expect(first.result.current[0]).toEqual(["failed"]);
  first.unmount();

  expect(renderHook(() => useRemembered<string[]>("view:hidden:one", [])).result.current[0]).toEqual(["failed"]);
  // Another thing has its own.
  expect(renderHook(() => useRemembered<string[]>("view:hidden:two", [])).result.current[0]).toEqual([]);
});

test("a default is not remembered: one that changes later is the one shown where nothing was chosen", () => {
  renderHook(() => useRemembered("view:shape", "graph")).unmount();

  expect(renderHook(() => useRemembered("view:shape", "tree")).result.current[0]).toBe("tree");
});

test("a setter given a function of what is there counts on every earlier set", () => {
  const { result } = renderHook(() => useRemembered<number>("view:count", 0));
  act(() => {
    result.current[1]((now) => now + 1);
    result.current[1]((now) => now + 1);
  });

  expect(result.current[0]).toBe(2);
  expect(renderHook(() => useRemembered<number>("view:count", 0)).result.current[0]).toBe(2);
});

test("a key that changes while mounted is another thing remembered: neither is written over the other", () => {
  const { result, rerender } = renderHook(({ of }) => useRemembered<string>(`view:order:${of}`, "as read"), { initialProps: { of: "a" } });
  act(() => result.current[1]("by score"));

  rerender({ of: "b" });
  expect(result.current[0]).toBe("as read");
  act(() => result.current[1]("by name"));

  rerender({ of: "a" });
  expect(result.current[0]).toBe("by score");
  rerender({ of: "b" });
  expect(result.current[0]).toBe("by name");
});

test("another browser tab that sets it is followed", () => {
  const { result } = renderHook(() => useRemembered<string>("view:shape", "graph"));
  act(() => result.current[1]("tree"));
  const written = Object.keys(window.localStorage).find((key) => window.localStorage.getItem(key) === JSON.stringify("tree"))!;

  act(() => {
    window.localStorage.setItem(written, JSON.stringify("graph"));
    window.dispatchEvent(new StorageEvent("storage", { key: written, newValue: JSON.stringify("graph") }));
  });

  expect(result.current[0]).toBe("graph");
});

function Kept({ of }: { of: string }) {
  const [value, setValue] = useKept<string>(`kept:${of}`, "nothing");
  return <button type="button" onClick={() => setValue(`picked in ${of}`)}>{value}</button>;
}

test("what is kept under a key that changes while mounted is that key's: the earlier one is not written over it", () => {
  const shown = (of: string) => <KeptStore><Kept of={of} /></KeptStore>;
  const { rerender } = render(shown("a"));
  act(() => screen.getByRole("button").click());
  expect(screen.getByRole("button").textContent).toBe("picked in a");

  rerender(shown("b"));
  expect(screen.getByRole("button").textContent).toBe("nothing");
  rerender(shown("a"));
  expect(screen.getByRole("button").textContent).toBe("picked in a");
});

test("what a page tab's page keeps outlives the tab: the page opened again, in another tab, is as it was left", () => {
  // The control room's store, and a page tab inside it (a tab has its own root, so its own store).
  const room = (tabs: string[]) => (
    <KeptStore>{tabs.map((tab) => <KeptStore key={tab}><Kept of="page" /></KeptStore>)}</KeptStore>
  );
  const { rerender } = render(room(["tab-1"]));
  act(() => screen.getByRole("button").click());
  expect(screen.getByRole("button").textContent).toBe("picked in page");

  rerender(room([]));                                   // its tab closed
  expect(screen.queryByRole("button")).toBeNull();
  rerender(room(["tab-2"]));                            // the page opened again
  expect(screen.getByRole("button").textContent).toBe("picked in page");
});
