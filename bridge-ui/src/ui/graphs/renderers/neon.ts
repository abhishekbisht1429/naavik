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

export const PULSE_MS = 1800;
/** The pulse: a ring that grows from its dot and fades (Home's hovered dot; the mission overview's running ones). */
export const PULSE_KEYFRAMES: Keyframe[] = [{ transform: "scale(0.7)", opacity: 0.9 }, { transform: "scale(2.2)", opacity: 0 }];

/** Whether the reader asked for less motion. */
export const lessMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Each colour at each opacity asked, as said once: a drawing asks the same few thousands of times a frame. */
const ALPHAS = new Map<string, Map<number, string>>();

/** `colour` (#rrggbb) at `opacity`. */
export function alpha(colour: string, opacity: number): string {
  let ofColour = ALPHAS.get(colour);
  if (!ofColour || ofColour.size > 64) {
    if (ALPHAS.size > 512) ALPHAS.clear();
    ALPHAS.set(colour, ofColour = new Map());
  }
  let said = ofColour.get(opacity);
  if (said === undefined) {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
    said = `rgba(${r}, ${g}, ${b}, ${opacity})`;
    ofColour.set(opacity, said);
  }
  return said;
}

/** The error function, to within 1.5e-7 (Abramowitz and Stegun 7.1.26). */
function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t
    * Math.exp(-x * x);
  return x < 0 ? -y : y;
}

/** How many steps the light round a ring's outline is drawn in, across it. */
const RING_GLOW_STEPS = 9;

/** The soft light round a ring's outline (its middle at (x, y), `radius` from it, `line` wide, from angle `from` to
 * `to`), as the canvas's own shadow of that outline blurred by `blur` would be (a Gaussian half `blur` across, as
 * strong as the outline's `opacity`), under it. Drawn as a gradient across the outline, not as a shadow: the canvas
 * blurs a shadow anew every time, over all the room the outline takes, so many rings each frame made a drawing slow. */
export function paintRingGlow(context: CanvasRenderingContext2D, x: number, y: number, radius: number, from: number,
  to: number, colour: string, opacity: number, line: number, blur: number): void {
  const spread = blur / 2;
  if (spread <= 0 || radius <= 0) return;
  const reach = 3 * spread + line / 2;
  const [inner, outer] = [Math.max(0, radius - reach), radius + reach];
  const light = (away: number) => (erf((away + line / 2) / (spread * Math.SQRT2)) - erf((away - line / 2) / (spread * Math.SQRT2))) / 2;
  const gradient = context.createRadialGradient(x, y, inner, x, y, outer);
  for (let step = 0; step < RING_GLOW_STEPS; step += 1) {
    const at = step / (RING_GLOW_STEPS - 1);
    const strength = step === 0 && inner > 0 || step === RING_GLOW_STEPS - 1 ? 0 : opacity * light(inner + at * (outer - inner) - radius);
    gradient.addColorStop(at, alpha(colour, Math.round(strength * 1000) / 1000));
  }
  context.save();
  context.beginPath();
  context.arc(x, y, outer, from, to);
  context.arc(x, y, inner, to, from, true);
  context.closePath();
  context.fillStyle = gradient;
  context.fill();
  context.restore();
}

/** The glow round a dot (`radius` across on the screen) in the lit tags it is in: soft, from a dark gap outside its ring
 * out to a fixed reach, shared out in equal slices among `colours` clockwise from the top. Painted before every dot, so
 * no glow is over a dot; drawn as is, not as light added, so a glow keeps its tag's colour where neighbours' meet. */
