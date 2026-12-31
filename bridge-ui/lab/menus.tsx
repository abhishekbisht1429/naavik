/** Menus without a bridge: the list of what a tree may be split by, longer than the window; any other long menu, at the
 * window's foot; and a short one. The browser tests open them (`e2e/menus.spec.ts`). */

import "@mantine/core/styles.css";
import "../src/ui/theme.css";

import { Button, Group, MantineProvider, Menu } from "@mantine/core";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";

import { AddColumn, type ColumnOffer } from "../src/ui/AddColumn";
import { THEME } from "../src/ui/theme";

const settings = (name: string, count: number): ColumnOffer[] => Array.from({ length: count }, (_, index) => ({
  key: `${name}_${index + 1}`, name: `${name}_${index + 1}`, label: `Split by ${name}_${index + 1} too`,
}));
const VARIED = settings("varied", 30);
const OTHERS = settings("other", 80);

function PlainMenu({ name, items }: { name: string; items: number }) {
  return (
    <Menu position="bottom-start" withinPortal>
      <Menu.Target><Button>{name}</Button></Menu.Target>
      <Menu.Dropdown>{Array.from({ length: items }, (_, index) => <Menu.Item key={index}>{`${name} ${index + 1}`}</Menu.Item>)}</Menu.Dropdown>
    </Menu>
  );
}

function Menus() {
  const [chosen, setChosen] = useState("nothing");
  return (
    <>
      <Group p="md" style={{ marginTop: 100 }}>
        <AddColumn offers={VARIED} others={OTHERS} onAdd={setChosen} label="Add column" title="Add column" heading="Add column" none="Every column is shown" />
        <output>{chosen}</output>
      </Group>
      <Group p="md" style={{ position: "fixed", bottom: 0 }}>
        <PlainMenu name="Long" items={40} />
        <PlainMenu name="Short" items={3} />
      </Group>
    </>
  );
}

createRoot(document.getElementById("lab")!).render(
  <StrictMode><MantineProvider theme={THEME} defaultColorScheme="dark"><Menus /></MantineProvider></StrictMode>,
);
