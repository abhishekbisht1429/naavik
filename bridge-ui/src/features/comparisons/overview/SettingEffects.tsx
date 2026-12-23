/** What each setting does: a panel per setting some configurations differ
 * in alone; a dot per such configuration at its score (growing upwards, as
 * every axis of the page; the outcome named over it, with which way is better)
 * over the setting's values, a line joining each pair (the rest held equal);
 * which value is ahead in most of its pairs (in how many past the noise), and
 * by how much at the median. A dot clicked selects its configuration. */

import { useMemo } from "react";

import { type EffectPanel, settingEffects } from "./effects";
import { type Overview, scoreColour, scoreFormat, scoreRange, scoring, shortText, valueNames, valueText } from "./overview";
import { plural } from "../../missions/describe";

const BACKGROUND = "#05060b";
const DIM = "#7f8bb0";
const MONO = "var(--mantine-font-family-monospace)";
const [WIDTH, HEIGHT] = [300, 168];
const [LEFT, RIGHT, TOP, BOTTOM] = [52, 46, 24, 26];
/** A value's label under its line: a 10.5px monospace character's width, in the drawing's units, and the fewest
 * characters a label shows before every other one is left out. */
const [CHARACTER, FEWEST] = [6.4, 6];

/** Which of `count` values along the bottom are labelled (every `every`th) and in how many characters (`room`), so
 * that labels never run into each other. */
function tickLabels(count: number): { every: number; room: number } {
  const spacing = count > 1 ? (WIDTH - LEFT - RIGHT) / (count - 1) : WIDTH;
  const every = Math.max(1, Math.ceil((FEWEST * CHARACTER) / spacing));
  return { every, room: Math.min(13, Math.max(3, Math.floor((spacing * every) / CHARACTER) - 1)) };
}

export interface SettingEffectsProps {
  overview: Overview;
  names: readonly string[];
  selected: number | null;
  onSelect: (index: number) => void;
  /** The configurations lit (a launch hovered): the rest fade; null: all shown. */
  lit: ReadonlySet<number> | null;
}

export function SettingEffects({ overview, names, selected, onSelect, lit }: SettingEffectsProps) {
  const panels = useMemo(() => settingEffects(overview), [overview]);
  if (!panels.length) {
    return <div className="mo-dim" style={{ fontSize: 12.5, padding: "6px 2px" }}>No two configurations differ in one setting alone: nothing to pair.</div>;
  }
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 12 }}>
      {panels.map((panel) => <Panel key={panel.level} panel={panel} overview={overview} names={names} selected={selected} onSelect={onSelect} lit={lit} />)}
    </div>
  );
}

