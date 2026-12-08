import { Button, MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";

import { columnsOf, DataTable } from "./DataTable";

afterEach(cleanup);

interface Fruit {
  name: string;
  count: number;
}

const FRUITS: Fruit[] = [{ name: "pear", count: 3 }, { name: "apple", count: 10 }];

/** A view as the app writes one: its columns made anew on each render. */
function Fruits() {
  const [renders, rerender] = useState(0);
  const column = columnsOf<Fruit>();
  const columns = [
    column.display({ id: "pick", header: "Pick", cell: (cell) => <input type="checkbox" aria-label={`Pick ${cell.row.original.name}`} /> }),
    column.accessor("name", { header: () => <span>Fruit</span> }),
    column.accessor("count", { header: "Count" }),
  ];
  return (
    <>
      <Button onClick={() => rerender(renders + 1)}>Render again</Button>
      <DataTable rows={FRUITS} columns={columns} rowKey={(fruit) => fruit.name} label="Fruits" />
    </>
  );
}

function shown() {
  render(
    <MantineProvider>
      <Fruits />
    </MantineProvider>,
  );
  return within(screen.getByRole("table", { name: "Fruits" }));
}

test("a table shows each row's cells under its columns' headers", () => {
  const table = shown();
  expect(table.getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Pick", "Fruit", "Count"]);
  expect(table.getAllByRole("row").slice(1).map((row) => row.textContent)).toEqual(["pear3", "apple10"]);
});

test("a cell is kept when its view renders again with its columns made anew", () => {
  const table = shown();
  const box = table.getByRole("checkbox", { name: "Pick pear" });
  fireEvent.click(screen.getByRole("button", { name: "Render again" }));

  expect(box.isConnected).toBe(true);
  expect(table.getByRole("checkbox", { name: "Pick pear" })).toBe(box);
});

test("clicking a header sorts the rows by its column, again the other way", () => {
  const table = shown();
  const counts = () => table.getAllByRole("row").slice(1).map((row) => Number(row.lastElementChild?.textContent));
  fireEvent.click(table.getByRole("button", { name: "Count" }));
  const sorted = counts();
  expect([[3, 10], [10, 3]]).toContainEqual(sorted);
  fireEvent.click(table.getByRole("button", { name: /^Count/ }));
  expect(counts()).toEqual([...sorted].reverse());
});