export function paintTagGlow(context: CanvasRenderingContext2D, x: number, y: number, radius: number, colours: readonly string[],
  dimmed: boolean): void {
  const inner = radius + 2.5;
  const reach = radius + 16;
  context.save();
  context.globalAlpha = dimmed ? 0.18 : 1;
  colours.forEach((colour, index) => {
    const glow = context.createRadialGradient(x, y, inner, x, y, reach);
    glow.addColorStop(0, alpha(colour, 0.8));
    glow.addColorStop(0.4, alpha(colour, 0.35));
    glow.addColorStop(1, alpha(colour, 0));
    const [from, to] = colours.length === 1 ? [0, 2 * Math.PI]
      : [-Math.PI / 2 + (index / colours.length) * 2 * Math.PI, -Math.PI / 2 + ((index + 1) / colours.length) * 2 * Math.PI];
    context.beginPath();
    context.arc(x, y, reach, from, to);
    context.arc(x, y, inner, to, from, true);
    context.closePath();
    context.fillStyle = glow;
    context.fill();
  });
  context.restore();
}

/** A dot's glow (out to `reach` past its ring; none: 0) and its inside, at (x, y), by their gradients. */
function paintDotFill(context: CanvasRenderingContext2D, x: number, y: number, radius: number, colour: string, reach: number,
  hot: boolean, filled: boolean): void {
  if (reach > 0) {
    const halo = context.createRadialGradient(x, y, radius, x, y, radius + reach);
    halo.addColorStop(0, alpha(colour, hot ? 0.7 : 0.55));
    halo.addColorStop(0.3, alpha(colour, hot ? 0.3 : 0.2));
    halo.addColorStop(1, alpha(colour, 0));
    context.beginPath();
    context.arc(x, y, radius + reach, 0, 2 * Math.PI);
    context.arc(x, y, radius, 0, 2 * Math.PI, true);
    context.fillStyle = halo;
    context.fill();
  }
  const inside = context.createRadialGradient(x, y, Math.max(0, radius - 3), x, y, radius);
  inside.addColorStop(0, alpha(colour, hot ? 0.6 : filled ? 0.35 : 0.05));
  inside.addColorStop(1, alpha(colour, hot ? 0.85 : filled ? 0.6 : 0.4));
  context.beginPath();
  context.arc(x, y, radius, 0, 2 * Math.PI);
  context.fillStyle = inside;
  context.fill();
}

/** The dots' fills drawn so far, by how they look; let go when there are too many (a zoom asks new sizes). */
const SPRITES = new Map<string, { canvas: HTMLCanvasElement; width: number; ratio: number } | null>();
const SPRITES_KEPT = 800;

/** A dot's glow and inside drawn once, at the screen's pixel ratio, its size to a quarter pixel; null where no
 * canvas can be drawn on (a test's document). */
function dotSprite(colour: string, radius: number, reach: number, hot: boolean, filled: boolean) {
  const ratio = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
  const size = Math.round(radius * 4) / 4;
  const key = `${colour}|${size}|${reach}|${hot ? 1 : 0}${filled ? 1 : 0}|${ratio}`;
  const kept = SPRITES.get(key);
  if (kept !== undefined) return kept;
  if (SPRITES.size >= SPRITES_KEPT) SPRITES.clear();
  const half = size + reach + 1;
  const width = Math.ceil(2 * half * ratio);
  const canvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
  const drawing = canvas?.getContext?.("2d") ?? null;
  if (!canvas || !drawing) { SPRITES.set(key, null); return null; }
  canvas.width = canvas.height = width;
  drawing.scale(width / (2 * half), width / (2 * half));
  paintDotFill(drawing, half, half, size, colour, reach, hot, filled);
  const sprite = { canvas, width, ratio: width / (2 * half) };
  SPRITES.set(key, sprite);
  return sprite;
}

/** A dot at (x, y), `radius` across on the screen: a glow round it, a ring in its colour (dashed when something is
 * missing), a small dot at its middle saying its state, a red ring when something is wrong with it and a white one when
 * lit or the page the reader is at; faint when dimmed; one the page picked: a wider white ring outside those, ticked. `hot`: hovered; `fine`: a small dot's ring thinner, as wide as
 * half its radius (a drawing of many tiny dots).
 *
 * A neon tube bent into a ring: its colour round a thin white-hot core, a halo outside it fading to nothing, a glow
 * just inside it, the inside dark; brighter, wider and filled when hovered. Its glows are drawn as light is added, so
 * overlapping halos brighten; the ring in its own colour, so two alike are told apart. The glows are gradient fills,
 * not wide strokes: with light added, Safari on macOS drew strokes that follow one another with the first one's width
 * and colour (dull 7 px bands), and drew these fills right (checked in the user's Safari). No canvas blur: too slow.
 *
 * While tags are lit (`scene.glow` given) it has no glow of its own, so a glow always means a tag; one in a lit tag
 * has its ring a little dimmed, so the tag's glow (`paintTagGlow`) reads first and the ring keeps its colour. */
