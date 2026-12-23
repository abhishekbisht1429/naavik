/** Training vs analysis: a dot per configuration both scored by its runs'
 * own outcome (across) and analysed (up: the analysis scoring the page, else
 * the first analysed), at its latest checkpoint analysed or its best; which
 * is best by the analysis and where its runs' own outcome ranks it. A dot
 * clicked selects its configuration. */

import { useMemo } from "react";

import {
  analysedFormat, bestByAnalysis, higherIsBetter, ordinal, shownEntry, trainingVsAnalysis,
} from "./analyses";
import { BEST_COLOUR, type Overview, scoreFormat } from "./overview";
import { entryName, entryShort, entryTitle } from "./analysisNames";

const DIM = "#7f8bb0";
const DOT = "#c9a2ff";
const MONO = "var(--mantine-font-family-monospace)";
const [WIDTH, HEIGHT] = [1300, 300];
const [LEFT, RIGHT, TOP, BOTTOM] = [64, 24, 22, 34];

export interface TrainingVsAnalysisProps {
  overview: Overview;
  names: readonly string[];
  selected: number | null;
  onSelect: (index: number) => void;
  lit: ReadonlySet<number> | null;
}

export function TrainingVsAnalysis({ overview, names, selected, onSelect, lit }: TrainingVsAnalysisProps) {
  const entry = shownEntry(overview);
  const described = entry === null ? undefined : overview.analysis_entries[entry];
  const checkpoint = (overview.analysis?.checkpoint ?? "latest") as "latest" | "best";
  const higher = overview.analysis?.higher_is_better ?? (described ? higherIsBetter(described.quantity) : true);
  const paired = useMemo(() => (entry === null ? [] : trainingVsAnalysis(overview, entry, checkpoint, higher)),
    [overview, entry, checkpoint, higher]);
  const outcome = overview.outcome;
  if (entry === null || !described || !outcome) {
    return <div className="mo-dim" style={{ fontSize: 12.5, padding: "6px 2px" }}>No configuration is both scored by its runs and analysed.</div>;
  }
  const ran = overview.configurations.filter((configuration) => configuration.experiments.length > 0).length;
  if (!paired.length) {
    return <div className="mo-dim" style={{ fontSize: 12.5, padding: "6px 2px" }}>No configuration analysed by {entryShort(overview, described)} has a finished run with {outcome.tag}.</div>;
  }
  const best = bestByAnalysis(paired, higher, outcome.higher_is_better);
  const xs = paired.map((item) => item.training);
  const ys = paired.map((item) => item.analysis);
  const span = (values: number[]) => {
    const [low, high] = [Math.min(...values), Math.max(...values)];
    const pad = (high - low || Math.abs(high) || 1) * 0.1;
    return [low - pad, high + pad] as const;
  };
  const [x0, x1] = span(xs);
  const [y0, y1] = span(ys);
  const x = (value: number) => LEFT + ((value - x0) / (x1 - x0)) * (WIDTH - LEFT - RIGHT);
  const y = (value: number) => TOP + (1 - (value - y0) / (y1 - y0)) * (HEIGHT - TOP - BOTTOM);
  const xFormat = scoreFormat(xs);
  const yFormat = analysedFormat(overview, entry);
  const ticks = (low: number, high: number) => [0.1, 0.5, 0.9].map((share) => low + share * (high - low));
  const faded = (index: number) => lit !== null && !lit.has(index);
  const quantity = `${described.quantity}${overview.analysis?.part ? ` [${overview.analysis.part}]` : ""}`;
  const named = entryName(overview, described);
  return (
    <div role="group" aria-label="Training vs analysis">
      <div className="mo-dim" style={{ fontSize: 11.5, marginBottom: 4 }} title={entryTitle(overview, described)}>
        A dot per configuration both trained and analysed ({paired.length} of {ran})
        {best && (
          <>{" · "}<span style={{ color: "#c8d3f5" }} aria-label="Best by the analysis">
            {names[best.configuration]}: best by {described.quantity}, {best.rank === 1 ? `best by ${outcome.tag} too` : `${ordinal(best.rank)} by ${outcome.tag}`}
          </span></>
        )}
      </div>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width="100%" style={{ display: "block" }}>
        {ticks(y0, y1).map((tick) => (
          <g key={`y${tick}`}>
            <line x1={LEFT} x2={WIDTH - RIGHT} y1={y(tick)} y2={y(tick)} stroke="#141b2c" />
            <text x={LEFT - 8} y={y(tick) + 4} fontSize={11} fill={DIM} textAnchor="end" fontFamily={MONO}>{yFormat(tick)}</text>
          </g>
        ))}
        {ticks(x0, x1).map((tick) => (
          <text key={`x${tick}`} x={x(tick)} y={HEIGHT - 12} fontSize={11} fill={DIM} textAnchor="middle" fontFamily={MONO}>{xFormat(tick)}</text>
        ))}
        <line x1={LEFT} x2={LEFT} y1={TOP} y2={HEIGHT - BOTTOM} stroke="#2a3350" />
        <line x1={LEFT} x2={WIDTH - RIGHT} y1={HEIGHT - BOTTOM} y2={HEIGHT - BOTTOM} stroke="#2a3350" />
        <text x={LEFT + 6} y={TOP - 8} fontSize={11} fill={DIM}>
          <title>{entryTitle(overview, described)}</title>
          ↑ {quantity}{named === "as written" ? "" : ` · ${named}`} · analysis, {checkpoint} checkpoint · {higher ? "higher" : "lower"} is better
        </text>

        {paired.map((item) => {
          const [cx, cy] = [x(item.training), y(item.analysis)];
          const name = names[item.configuration] ?? "?";
          return (
            <g key={item.configuration} role="button" tabIndex={0} opacity={faded(item.configuration) ? 0.18 : 1} style={{ cursor: "pointer" }}
              aria-label={`${name}: ${outcome.tag} ${xFormat(item.training)}, ${described.quantity} ${yFormat(item.analysis)}`}
              aria-pressed={selected === item.configuration}
              onClick={() => onSelect(item.configuration)}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") onSelect(item.configuration); }}>
              <circle cx={cx} cy={cy} r={12} fill="transparent" />
              {selected === item.configuration && <circle cx={cx} cy={cy} r={10} fill="none" stroke="#fff" strokeWidth={1.4} />}
              <circle cx={cx} cy={cy} r={6} fill="#090b14" stroke={best?.configuration === item.configuration ? BEST_COLOUR : DOT} strokeWidth={2} />
              <text x={cx + 11} y={cy + 4} fontSize={11} fill="#c8d3f5" fontWeight={700} fontFamily={MONO}>{name}</text>
            </g>
          );
        })}
      </svg>
      <div className="mo-dim" style={{ fontSize: 11, textAlign: "right" }}>
        {outcome.tag} · training · {outcome.higher_is_better ? "higher" : "lower"} is better →
      </div>
    </div>
  );
}