function Panel({ panel, overview, names, selected, onSelect, lit }: SettingEffectsProps & { panel: EffectPanel }) {
  const range = scoreRange(overview);
  const format = scoreFormat(overview.configurations.flatMap((configuration) => (configuration.score ? [configuration.score.mean] : [])));
  // The least at the bottom, as on every axis of the page (which way is better: said over it), every panel alike.
  const [least, most] = range ? [Math.min(range.worst, range.best), Math.max(range.worst, range.best)] : [0, 1];
  const pad = (most - least) * 0.1 || Math.abs(most) * 0.05 || 1;
  const y = (value: number) => {
    const [low, high] = [least - pad, most + pad];
    return TOP + (1 - (value - low) / (high - low)) * (HEIGHT - TOP - BOTTOM);
  };
  const by = scoring(overview);
  const ticks = range ? (least === most ? [least] : [least, (least + most) / 2, most]) : [];
  const labels = tickLabels(panel.values.length);
  const x = (at: number) => (panel.values.length === 1 ? WIDTH / 2 : LEFT + (at / (panel.values.length - 1)) * (WIDTH - LEFT - RIGHT));
  const placed = new Map(panel.dots.map((dot) => [dot.configuration, dot.at]));
  const score = (index: number) => overview.configurations[index]?.score?.mean ?? null;
  const faded = (index: number) => lit !== null && !lit.has(index);
  // The winner's gain as the outcome moves: down for one a lower value of is better.
  const moved = panel.gain === null ? null : scoring(overview)?.higher_is_better === false ? -panel.gain : panel.gain;
  // Ahead by the means; said apart, those of them past the noise (where any is known).
  const past = panel.winner && overview.seed_spread && panel.clear < panel.winner.wins ? `, ${panel.clear} past the noise` : "";
  const text = useMemo(() => valueNames(overview), [overview]);
  return (
    <div className="mo-subpanel" role="group" aria-label={`What ${panel.name} does`}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 13 }}>{panel.name}</div>
          <div className="mo-dim" style={{ fontSize: 11.5 }} aria-label={`${panel.name} in its pairs`}
            title={panel.winner ? valueText(panel.winner.value) : undefined}>
            {panel.winner
              ? `${shortText(text(panel.winner.value), 24)} better in ${panel.winner.wins} of ${plural(panel.winner.of, "pair")}${past}`
              : `${plural(panel.pairs.length, "pair")}, none told apart`}
          </div>
        </div>
        {moved !== null && (
          <span className="mo-mono" style={{ color: "#5ce1ff", fontWeight: 700, fontSize: 13 }} aria-label={`${panel.name} gain`}
            title="the median over its pairs">{moved < 0 ? "−" : "+"}{format(Math.abs(moved))}</span>
        )}
      </div>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width="100%" role="img" aria-label={`${panel.name}: a dot per configuration at its score, a line per pair`}>
        {by && (
          <text x={4} y={11} fontSize={10} fill={DIM} fontFamily={MONO} aria-label={`Up the side: ${by.tag}, ${by.higher_is_better ? "higher" : "lower"} is better`}>
            {`y: ${shortText(by.tag, 18)} · ${by.higher_is_better ? "higher is better ↑" : "lower is better ↓"}`}
          </text>
        )}
        {ticks.map((value) => (
          <g key={`tick-${value}`}>
            <line x1={LEFT - 8} x2={WIDTH - RIGHT + 8} y1={y(value)} y2={y(value)} stroke="#141b30" />
            <text x={LEFT - 12} y={y(value) + 3.5} fontSize={9.5} fill={DIM} textAnchor="end" fontFamily={MONO}>{format(value)}</text>
          </g>
        ))}
        {panel.values.map((value, at) => (
          <g key={`value-${at}`}>
            <line x1={x(at)} x2={x(at)} y1={TOP} y2={HEIGHT - BOTTOM} stroke="#1c2540" />
            {at % labels.every === 0 && (
              <text x={x(at)} y={HEIGHT - 8} fontSize={10.5} fill={DIM} textAnchor="middle" fontFamily={MONO}>
                {shortText(text(value), labels.room)}
                <title>{valueText(value)}</title>
              </text>
            )}
          </g>
        ))}
        {panel.pairs.map((pair) => {
          const [a, b] = [score(pair.a), score(pair.b)];
          if (a === null || b === null) return null;
          return (
            <line key={`pair-${pair.link}`} x1={x(placed.get(pair.a)!)} y1={y(a)} x2={x(placed.get(pair.b)!)} y2={y(b)}
              stroke={pair.better === null ? "#4b5573" : "#8fa3e0"} strokeOpacity={faded(pair.a) && faded(pair.b) ? 0.12 : 0.75}
              strokeWidth={1.3} strokeDasharray={pair.better === null ? "3 3" : undefined} />
          );
        })}
        {panel.dots.map(({ configuration, at }) => {
          const value = score(configuration);
          if (value === null) return null;
          const chosen = selected === configuration;
          return (
            <g key={`dot-${configuration}`} role="button" tabIndex={0} aria-label={`${names[configuration]} ${format(value)}`} aria-pressed={chosen}
              style={{ cursor: "pointer", outline: "none" }} opacity={faded(configuration) ? 0.2 : 1}
              onClick={() => onSelect(configuration)}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(configuration); } }}>
              <title>{`${names[configuration]} · ${text(panel.values[at])} · ${format(value)}`}</title>
              <circle cx={x(at)} cy={y(value)} r={5.5} fill={range ? scoreColour(value, range.worst, range.best) : DIM}
                stroke={chosen ? "#ffffff" : BACKGROUND} strokeWidth={chosen ? 2 : 1.5} />
            </g>
          );
        })}
      </svg>
    </div>
  );
}
