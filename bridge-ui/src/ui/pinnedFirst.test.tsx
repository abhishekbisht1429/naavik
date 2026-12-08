import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { PinnedFirst } from "./recent";

afterEach(cleanup);

function shown(items: string[], pinned: number) {
  render(
    <MantineProvider>
      <div aria-label="list">
        <PinnedFirst items={items} pinned={pinned}>{(item) => <span key={item}>{item}</span>}</PinnedFirst>
      </div>
    </MantineProvider>,
  );
  return screen.getByLabelText("list").textContent;
}

test("a list's pinned items come first, a line between them and the others", () => {
  expect(shown(["a", "b", "c"], 1)).toBe("aOthersbc");
});

test("no line when all or none of a list's items are pinned", () => {
  expect(shown(["a", "b"], 0)).toBe("ab");
  cleanup();
  expect(shown(["a", "b"], 2)).toBe("ab");
});
