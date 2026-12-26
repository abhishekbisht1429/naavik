/** The sides' components as a table (the Config lens's: `LensTable`): components down, a column per side (every
 * side, its runs under its name); the components not every side has, then each setting that differs under its
 * component, with every side's value and what sets it; those that are the same folded into a count. */

import { Code, Text } from "@mantine/core";

import { plural } from "../../missions/describe";
import { agreed, type LensColumn } from "../lenses";
import { type LensCell, type LensSection, LensTable } from "../LensTable";
import { originText, valueText } from "../overview/overview";
import type { SidesRead } from "../overview/sidesCompared";
import type { Sides } from "../sides";
import type { ComparedNode } from "./compared";
import { SESSION_SETTINGS } from "./WhatVaries";

type Values = Sides["differences"][number]["values"][number];

/** What a side says of a setting: its value (how many, where its runs tried several), and what sets it when its
 * values agree on that too. */
function cellOf(values: Values | undefined): LensCell {
  if (!values?.length) return { text: "—" };
  const said = agreed(values.map((value) => (value.present ? valueText(value.value) : "—")));
  const marks = agreed(values.map((value) => (!value.present ? "" : value.default ? "default" : originText(value.origin))));
  const origin = values.find((value) => value.origin)?.origin;
  return {
    ...said, mark: marks.varies.length || !marks.text ? undefined : marks.text,
    title: origin?.file ? `${origin.file}${origin.at ? `: ${origin.at}` : ""}` : undefined,
  };
}

/** The table's sections: what not every side has, then each component's settings that differ. */
export function tableSections(answer: Pick<Sides, "facts" | "differences" | "components" | "sides">): LensSection[] {
  const sides = answer.sides.map((_, index) => index);
  const apart = answer.components.filter((entry) => entry.lacking.length > 0);
  const sections = new Map<string, LensSection>();
  for (const item of answer.differences) {
    const fact = answer.facts[item.fact];
    if (item.kind === "same" || !fact) continue;
    const title = fact.component ?? SESSION_SETTINGS;
    const section = sections.get(title) ?? { title, rows: [] };
    section.rows.push({
      key: fact.address, name: <Code title="As a mission file's override names it">{fact.path.join(".") || fact.address}</Code>,
      cells: sides.map((side) => cellOf(item.values[side])),
    });
    sections.set(title, section);
  }
  return [
    ...(apart.length ? [{
      title: "components not every side has",
      rows: apart.map((entry) => ({
        key: `component ${entry.component ?? SESSION_SETTINGS}`, name: <Code>{entry.component ?? SESSION_SETTINGS}</Code>,
        cells: sides.map((side) => ({ text: entry.lacking.includes(side) ? "—" : "has it" })),
      })),
    }] : []),
    ...sections.values(),
  ];
}

export function ComponentsTable({ read, same }: {
  read: SidesRead;
  /** The components every side has and all agree on (null: not known). */
  same: readonly ComparedNode[] | null;
}) {
  const { answer, labels } = read;
  const columns: LensColumn[] = answer.sides.map((side, index) => ({ name: labels[index]!, experiments: [...side.experiments], places: [index] }));
  const sections = tableSections(answer);
  return (
    <div className="cc-table">
      {sections.length === 0
        ? <Text size="sm" c="dimmed">No setting differs among the sides, and each has every component.</Text>
        : <LensTable label="What the sides' components differ in" columns={columns} sections={sections} />}
      {same !== null && same.length > 0 && (
        <details className="mo-dim" aria-label="The same on every side">
          <summary>{plural(same.length, "component")} the same on every side</summary>
          <span className="mo-mono">{same.map((node) => node.label).join(" · ")}</span>
        </details>
      )}
    </div>
  );
}