export function paintNeonDot(context: CanvasRenderingContext2D, x: number, y: number, radius: number, scene: SceneDot,
  hot: boolean, look: SceneLook, fine = false): void {
  const colour = scene.colour;
  context.save();
  context.globalAlpha = scene.dimmed ? 0.18 : 1;
  context.globalCompositeOperation = "lighter";
  // Its glow (none where a tag's glow is under it) and its inside, by their soft gradients: drawn once for each
  // look a dot may have, then copied (a drawing of hundreds of dots, each frame, makes them anew no more).
  const reach = scene.glow !== undefined ? 0 : hot || scene.mark === "here" ? 16 : scene.lit || scene.mark ? 12 : 9;
  // One marked is filled, unless its middle says its state.
  const filled = scene.mark !== undefined && scene.centreDot === null;
  const sprite = dotSprite(colour, radius, reach, hot, filled);
  if (sprite) {
    const across = sprite.width / sprite.ratio;
    context.drawImage(sprite.canvas, x - across / 2, y - across / 2, across, across);
  } else paintDotFill(context, x, y, radius, colour, reach, hot, filled);
  context.beginPath();
  context.arc(x, y, radius, 0, 2 * Math.PI);
  // Not added to the glows under it: that washes the ring's colour out, and two alike look the same.
  context.globalCompositeOperation = "source-over";
  if (scene.dashed) context.setLineDash([3, 3]);
  context.strokeStyle = scene.glow?.length ? alpha(colour, 0.8) : colour;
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
    outer += 3;
  }
  if (scene.picked) {
    // Picked by the page: a ring outside every other and a tick at its upper right, as strong round a dimmed dot.
    const ring = outer + 4;
    context.globalAlpha = 1;
    context.beginPath();
    context.arc(x, y, ring, 0, 2 * Math.PI);
    context.strokeStyle = "#ffffff";
    context.lineWidth = 2.5;
    context.stroke();
    const [tickX, tickY] = [x + ring * 0.71, y - ring * 0.71];
    context.beginPath();
    context.arc(tickX, tickY, 5.5, 0, 2 * Math.PI);
    context.fillStyle = "#ffffff";
    context.fill();
    context.beginPath();
    context.moveTo(tickX - 2.7, tickY + 0.2);
    context.lineTo(tickX - 0.8, tickY + 2.1);
    context.lineTo(tickX + 2.7, tickY - 1.8);
    context.strokeStyle = look.background;
    context.lineWidth = 1.6;
    context.lineCap = "round";
    context.lineJoin = "round";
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
  /** A glow pulsing round each of these dots (`id`'s, at (x, y), `radius` across on the screen), in its `colour`, its
   * middle clear; faint round a dimmed one; none round one out of sight. */
  busyAt: (dots: BusyDot[]) => void;
  /** The look they are said and lit in. */
  setLook: (look: SceneLook | null) => void;
  remove: () => void;
}

/** A dot at work, where the drawing shows it. */
export interface BusyDot { id: string; x: number; y: number; radius: number; colour: string; dimmed: boolean }

/** How long a busy dot's glow takes to brighten (and as long to fade): slower than the light going out from the dot
 * the reader is at, and in place where that one spreads. */
const BUSY_BREATH_MS = 1400;
/** The least radius of a busy dot's glow on the screen, so it is seen zoomed out. */
const BUSY_LEAST_RADIUS = 16;

