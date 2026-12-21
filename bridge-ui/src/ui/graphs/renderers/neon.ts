/** What every graph layout draws alike in the neon look: a dot (`paintNeonDot`), a ring's outline and name by its
 * depth (`RING_STYLES`), the words said beside the pointer and the light going out from the page the reader is at
 * (`overDrawing`), and how near the pointer must be to touch something (`TOUCH`). */
import type { SceneDot, SceneLook } from "../scene";

/** How near (in screen pixels) the pointer must be to a dot's edge, a line or a ring's outline to touch it. */
export const TOUCH = 5;

/** The type a dot's name is written in. */
export const NAME_FONT = "12px ui-monospace, SFMono-Regular, Menlo, monospace";

/** A ring's outline and name by its depth (outermost first; the last for any deeper): inside, thinner and fainter, its
 * name in smaller, lighter type. `size`: the type's, in pixels. */
export const RING_STYLES = [
  { line: 2, outline: 0.95, glow: 14, font: "600 12px ui-sans-serif, system-ui, sans-serif", size: 12, name: 1 },
  { line: 1.4, outline: 0.75, glow: 9, font: "500 11px ui-sans-serif, system-ui, sans-serif", size: 11, name: 0.85 },
  { line: 1, outline: 0.6, glow: 6, font: "400 10px ui-sans-serif, system-ui, sans-serif", size: 10, name: 0.75 },
] as const;

export const ringStyle = (depth: number) => RING_STYLES[Math.min(depth, RING_STYLES.length - 1)]!;

const PULSE_MS = 1800;

