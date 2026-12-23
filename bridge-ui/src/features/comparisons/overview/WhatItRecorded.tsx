/** What an analysis mission's analyses recorded, of the configuration selected: every quantity, not only the
 * outcome: its kind and how it is read, its value along the checkpoints analysed (and its latest), and a family's
 * or tensor's entries at each checkpoint as a grid. */

import { useDomain } from "../../../api/hooks";
import type { Model } from "../../../api/models";
import { stepText } from "./analyses";
import { scoreFormat } from "./overview";

type Quantity = Model<"RecordedQuantityView">;

const MONO = "var(--mantine-font-family-monospace)";

export function WhatItRecorded({ file, experiments, name, outcome }: {
  /** The analysis mission file; null: the experiments' launches, of any file. */
  file: string | null; experiments: readonly string[]; name: string; outcome: string | null;
}) {
  const recorded = useDomain("/api/v1/missions/overview/recorded", { params: { query: { ...(file ? { file } : {}), experiment: [...experiments] } } },
    { refetchOnWindowFocus: false, enabled: experiments.length > 0 });
  if (!experiments.length) return <div className="mo-dim" style={{ fontSize: 12.5 }}>{name} has no analysis experiment: nothing recorded.</div>;
  if (recorded.isPending) return <div className="mo-dim" style={{ fontSize: 12.5 }}>reading what {name}'s analyses recorded…</div>;
  if (recorded.isError) return <div className="mo-dim" style={{ fontSize: 12.5 }}>what its analyses recorded cannot be read</div>;
  const quantities = recorded.data.quantities;
  if (!quantities.length) return <div className="mo-dim" style={{ fontSize: 12.5 }}>Nothing its analyses recorded is here: fetch its launches to read it.</div>;
  return (
    <div role="group" aria-label={`What ${name}'s analyses recorded`} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {quantities.map((quantity) => <Recorded key={quantity.name} quantity={quantity} outcome={quantity.name === outcome} />)}
      <div className="mo-dim" style={{ fontSize: 11.5 }}>
        On the graph: one entry of one quantity at a time (the Outcome picker); here, every quantity at every checkpoint analysed.
      </div>
    </div>
  );
}

function Recorded({ quantity, outcome }: { quantity: Quantity; outcome: boolean }) {
  const format = scoreFormat(quantity.points.map(([, value]) => value));
  const last = quantity.points.length ? quantity.points[quantity.points.length - 1]! : null;
  const read = quantity.role === "progress" ? `role: progress → ${quantity.field ?? "last"}` : `over its samples → ${quantity.field ?? "mean"}`;
  const entries = quantity.entries ? ` · ${quantity.entries} ${quantity.kind === "family" ? "keys" : "entries"} → one, or their mean` : "";
  return (
    <div className="mo-recorded" aria-label={`${quantity.name} recorded`}>
      <div style={{ minWidth: 0 }}>
        <div>
          <span className="mo-mono" style={{ fontWeight: 700, color: "#fff" }}>{quantity.name}</span>
          {outcome && <span className="mo-badge" style={{ marginLeft: 8, color: "#f5b76b", borderColor: "#f5b76b" }}>outcome</span>}
        </div>
        <div className="mo-dim" style={{ fontSize: 11.5 }}>{quantity.kind}{entries} · {read}</div>
        {quantity.grid.length > 0 && (
          <div className="mo-dim" style={{ fontSize: 11.5 }}>
            here: {quantity.grid.length < quantity.entries ? `its first ${quantity.grid.length}` : "every one"} × every checkpoint
          </div>
        )}
        {quantity.problem && <div className="mo-dim" style={{ fontSize: 11.5 }}>{quantity.problem}</div>}
      </div>
      {quantity.grid.length > 0
        ? <Grid quantity={quantity} />
        : <Sparkline points={quantity.points} colour={outcome ? "#f5b76b" : "#8fb4ff"} label={`${quantity.name} along training`} />}
      <span className="mo-mono" style={{ fontWeight: 700, textAlign: "right" }} aria-label={`${quantity.name} at the latest checkpoint`}>
        {last ? `${quantity.grid.length ? "mean " : ""}${format(last[1])}` : "–"}
      </span>
    </div>
  );
}

function Sparkline({ points, colour, label }: { points: readonly (readonly [number, number])[]; colour: string; label: string }) {
  const [width, height, pad] = [180, 40, 5];
  if (!points.length) return <span />;
  const xs = points.map(([iteration]) => iteration);
  const ys = points.map(([, value]) => value);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const x = (iteration: number) => pad + (x1 === x0 ? 0.5 : (iteration - x0) / (x1 - x0)) * (width - 2 * pad);
  const y = (value: number) => pad + (1 - (y1 === y0 ? 0.5 : (value - y0) / (y1 - y0))) * (height - 2 * pad);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={label}>
      <path d={points.map(([iteration, value], at) => `${at ? "L" : "M"}${x(iteration).toFixed(1)},${y(value).toFixed(1)}`).join(" ")}
        fill="none" stroke={colour} strokeWidth={1.6} />
      {points.map(([iteration, value]) => <circle key={iteration} cx={x(iteration)} cy={y(value)} r={2.2} fill={colour} />)}
    </svg>
  );
}

/** A family's or tensor's entries (rows) at each checkpoint (columns), the value one blue, darker the lower. */
function Grid({ quantity }: { quantity: Quantity }) {
  const values = quantity.grid.flatMap(([, row]) => row.filter((value): value is number => value !== null));
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const [cell, row, left, bottom] = [Math.max(14, Math.floor(150 / Math.max(1, quantity.iterations.length))), 7, 22, 14];
  const width = left + cell * quantity.iterations.length;
  const height = row * quantity.grid.length + bottom;
  const shade = (value: number) => {
    const share = high === low ? 0.5 : (value - low) / (high - low);
    const [from, to] = [[22, 36, 63], [124, 196, 255]];
    return `rgb(${from.map((part, index) => Math.round(part + (to[index]! - part) * share)).join(",")})`;
  };
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img"
      aria-label={`${quantity.name}: ${quantity.grid.length} entries at ${quantity.iterations.length} checkpoints`}>
      {quantity.grid.map(([entry, cells], rowAt) => (
        <g key={entry}>
          {cells.map((value, column) => (value === null ? null : (
            <rect key={column} x={left + column * cell + 1} y={rowAt * row + 0.5} width={cell - 2} height={row - 1} fill={shade(value)}>
              <title>{`${entry} at ${stepText(quantity.iterations[column]!)}: ${value}`}</title>
            </rect>
          )))}
        </g>
      ))}
      <text x={left - 4} y={7} fontSize={8} fill="#7f8bb0" textAnchor="end" fontFamily={MONO}>0</text>
      <text x={left - 4} y={row * quantity.grid.length} fontSize={8} fill="#7f8bb0" textAnchor="end" fontFamily={MONO}>
        {quantity.grid.length - 1}
      </text>
      {quantity.iterations.map((iteration, column) => (
        <text key={iteration} x={left + column * cell + cell / 2} y={height - 3} fontSize={8} fill="#7f8bb0" textAnchor="middle" fontFamily={MONO}>
          {stepText(iteration)}
        </text>
      ))}
    </svg>
  );
}
