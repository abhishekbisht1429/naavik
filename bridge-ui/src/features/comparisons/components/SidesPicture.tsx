/** Every side on one picture, where more than two are compared: each joined to the side (or sides) it differs
 * least from, how many settings apart on the line. A line picked shows its two sides in the drawing below; the
 * baseline and the side in focus are marked, a side nobody ran is hollow, and a side with runs says its best
 * score. With a component picked (of "what varies"), the sides wear its groups' colours: those that agree on it
 * the same one, a side without it none. */

import type { KeyboardEvent } from "react";

import { plural } from "../../missions/describe";
import type { SidesRead } from "../overview/sidesCompared";
import type { Pair, SidesLine } from "./compared";

/** The picture's own size (it is drawn as wide as its panel), and the ellipse the sides stand on. */
const [WIDTH, HEIGHT] = [560, 240];
const ELLIPSE = { x: WIDTH / 2, y: HEIGHT / 2, rx: 150, ry: 72 };
const DOT = 9;
/** Where along a line its number stands: off its middle, so two lines crossing there keep theirs apart. */
const NUMBER_AT = 0.42;

/** The groups of a component picked: the sides that agree on it, those without it, and what it is called. */
export interface GroupsShown {
  name: string;
  groups: readonly (readonly number[])[];
  lacking: readonly number[];
}

function placeOf(side: number, count: number): { x: number; y: number } {
  // From the top left round: the first side is read first.
  const angle = -0.75 * Math.PI + (2 * Math.PI * side) / count;
  return { x: ELLIPSE.x + ELLIPSE.rx * Math.cos(angle), y: ELLIPSE.y + ELLIPSE.ry * Math.sin(angle) };
}

export function SidesPicture({ read, lines, pair, onPair, groups }: {
  read: SidesRead; lines: readonly SidesLine[];
  /** The two sides the drawing below shows. */
  pair: Pair; onPair: (pair: Pair) => void;
  groups: GroupsShown | null;
}) {
  const { answer, labels, colours, focus } = read;
  const count = answer.sides.length;
  const shown = (line: SidesLine) => pair.includes(line.a) && pair.includes(line.b);
  const pick = (line: SidesLine) => onPair(line.b === answer.baseline ? [line.b, line.a] : [line.a, line.b]);
  // A group's colour: its first side's; a side alone on the component keeps its own.
  const groupOf = (side: number) => groups?.groups.find((members) => members.includes(side));
  const agreed = (side: number) => {
    if (!groups) return "";
    const mine = groupOf(side);
    if (!mine) return groups.lacking.includes(side) ? `, without ${groups.name}` : "";
    const others = mine.filter((other) => other !== side).map((other) => labels[other]);
    return others.length ? `, agrees with ${others.join(", ")} on ${groups.name}` : `, alone on ${groups.name}`;
  };

  return (
    <svg className="cc-sides" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="group" aria-label="The sides, each joined to those it differs least from">
      {lines.map((line) => {
        const [from, to] = [placeOf(line.a, count), placeOf(line.b, count)];
        const at = { x: from.x + (to.x - from.x) * NUMBER_AT, y: from.y + (to.y - from.y) * NUMBER_AT };
        const said = `${labels[line.a]} and ${labels[line.b]}: ${plural(line.apart, "setting")} apart`;
        const keyed = (event: KeyboardEvent) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(line); } };
        return (
          <g key={`${line.a}-${line.b}`} className="cc-sides-line" role="button" tabIndex={0} aria-label={said} aria-pressed={shown(line)}
            onClick={() => pick(line)} onKeyDown={keyed}>
            <title>{said}: show these two below</title>
            <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} className="cc-sides-reach" />
            <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} className="cc-sides-stroke" />
            <rect x={at.x - 11} y={at.y - 9} width={22} height={18} rx={9} />
            <text x={at.x} y={at.y + 4} textAnchor="middle">{line.apart}</text>
          </g>
        );
      })}
      {answer.sides.map((side, index) => {
        const { x, y } = placeOf(index, count);
        const best = side.best === null || side.best === undefined ? null : answer.cells[side.best]?.score;
        const ran = side.experiments.length > 0;
        const marks = [index === answer.baseline ? "baseline" : null, index === focus && index !== answer.baseline ? "in focus" : null].filter(Boolean);
        const mine = groupOf(index);
        const fill = mine ? colours[mine[0]!]! : "var(--mo-panel, #0a0e18)";
        // Its name outside the ellipse: left of a side on the left, right of one on the right.
        const left = x < ELLIPSE.x;
        const under = [ran ? (best ? `best ${read.format(best.mean)}` : "no score") : "never run", ...marks];
        return (
          <g key={side.name} role="img" data-shown={pair.includes(index) || undefined} aria-label={`${[labels[index], ...under].join(", ")}${agreed(index)}`}>
            <circle cx={x} cy={y} r={DOT} fill={fill} stroke={groups && !mine ? "var(--mo-faint, #4b5573)" : colours[index]}
              strokeDasharray={ran ? undefined : "3 3"} className="cc-sides-dot" />
            <text x={x + (left ? -1 : 1) * (DOT + 8)} y={y - 1} textAnchor={left ? "end" : "start"} className="cc-sides-name">{labels[index]}</text>
            <text x={x + (left ? -1 : 1) * (DOT + 8)} y={y + 12} textAnchor={left ? "end" : "start"} className="cc-sides-under">{under.join(" · ")}</text>
          </g>
        );
      })}
    </svg>
  );
}