/** Whether the reader asked for less motion. */
export const lessMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** `colour` (#rrggbb) at `opacity`. */
export function alpha(colour: string, opacity: number): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

/** A dot at (x, y), `radius` across on the screen: a glow round it, a ring in its colour (dashed when something is
 * missing), a small dot at its middle saying its state, a red ring when something is wrong with it and a white one when
 * lit or the page the reader is at; faint when dimmed. `hot`: hovered; `fine`: a small dot's ring thinner, as wide as
 * half its radius (a drawing of many tiny dots).
 *
 * A neon tube bent into a ring: its colour round a thin white-hot core, a halo outside it fading to nothing, a glow
 * just inside it, the inside dark; brighter, wider and filled when hovered. Its glows are drawn as light is added, so
 * overlapping halos brighten; the ring in its own colour, so two alike are told apart. The glows are gradient fills,
 * not wide strokes: with light added, Safari on macOS drew strokes that follow one another with the first one's width
 * and colour (dull 7 px bands), and drew these fills right (checked in the user's Safari). No canvas blur: too slow. */
export function paintNeonDot(context: CanvasRenderingContext2D, x: number, y: number, radius: number, scene: SceneDot,
  hot: boolean, look: SceneLook, fine = false): void {
  const colour = scene.colour;
  context.save();
  context.globalAlpha = scene.dimmed ? 0.18 : 1;
  context.globalCompositeOperation = "lighter";
  const reach = hot || scene.mark === "here" ? 16 : scene.lit || scene.mark ? 12 : 9;
  const halo = context.createRadialGradient(x, y, radius, x, y, radius + reach);
  halo.addColorStop(0, alpha(colour, hot ? 0.7 : 0.55));
  halo.addColorStop(0.3, alpha(colour, hot ? 0.3 : 0.2));
  halo.addColorStop(1, alpha(colour, 0));
  context.beginPath();
  context.arc(x, y, radius + reach, 0, 2 * Math.PI);
  context.arc(x, y, radius, 0, 2 * Math.PI, true);
  context.fillStyle = halo;
  context.fill();
  const inside = context.createRadialGradient(x, y, Math.max(0, radius - 3), x, y, radius);
  // One marked is filled, unless its middle says its state.
  const filled = scene.mark !== undefined && scene.centreDot === null;
  inside.addColorStop(0, alpha(colour, hot ? 0.6 : filled ? 0.35 : 0.05));
  inside.addColorStop(1, alpha(colour, hot ? 0.85 : filled ? 0.6 : 0.4));
  context.beginPath();
  context.arc(x, y, radius, 0, 2 * Math.PI);
  context.fillStyle = inside;
  context.fill();
  // Not added to the glows under it: that washes the ring's colour out, and two alike look the same.
  context.globalCompositeOperation = "source-over";
  if (scene.dashed) context.setLineDash([3, 3]);
  context.strokeStyle = colour;
  context.lineWidth = fine ? Math.min(2.2, Math.max(0.8, radius / 2)) : 2.2;
  context.stroke();
  context.strokeStyle = "rgba(255, 255, 255, 0.45)";
  context.lineWidth = 0.6;
  context.stroke();
  context.setLineDash([]);
  context.globalCompositeOperation = "lighter";
  if (scene.centreDot) {
    const centre = Math.max(1.6, radius * 0.5);
    // Whole, or its left half and its right half.
    const parts = typeof scene.centreDot === "string" ? [[scene.centreDot, 0, 2 * Math.PI] as const]
      : [[scene.centreDot[0], Math.PI / 2, Math.PI * 1.5] as const, [scene.centreDot[1], -Math.PI / 2, Math.PI / 2] as const];
    for (const [part, from, to] of parts) {
      for (const [out, opacity] of [[centre * 1.9, 0.25], [centre, 1]] as const) {
        context.beginPath();
        context.moveTo(x, y);
        context.arc(x, y, out, from, to);
        context.closePath();
        context.fillStyle = alpha(part, opacity);
        context.fill();
      }
    }
  }
  context.globalCompositeOperation = "source-over";
  let outer = radius + 1;
  if (scene.wrong) {
    outer += 3;
    context.beginPath();
    context.arc(x, y, outer, 0, 2 * Math.PI);
    context.strokeStyle = look.wrong;
    context.lineWidth = 2;
    context.stroke();
  }
  if (scene.lit || scene.mark === "here") {
    context.beginPath();
    context.arc(x, y, outer + 3, 0, 2 * Math.PI);
    context.strokeStyle = "rgba(255, 255, 255, 0.9)";
    context.lineWidth = 1.5;
    context.stroke();
  }
  context.restore();
}

/** What is laid over a drawing's canvas: the words said beside the pointer, and the light going out from the dot of
 * the page the reader is at (over the canvas, so that it is not all painted again for each step of it). */
export interface OverDrawing {
  /** Says `lines` (the first in bold) beside (x, y), kept inside the drawing; null: says nothing. */
  say: (lines: string[] | null, x?: number, y?: number) => void;
  /** Shows the light at (x, y) in `colour`; null: none. */
  pulseAt: (at: { x: number; y: number; colour: string } | null) => void;
  /** A turning arc round each of these dots (`id`'s, at (x, y), `radius` across on the screen), in its `colour`; faint
   * round a dimmed one; none round one out of sight. Dots whose arcs would overlap (close together, zoomed out) have one
   * arc round them all. */
  busyAt: (dots: BusyDot[]) => void;
  /** The look they are said and lit in. */
  setLook: (look: SceneLook | null) => void;
  remove: () => void;
}

/** A dot at work, where the drawing shows it. */
export interface BusyDot { id: string; x: number; y: number; radius: number; colour: string; dimmed: boolean }

/** How long a busy dot's arc takes to turn once. */
const BUSY_TURN_MS = 1400;
/** The least radius of a busy dot's arc on the screen, so it is seen zoomed out. */
const BUSY_LEAST_RADIUS = 9;

/** The arcs round busy dots: each dot's own, those that would overlap made one round them all (and again, till none
 * overlaps). */
function busyArcs(dots: BusyDot[]): { ids: string[]; x: number; y: number; radius: number; colour: string; dimmed: boolean }[] {
  let arcs = dots.map((dot) => ({ ids: [dot.id], x: dot.x, y: dot.y, radius: Math.max(dot.radius + 5, BUSY_LEAST_RADIUS),
    colour: dot.colour, dimmed: dot.dimmed }));
  for (let round = 0; round < 8; round += 1) {
    // Each arc's group: those it overlaps, and theirs.
    const group = arcs.map((_, at) => at);
    const head = (at: number): number => (group[at] === at ? at : (group[at] = head(group[at]!)));
    arcs.forEach((one, at) => arcs.forEach((other, next) => {
      if (next > at && Math.hypot(one.x - other.x, one.y - other.y) < one.radius + other.radius) group[head(next)] = head(at);
    }));
    const groups = new Map<number, typeof arcs>();
    arcs.forEach((arc, at) => groups.set(head(at), [...(groups.get(head(at)) ?? []), arc]));
    if (groups.size === arcs.length) break;
    arcs = [...groups.values()].map((members) => {
      if (members.length === 1) return members[0]!;
      const x = members.reduce((sum, arc) => sum + arc.x, 0) / members.length;
      const y = members.reduce((sum, arc) => sum + arc.y, 0) / members.length;
      return { ids: members.flatMap((arc) => arc.ids), x, y, colour: members[0]!.colour, dimmed: members.every((arc) => arc.dimmed),
        radius: Math.max(...members.map((arc) => Math.hypot(arc.x - x, arc.y - y) + arc.radius)) };
    });
  }
  return arcs;
}

/** An arc turning round a busy dot: two opposite quarters of a circle (still where less motion is asked). */
function busyArc(): HTMLElement {
  const arc = document.createElement("div");
  arc.style.cssText = "position: absolute; pointer-events: none; display: none; border-radius: 50%; box-sizing: border-box; "
    + "border: 2px solid transparent";
  if (!lessMotion()) {
    arc.animate([{ transform: "rotate(0turn)" }, { transform: "rotate(1turn)" }], { duration: BUSY_TURN_MS, iterations: Infinity });
  }
  return arc;
}

export function overDrawing(element: HTMLElement): OverDrawing {
  const words = document.createElement("div");
  words.style.cssText = "position: absolute; pointer-events: none; display: none; padding: 4px 8px; border-radius: 6px; "
    + "font: 12px ui-sans-serif, system-ui, sans-serif; max-width: 420px; overflow-wrap: anywhere; z-index: 1";
  const pulse = document.createElement("div");
  pulse.style.cssText = "position: absolute; pointer-events: none; display: none; border-radius: 50%; box-sizing: border-box; "
    + "border: 2px solid currentColor; width: 24px; height: 24px; margin: -12px 0 0 -12px";
  if (!lessMotion()) {
    pulse.animate([{ transform: "scale(0.7)", opacity: 0.9 }, { transform: "scale(2.2)", opacity: 0 }],
      { duration: PULSE_MS, iterations: Infinity, easing: "ease-out" });
  }
  element.append(pulse, words);
  const arcs: HTMLElement[] = [];
  let look: SceneLook | null = null;
  return {
    say(lines, x = 0, y = 0) {
      if (!lines || !look) { words.style.display = "none"; return; }
      words.replaceChildren(...lines.map((text, at) => {
        const line = document.createElement("div");
        line.textContent = text;
        if (at === 0) line.style.fontWeight = "600";
        return line;
      }));
      words.style.background = look.surface;
      words.style.color = look.text;
      words.style.border = `1px solid ${alpha(look.line, 0.4)}`;
      words.style.display = "block";
      const [width, height] = [element.clientWidth, element.clientHeight];
      words.style.left = `${Math.min(x + 14, Math.max(0, width - words.offsetWidth - 4))}px`;
      words.style.top = `${Math.min(y + 14, Math.max(0, height - words.offsetHeight - 4))}px`;
    },
    pulseAt(at) {
      pulse.style.display = at ? "block" : "none";
      if (!at) return;
      pulse.style.left = `${at.x}px`;
      pulse.style.top = `${at.y}px`;
      pulse.style.color = at.colour;
    },
    busyAt(dots) {
      const [width, height] = [element.clientWidth, element.clientHeight];
      const shown = busyArcs(dots.filter((dot) => dot.x >= 0 && dot.x <= width && dot.y >= 0 && dot.y <= height));
      while (arcs.length < shown.length) { const arc = busyArc(); arcs.push(arc); pulse.after(arc); }
      arcs.forEach((arc, at) => {
        const round = shown[at];
        arc.style.display = round ? "block" : "none";
        if (!round) { delete arc.dataset.busyOf; return; }
        arc.dataset.busyOf = round.ids.join(" ");
        arc.style.left = `${round.x - round.radius}px`;
        arc.style.top = `${round.y - round.radius}px`;
        arc.style.width = arc.style.height = `${2 * round.radius}px`;
        arc.style.borderTopColor = arc.style.borderBottomColor = round.colour;
        arc.style.opacity = round.dimmed ? "0.15" : "0.95";
      });
    },
    setLook(next) { look = next; },
    remove() { pulse.remove(); words.remove(); for (const arc of arcs) arc.remove(); },
  };
}
