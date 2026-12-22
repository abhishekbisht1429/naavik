import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { ErrorPanel } from "./ErrorPanel";

afterEach(cleanup);

function shown(error: Parameters<typeof ErrorPanel>[0]["error"]) {
  render(
    <MantineProvider>
      <ErrorPanel error={error} />
    </MantineProvider>,
  );
  return screen.getByRole("alert");
}

test("an error says its message and each problem, where it is", () => {
  const alert = shown({
    message: "the edit does not apply",
    problems: [
      { message: "not float", kind: "invalid_value", location: { file: "configs/a.yaml", path: ["optimizer", "lr"] } },
      { message: "another", kind: "invalid_value", location: null },
    ],
  });
  expect(alert.textContent).toContain("the edit does not apply");
  expect(alert.textContent).toContain("configs/a.yaml optimizer.lrnot float");
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toHaveLength(2);
});

test("a problem that only repeats the message is not said twice", () => {
  const alert = shown({ message: "jobs are queued", problems: [{ message: "jobs are queued", kind: "other", location: null }] });
  expect(alert.textContent?.match(/jobs are queued/g)).toHaveLength(1);
  expect(screen.queryByRole("list")).toBeNull();
});

test("a problem that repeats the message, placed only at a file, is not said twice", () => {
  const message = "/work/repo/a.yaml already exists";
  const alert = shown({ message, problems: [{ message, kind: "conflict", location: { file: "/work/repo/a.yaml", path: [] } }] });
  expect(alert.textContent?.match(/already exists/g)).toHaveLength(1);
  expect(screen.queryByRole("list")).toBeNull();
});