/** A glow round a busy dot: `glow` placed and faded for a dimmed dot, its `light` brightening and fading, a little
 * wider when bright (lit, not moving, where less motion is asked). Every glow pulses in step. */
function busyGlow(): { glow: HTMLElement; light: HTMLElement; written: Record<string, string> } {
  const glow = document.createElement("div");
  // Moved by its transform alone (as the compositor can, with nothing laid out or drawn again), as a drag moves it.
  glow.style.cssText = "position: absolute; left: 0; top: 0; pointer-events: none; display: none; will-change: transform";
  const light = document.createElement("div");
  light.style.cssText = "position: absolute; inset: 0; border-radius: 50%; opacity: 0.75; mix-blend-mode: screen";
  glow.append(light);
  if (!lessMotion()) {
    const breath = light.animate([{ opacity: 0.2, transform: "scale(0.85)" }, { opacity: 1, transform: "scale(1.1)" }],
      { duration: BUSY_BREATH_MS, iterations: Infinity, direction: "alternate", easing: "ease-in-out" });
    breath.startTime = 0;
  }
  return { glow, light, written: {} };
}

export function overDrawing(element: HTMLElement): OverDrawing {
  const words = document.createElement("div");
  words.style.cssText = "position: absolute; pointer-events: none; display: none; padding: 4px 8px; border-radius: 6px; "
    + "font: 12px ui-sans-serif, system-ui, sans-serif; max-width: 420px; overflow-wrap: anywhere; z-index: 1";
  const pulse = document.createElement("div");
  pulse.style.cssText = "position: absolute; pointer-events: none; display: none; border-radius: 50%; box-sizing: border-box; "
    + "border: 2px solid currentColor; width: 24px; height: 24px; margin: -12px 0 0 -12px";
  if (!lessMotion()) {
    pulse.animate(PULSE_KEYFRAMES, { duration: PULSE_MS, iterations: Infinity, easing: "ease-out" });
  }
  element.append(pulse, words);
  const glows: ReturnType<typeof busyGlow>[] = [];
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
      const shown = dots.filter((dot) => dot.x >= 0 && dot.x <= width && dot.y >= 0 && dot.y <= height);
      while (glows.length < shown.length) { const glow = busyGlow(); glows.push(glow); pulse.after(glow.glow); }
      glows.forEach(({ glow, light, written }, at) => {
        const dot = shown[at];
        // Each written only when it changes (as last written, not read back): hundreds of glows written each frame
        // of a drag, alike, slowed it.
        const set = (property: "display" | "transform" | "width" | "height" | "opacity", value: string) => {
          if (written[property] !== value) { written[property] = value; glow.style[property] = value; }
        };
        set("display", dot ? "block" : "none");
        if (!dot) { delete glow.dataset.busyOf; delete written.busyOf; return; }
        if (written.busyOf !== dot.id) { written.busyOf = dot.id; glow.dataset.busyOf = dot.id; }
        const radius = Math.max(dot.radius + 14, dot.radius * 2.4, BUSY_LEAST_RADIUS);
        set("transform", `translate(${dot.x - radius}px, ${dot.y - radius}px)`);
        set("width", `${2 * radius}px`);
        set("height", `${2 * radius}px`);
        set("opacity", dot.dimmed ? "0.15" : "1");
        // Clear over the dot (its own colours read), brightest just outside it, gone at the edge.
        const clear = Math.round((100 * dot.radius) / radius);
        const background = `radial-gradient(circle closest-side, ${alpha(dot.colour, 0)} ${Math.max(0, clear - 10)}%, `
          + `${alpha(dot.colour, 0.95)} ${clear + 4}%, ${alpha(dot.colour, 0.5)} ${Math.round((clear + 104) / 3)}%, `
          + `${alpha(dot.colour, 0.14)} 78%, ${alpha(dot.colour, 0)} 100%)`;
        if (light.dataset.background !== background) { light.dataset.background = background; light.style.background = background; }
      });
    },
    setLook(next) { look = next; },
    remove() { pulse.remove(); words.remove(); for (const { glow } of glows) glow.remove(); },
  };
}
