/** A scene: what a figure draws, said without any drawing library.
 *
 * A figure turns a presentation into a scene (`scenes.ts`); a renderer
 * (`renderers/`) draws it with whatever library it wraps. Everything a
 * renderer needs is here, colours included, so two renderers of one scene
 * draw the same figure, and a renderer can be replaced without touching a
 * figure. */

/** An axis: what it is called and how it is scaled. */
export interface SceneAxis {
  name: string;
  /** `category`: the values are indices of `labels`. */
  scale: "linear" | "log" | "category";
  labels?: string[];
  min?: number;
  max?: number;
  /** Ticks only at whole numbers (iterations, counts). */
  whole?: boolean;
  /** Drawn from its greatest value to its least (a grid's rows, top down). */
  reversed?: boolean;
}

interface Part {
  /** Unique in the scene, and the same for the same thing across scenes. */
  id: string;
  /** What the read-out calls it. */
  name: string;
  /** The legend entry that shows and hides it (none: always shown). */
  legend?: string;
}

/** Values joined in x order, or (`joined` false) points that claim no order. */
export interface SceneLine extends Part {
  kind: "line";
  /** [x, y]; y null: no value there (a gap). */
  points: [number, number | null][];
  colour: string;
  width: number;
  /** Each point marked. */
  marked: boolean;
  joined: boolean;
  /** Read out under the pointer (a band's edge is not). */
  readOut: boolean;
  /** What the read-out of a point alone adds of it, per point (none, or null: nothing). */
  about?: (string | null)[];
}

/** The area between `lower` and `upper`, at the same x. */
export interface SceneBand extends Part {
  kind: "band";
  x: number[];
  lower: number[];
  upper: number[];
  colour: string;
  /** 0..1. */
  opacity: number;
}

/** A grid of values, row by row, coloured by value. */
export interface SceneGrid extends Part {
  kind: "grid";
  rows: number;
  columns: number;
  /** null: not finite there (drawn as nothing). */
  values: (number | null)[];
  low: number;
  high: number;
  /** The colours from `low` to `high`. */
  colours: string[];
  /** A gap of the surface between cells (when there are few enough to see one). */
  gaps: boolean;
}

/** Counts in bins: a bar from each edge to the next. */
export interface SceneBars extends Part {
  kind: "bars";
  edges: number[];
  counts: number[];
  colour: string;
}

/** Points, each drawn as a dot: `points[i]` its two or three coordinates (x, y and, in 3-D, z), `index[i]`
 * which recorded point it is; coloured `colour` (its class, when it has a legend entry), or each its own
 * `colours[i]`, standing for `shades[i]`. `joined`: a path runs
 * through them in order. */
export interface SceneDots extends Part {
  kind: "dots";
  points: number[][];
  index: number[];
  colour: string;
  colours?: string[];
  /** With `colours`: the number each colour stands for. */
  shades?: number[];
  joined: boolean;
  /** Each point's path: joined, a point is joined to the next of its own path only (none: all one path). */
  paths?: string[];
}

/** Where a line's values are not finite (a loss gone NaN), which the line cannot draw: stretches of x,
 * each from `first` to `last`, holding `count` such values; `none`: no value there is finite. Marked along
 * the figure's bottom edge, a stretch of none shaded too. */
export interface SceneSpans extends Part {
  kind: "spans";
  spans: { first: number; last: number; count: number; none: boolean }[];
  colour: string;
}

/** Whether `scene` has a value to draw: a finite y of a line, a band, a finite grid cell, a bar, or a dot. */
export function hasValues(scene: Scene): boolean {
  return scene.parts.some((part) => {
    switch (part.kind) {
      case "line": return part.points.some(([, y]) => y !== null && Number.isFinite(y));
      case "band": return part.x.length > 0;
      case "grid": return part.values.some((value) => value !== null);
      case "bars": return part.counts.length > 0;
      case "dots": return part.points.length > 0;
      case "spans": return part.spans.length > 0;   // values none of which is finite are still said
    }
  });
}

/** The points of `dots` joined to each other: each path's indices, in the order given (one path without `paths`). */
export function pathsOf(dots: SceneDots): number[][] {
  if (!dots.paths) return [dots.points.map((_, index) => index)];
  const byPath = new Map<string, number[]>();
  dots.paths.forEach((path, index) => byPath.set(path, [...(byPath.get(path) ?? []), index]));
  return [...byPath.values()];
}

export type ScenePart = SceneLine | SceneBand | SceneGrid | SceneBars | SceneDots | SceneSpans;

/** One entry of the legend: a key the parts name, and its colour. */
export interface LegendEntry {
  key: string;
  name: string;
  colour: string;
}

/** The colours of the figure's frame. */
export interface SceneLook {
  /** Axes, ticks and their names. */
  text: string;
  /** Grid lines. */
  grid: string;
  /** What the figure is drawn on (gaps between cells and bars are of it). */
  surface: string;
}

export interface Scene {
  dimensions: 2;
  /** `z`: the third coordinate of points in 3-D (drawn by a 3-D renderer only). */
  axes: { x: SceneAxis; y: SceneAxis; z?: SceneAxis };
  parts: ScenePart[];
  legend: LegendEntry[];
  /** How a value is read where the pointer is: the x of the nearest point of each line (`along x`), or the
   * part under it (`under`). */
  readOut: "along x" | "under";
  /** Zooming and panning act on x only (a curve), or on both axes (a grid). */
  zoom: "x" | "both";
  /** A strip of the whole x range under the figure, its shown part dragged (a long curve). */
  overview: boolean;
  /** A grid's colours and the values they stand for, shown beside it. */
  colourScale: { low: number; high: number; colours: string[] } | null;
  look: SceneLook;
}

/** The least and the greatest x of the scene's lines, bands and stretches not finite (null: it has none). */
export function xExtent(scene: Scene): [number, number] | null {
  let low = Infinity;
  let high = -Infinity;
  for (const part of scene.parts) {
    const xs = part.kind === "line" ? part.points.map((point) => point[0]) : part.kind === "band" ? part.x
      : part.kind === "spans" ? part.spans.flatMap((span) => [span.first, span.last]) : [];
    for (const x of xs) {
      if (x < low) low = x;
      if (x > high) high = x;
    }
  }
  return low <= high ? [low, high] : null;
}

/** The scene with the parts of the hidden legend entries left out. */
export function withoutHidden(scene: Scene, hidden: ReadonlySet<string>): Scene {
  if (hidden.size === 0) return scene;
  return { ...scene, parts: scene.parts.filter((part) => part.legend === undefined || !hidden.has(part.legend)) };
}
