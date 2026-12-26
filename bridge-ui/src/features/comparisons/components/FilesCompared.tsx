/** Session files against session files (and files they include), over the ring: the components the files hold.
 * With more than two sides, first every side on one picture (each joined to those it differs least from) beside
 * what varies and who agrees; then two sides' components as a drawing: the baseline and the side in focus, or the
 * two ends of a line picked on the picture. Graph · Table shows, for the drawing, every side's values as a table.
 * Below, folded, the text of the two files drawn, compared. */

import { SegmentedControl } from "@mantine/core";
import { useState } from "react";

import { useKept } from "../../../ui/kept";
import { plural } from "../../missions/describe";
import type { LayoutProps } from "../overview/sidesLayouts";
import { Swatch } from "../overview/SidesVerdict";
import { componentOf, nearestLines, nodeOf, type Pair, sameEverywhere } from "./compared";
import { ComponentsTable } from "./ComponentsTable";
import { PairDrawing } from "./PairDrawing";
import { SidesPicture } from "./SidesPicture";
import { TextDifference } from "./TextDifference";
import { useComponentsCompared } from "./useComponentsCompared";
import { SESSION_SETTINGS, WhatVaries } from "./WhatVaries";

import "./components.css";

type ShownAs = "graph" | "table";

export function FilesCompared({ read, overview, asked }: LayoutProps) {
  const { answer, labels, colours, focus } = read;
  const count = answer.sides.length;
  const { compared, pending, error } = useComponentsCompared(read, asked, overview);
  const [shownAs, setShownAs] = useKept<ShownAs>("comparisons:components:shownAs", "graph");
  // The two sides drawn: the baseline and the side in focus, until a line is picked on the picture; the page's own
  // choice of either (another baseline, another side in focus, other sides) is shown again.
  const first: Pair = [answer.baseline, focus];
  const of = `${first.join()}:${answer.sides.map((side) => side.name).join()}`;
  const [line, setLine] = useState<{ of: string; pair: Pair } | null>(null);
  const pair = line?.of === of ? line.pair : first;
  const own = pair[0] === first[0] && pair[1] === first[1];
  const [selected, setSelected] = useState<string | null>(null);
  // What is picked of "what varies": the component selected, where the sides do not agree on it.
  const varying = (id: string | null) => {
    const node = id === null ? undefined : compared?.nodes.find((each) => each.id === id);
    return node ? answer.components.findIndex((entry) => entry.component === componentOf(node)) : -1;
  };
  const [pickedEntry, setPickedEntry] = useState<number | null>(null);
  const entry = pickedEntry === null ? undefined : answer.components[pickedEntry];
  const pick = (index: number | null) => {
    setPickedEntry(index);
    const picked = index === null ? undefined : answer.components[index];
    setSelected(picked && compared ? nodeOf(compared, picked.component, pair) : null);
  };
  const select = (id: string | null) => {
    setSelected(id);
    const at = varying(id);
    setPickedEntry(at < 0 ? null : at);
  };
  const same = compared ? sameEverywhere(compared) : null;
  // The two files' text can be compared where both sides' components were read from a file (not from a run).
  const [left, right] = pair.map((side) => compared?.read_from[side] ?? null);
  const files = left && right && left !== right && left.startsWith("file:") && right.startsWith("file:") ? { left, right } : null;
  const against = <><Swatch colour={colours[pair[0]]!} />{labels[pair[0]]} <span className="mo-dim">against</span> <Swatch colour={colours[pair[1]]!} />{labels[pair[1]]}</>;

  return (
    <section className="mo-panel cc" aria-label="The components of the sides">
      <div className="mo-panel-head">
        <span className="mo-title">Components</span>
        <span className="mo-note" style={{ flex: 1 }}>
          {compared ? `${plural(compared.nodes.length, "component")} among ${count} sides${same ? ` · ${same.length} the same on every side` : ""}` : ""}
        </span>
        <SegmentedControl size="xs" aria-label="The components shown as" value={shownAs} onChange={(value) => setShownAs(value as ShownAs)}
          data={[{ value: "graph", label: "Graph" }, { value: "table", label: "Table" }]} />
      </div>
      {count > 2 && (
        <div className="cc-all">
          <div>
            <div className="mo-title">The sides · each joined to those it differs least from</div>
            <SidesPicture read={read} lines={nearestLines(answer.differences, count)} pair={pair} onPair={(next) => setLine({ of, pair: next })}
              groups={entry ? { name: entry.component ?? SESSION_SETTINGS, groups: entry.groups, lacking: entry.lacking } : null} />
            <div className="mo-dim cc-key">on a line: how many settings apart · a line picked: its two sides below · dashed: never run</div>
          </div>
          <div>
            <div className="mo-title">What varies · who agrees</div>
            <WhatVaries read={read} picked={pickedEntry} onPick={pick} same={same ? same.length : null} />
          </div>
        </div>
      )}
      {compared && compared.problems.length > 0 && (
        <ul className="mo-dim cc-notes" aria-label="Notes on the components">
          {compared.problems.map((problem) => <li key={problem}>{problem}</li>)}
        </ul>
      )}
      {shownAs === "table" ? <ComponentsTable read={read} same={same} /> : (
        <>
          {count > 2 && (
            <div className="cc-shown" aria-label="The two sides drawn">
              <b>{against}</b>
              <span className="mo-dim"> · {own ? "the baseline and the side in focus" : "the two sides of the line picked"}</span>
              {!own && <> · <button type="button" className="mo-link" onClick={() => setLine(null)}>the baseline and the side in focus again</button></>}
            </div>
          )}
          {compared ? <PairDrawing read={read} compared={compared} pair={pair} selected={selected} onSelected={select} />
            : error ? <div className="mo-dim" role="alert">The components cannot be read: {error.message}</div>
              : pending ? <div className="mo-dim">reading the components…</div> : null}
        </>
      )}
      {files && <TextDifference {...files} />}
    </section>
  );
}
