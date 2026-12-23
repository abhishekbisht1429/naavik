/** A figure: what is drawn, its controls, its legend, the read-out under
 * the pointer, and what it says of itself.
 *
 * The wheel zooms and dragging pans (along x; with shift, along y; a grid
 * along both). The controls zoom in and out about the middle, switch
 * dragging to selecting the part to zoom to, put everything back, and turn
 * the y axis into a logarithm where that means something. A reader's view
 * survives the data changing under it. A long or running curve has a range
 * row under it: step back and on, the last so many, everything, follow the
 * latest. Each figure moves alone. What draws it is a renderer
 * (`renderers/`); everything a reader sees besides the plot is drawn here,
 * the same whichever renderer draws. */

import { DRAWING, useDrawnHeight } from "./height";
import { ActionIcon, Box, Button, Group, List, SegmentedControl, Text, Tooltip, UnstyledButton } from "@mantine/core";
import {
  IconArrowAutofitHeight, IconArrowsMinimize, IconChevronLeft, IconChevronRight, IconFocusCentered, IconMathFunction,
  IconPointer, IconZoomIn, IconZoomInArea, IconZoomOut,
} from "@tabler/icons-react";
import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";

import { useShownScheme } from "../appearance";
import { canvasDrawn } from "../canvas";
import { valueText } from "../format";
import { endResizing, watchSettledSize } from "../settledWidth";
import { ImageViewer } from "./ImageViewer";
import { PictureViewer } from "./PictureViewer";
import { linePointReadOut, pointNear, type ReadOut, readOutAt, readOutOfPart } from "./readout";
import { rangeText, type ShownRange, stepped, widthsWithin, widthText } from "./range";
import type { Drawing, Renderer, Shown2D, View, View2D, View3D } from "./renderers/renderer";
import { useRenderer2D, useRenderer3D } from "./renderers/registry";
import { hasValues, type LegendEntry, type Scene, withoutHidden, xExtent } from "./scene";
import { type FigureTheme, figureTheme } from "./theme";

export function useFigureTheme(): FigureTheme {
  const scheme = useShownScheme();
  return useMemo(() => figureTheme(scheme), [scheme]);
}

/** A small button of a figure, said by its tooltip. */
export function Control({ label, onClick, pressed, children }: { label: string; onClick: () => void; pressed?: boolean; children: ReactNode }) {
  return (
    <Tooltip label={label} openDelay={400}>
      <ActionIcon variant={pressed ? "filled" : "subtle"} color="gray" size="sm" aria-label={label} aria-pressed={pressed} onClick={onClick}>
        {children}
      </ActionIcon>
    </Tooltip>
  );
}

/** What a figure's frame lays out around what is drawn. */
function Frame({ label, notes, controls, children }: { label: string; notes: string[]; controls: ReactNode; children: ReactNode }) {
  return (
    <figure aria-label={label} style={{ margin: 0, minWidth: 0 }}>
      <Group gap={2} justify="flex-end" role="toolbar" aria-label={`${label}: view`}>{controls}</Group>
      {children}
      {notes.length > 0 && (
        <List size="xs" c="dimmed" mt={8} aria-label={`${label}: notes`}>
          {notes.map((note) => <List.Item key={note}>{note}</List.Item>)}
        </List>
      )}
    </figure>
  );
}

function Zooming({ view, select, onMoved }: {
  view: RefObject<View | null>; select?: { active: boolean; set: (active: boolean) => void };
  /** Called after a control moved the view. */
  onMoved?: () => void;
}) {
  return (
    <>
      <Control label="Zoom in" onClick={() => { view.current?.zoomBy(0.5); onMoved?.(); }}><IconZoomIn size={15} /></Control>
      <Control label="Zoom out" onClick={() => { view.current?.zoomBy(2); onMoved?.(); }}><IconZoomOut size={15} /></Control>
      {select && (
        <Control label="Drag to select what to zoom to" pressed={select.active} onClick={() => {
          (view.current as View2D | null)?.selectToZoom(!select.active);
          select.set(!select.active);
        }}><IconZoomInArea size={15} /></Control>
      )}
      <Control label="Show everything" onClick={() => { view.current?.reset(); onMoved?.(); }}><IconFocusCentered size={15} /></Control>
    </>
  );
}

/** A figure with a range row: what it needs to know of its x. */
export interface Ranged {
  /** More arrives while it is shown: following the latest is offered. */
  live: boolean;
  /** A live figure longer than this opens following the last this many of x (null: on everything). */
  opensOn: number | null;
  /** What x counts, as the row says it ("iterations"). */
  unit: string;
}

/** The range row: step back and on, everything or the last so many, what is shown, following the latest.
 * Focused, ← → step, Home goes to the start and End to the latest. */
function RangeRow({ label, ranged, extent, shown, following, newer, onCommand }: {
  label: string; ranged: Ranged; extent: [number, number]; shown: Shown2D | null; following: boolean;
  /** More has arrived since the reader last moved by hand. */
  newer: boolean;
  onCommand: (command: RangeCommand) => void;
}) {
  const width = shown === null ? null : shown.last - shown.first;
  const step = (direction: -1 | 1) => { if (shown) onCommand({ kind: "show", ...stepped(shown, direction, extent) }); };
  const latest = (last: number) => onCommand(ranged.live ? { kind: "follow", width: last } : { kind: "show", first: extent[1] - last, last: extent[1] });
  const keyed = (event: KeyboardEvent) => {
    const act = { ArrowLeft: () => step(-1), ArrowRight: () => step(1),
      Home: () => width !== null && onCommand({ kind: "show", first: extent[0], last: extent[0] + width }),
      End: () => width !== null && latest(width) }[event.key];
    if (!act) return;
    event.preventDefault();
    act();
  };
  const atEnd = following || (shown !== null && shown.last >= extent[1]);
  return (
    // Room between its buttons and around it: a pressed one's glow (the neon theme's) reaches no word.
    <Group gap={8} wrap="wrap" role="group" aria-label={`${label}: range`} tabIndex={0} onKeyDown={keyed} my={6} style={{ rowGap: 8 }}>
      <Control label="Show earlier" onClick={() => step(-1)}><IconChevronLeft size={15} /></Control>
      <Control label="Show later" onClick={() => step(1)}><IconChevronRight size={15} /></Control>
      <Button size="compact-xs" variant={shown === null ? "light" : "subtle"} color="gray" aria-pressed={shown === null}
        onClick={() => onCommand({ kind: "everything" })}>Everything</Button>
      {widthsWithin(extent).map((each) => {
        const pressed = atEnd && width !== null && Math.abs(width - each) < 1;
        return <Button key={each} size="compact-xs" variant={pressed ? "light" : "subtle"} color="gray" aria-pressed={pressed}
          onClick={() => latest(each)}>{widthText(each)}</Button>;
      })}
      {ranged.live && (
        <Button size="compact-xs" variant={following || shown === null ? "light" : "subtle"} color="gray"
          aria-pressed={following || shown === null} onClick={() => { if (width !== null) onCommand({ kind: "follow", width }); }}>
          Follow latest
        </Button>
      )}
      <Text size="xs" c="dimmed" px={4}>{rangeText(shown, extent, ranged.unit)}</Text>
      {ranged.live && newer && <Text size="xs" c="blue">new {ranged.unit}</Text>}
    </Group>
  );
}

/** The legend: an entry per series, pressed while it is shown; pressing one hides or shows it. */
function Legend({ label, entries, hidden, onToggle }: {
  label: string; entries: LegendEntry[]; hidden: ReadonlySet<string>; onToggle: (key: string) => void;
}) {
  if (entries.length < 2) return null;
  return (
    <Group gap={4} role="group" aria-label={`${label}: legend`} mah={72} style={{ overflowY: "auto", rowGap: 2 }}>
      {entries.map((entry) => {
        const shown = !hidden.has(entry.key);
        return (
          <UnstyledButton key={entry.key} aria-pressed={shown} onClick={() => onToggle(entry.key)} px={4}
            style={{ display: "flex", alignItems: "center", gap: 6, opacity: shown ? 1 : 0.4, fontSize: 12 }}>
            <span style={{ display: "inline-block", width: 14, height: 3, borderRadius: 2, background: entry.colour }} />
            <span>{entry.name}</span>
          </UnstyledButton>
        );
      })}
    </Group>
  );
}

/** A grid's colours, least to greatest, with the values they stand for. */
function ColourScale({ label, scale }: { label: string; scale: NonNullable<Scene["colourScale"]> }) {
  return (
    <Group gap={6} justify="flex-end" aria-label={`${label}: colours`} role="img">
      <Text size="xs" c="dimmed">{valueText(scale.low)}</Text>
      <span style={{ display: "inline-block", width: 160, height: 8, borderRadius: 4, background: `linear-gradient(to right, ${scale.colours.join(", ")})` }} />
      <Text size="xs" c="dimmed">{valueText(scale.high)}</Text>
    </Group>
  );
}

/** The read-out under the pointer. Text throughout: a name is data, never markup. */
function ReadOutBox({ label, readOut, left, top, theme }: { label: string; readOut: ReadOut; left: number; top: number; theme: FigureTheme }) {
  return (
    <Box aria-label={`${label}: read-out`} role="status" px={8} py={4} style={{
      position: "absolute", left: left + 14, top: top + 14, pointerEvents: "none", zIndex: 2, maxWidth: 320, fontSize: 12,
      background: theme.readout.surface, color: theme.readout.ink, border: `1px solid ${theme.grid}`, borderRadius: 4,
    }}>
      <div style={{ opacity: 0.7 }}>{readOut.heading}</div>
      {readOut.rows.map((row, index) => (
        <div key={index} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {row.colour !== null && <span style={{ display: "inline-block", width: 12, height: 2, marginRight: 6, verticalAlign: "middle", background: row.colour }} />}
          <strong>{row.value}</strong> <span style={{ opacity: 0.8 }}>{row.name}</span>
        </div>
      ))}
    </Box>
  );
}

/** A scene drawn by a renderer into a box of `height`, its read-out over it. */
function Drawn<V extends View, Shown>({ renderer, label, scene, height, view, onView, theme, nearest = false, onPoint }: {
  renderer: Renderer<V, Shown>; label: string; scene: Scene; height: number; view: RefObject<V | null>;
  /** Called with what is shown (null: everything) whenever it changes, and whether the reader did it. */
  onView?: (shown: Shown | null, byReader: boolean) => void; theme: FigureTheme;
  /** Read the line point nearest the pointer alone (else every line where it is, as the scene says). */
  nearest?: boolean;
  /** Called with the line point nearest where the reader clicks (none near: not called). */
  onPoint?: (part: string, index: number) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const drawing = useRef<Drawing<V, Shown> | null>(null);
  const [pointer, setPointer] = useState<{ left: number; top: number; readOut: ReadOut } | null>(null);
  const shown = useRef(scene);
  shown.current = scene;
  const told = useRef(onView);
  told.current = onView;
  const alone = useRef(nearest);
  alone.current = nearest;
  /** Where the pointer last was, on the axes: a click is there. */
  const last = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!element.current) return;
    const drawn = renderer.mount(element.current);
    drawing.current = drawn;
    view.current = drawn.view;
    const left = [
      drawn.onViewChange((_, byReader) => told.current?.(drawn.shown(), byReader)),
      drawn.onPointer((at) => {
        last.current = at?.x !== undefined && at.y !== undefined ? { x: at.x, y: at.y } : null;
        const near = alone.current && last.current ? pointNear(shown.current, last.current.x, last.current.y) : null;
        const readOut = !at ? null : at.part !== undefined && at.index !== undefined ? readOutOfPart(shown.current, at.part, at.index)
          : alone.current ? near && linePointReadOut(shown.current, near.part, near.index)
          : at.x !== undefined && at.y !== undefined ? readOutAt(shown.current, at.x, at.y) : null;
        setPointer(at && readOut ? { left: at.left, top: at.top, readOut } : null);
      }),
    ];
    drawn.draw(shown.current);
    // Drawn again at a new size once it has settled (a pane dragged, the window resized), not at every step of it.
    const box = element.current;
    const unwatch = watchSettledSize(box, () => { drawn.resize(); endResizing(box); });
    return () => {
      unwatch();
      for (const leave of left) leave();
      drawn.dispose();
      drawing.current = null;
      view.current = null;
    };
  }, [renderer, view]);

  useEffect(() => { drawing.current?.draw(scene); }, [scene]);

  return (
    <div style={{ position: "relative" }} onPointerLeave={() => setPointer(null)}
      onClick={() => {
        const near = onPoint && last.current ? pointNear(shown.current, last.current.x, last.current.y) : null;
        if (near) onPoint!(near.part, near.index);
      }}>
      <div ref={element} style={{ width: "100%", height }} />
      {pointer && <ReadOutBox label={label} readOut={pointer.readOut} left={pointer.left} top={pointer.top} theme={theme} />}
    </div>
  );
}

interface FlatProps {
  label: string;
  /** The scene to draw; called again with the y axis as a logarithm when the reader asks. */
  scene: (logY: boolean) => Scene;
  height: number;
  /** Whether a logarithmic y axis is offered. */
  logScale?: boolean;
  /** Given: a range row under it. */
  ranged?: Ranged;
  /** Called with what is shown along x (null: everything) whenever it changes. */
  onShown?: (shown: ShownRange | null) => void;
  /** Called with a line point the reader clicks: its line (the part's id) and its index. */
  onPoint?: (part: string, index: number) => void;
}

/** What a figure is made of besides its frame: the controls it adds to the toolbar, and what is drawn. */
interface FigureParts {
  controls: ReactNode;
  body: ReactNode;
}

/** A scene drawn flat by the 2-D renderer, with its legend, range row and colour scale. */
function useFlat({ label, scene, height: own, logScale = false, ranged, onShown, onPoint }: FlatProps): FigureParts {
  const height = useDrawnHeight(own);
  const theme = useFigureTheme();
  const renderer = useRenderer2D();
  const drawable = renderer !== null && renderer.available();
  const view = useRef<View2D>(null);
  const [logY, setLogY] = useState(false);
  const [nearest, setNearest] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const whole = useMemo(() => scene(logY), [scene, logY]);
  const drawn = useMemo(() => withoutHidden(whole, hidden), [whole, hidden]);
  const extent = useMemo(() => xExtent(whole), [whole]);
  const range = useRange(view, drawable, extent, ranged, onShown);
  const toggle = (key: string) => setHidden((now) => {
    const next = new Set(now);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const marked = (body: ReactNode) => <div {...{ [DRAWING]: height }}>{body}</div>;
  return {
    controls: drawable && (
      <>
        {logScale && <Control label="Logarithmic y axis" pressed={logY} onClick={() => setLogY(!logY)}><IconMathFunction size={15} /></Control>}
        {whole.readOut === "along x" && whole.parts.some((part) => part.kind === "line" && part.readOut) && (
          <Control label="Read the nearest point alone (else every line where the pointer is)" pressed={nearest} onClick={() => setNearest(!nearest)}>
            <IconPointer size={15} />
          </Control>
        )}
        <Zooming view={view} select={{ active: selecting, set: setSelecting }} onMoved={range.moved} />
      </>
    ),
    body: marked(renderer === null ? <div style={{ height }} /> : !drawable ? <Text size="sm" c="dimmed">this browser cannot draw figures</Text>
      : !hasValues(whole) ? <Text size="sm" c="dimmed" role="status">no value to draw: none of what is shown has one</Text> : (
      <>
        <Legend label={label} entries={whole.legend} hidden={hidden} onToggle={toggle} />
        <Drawn renderer={renderer} label={label} scene={drawn} height={height} view={view} onView={range.viewed} theme={theme}
          nearest={nearest} onPoint={onPoint} />
        {ranged && extent && <RangeRow label={label} ranged={ranged} extent={extent} shown={range.shown} following={range.following}
          newer={range.newer} onCommand={range.command} />}
        {whole.colourScale && <ColourScale label={label} scale={whole.colourScale} />}
      </>
    )),
  };
}

/** A figure of the scene `scene(logY)`. */
export function SceneFigure({ notes = [], height = 300, firstControls, ...props }: Omit<FlatProps, "height"> & {
  notes?: string[];
  height?: number;
  /** Controls first in its toolbar, shown even where nothing can be drawn (its settings). */
  firstControls?: ReactNode;
}) {
  const flat = useFlat({ ...props, height });
  return <Frame label={props.label} notes={notes} controls={<>{firstControls}{flat.controls}</>}>{flat.body}</Frame>;
}

/** A scene drawn by the 3-D renderer (loaded once `scene` is given): a grid as a surface, its height and
 * colour the value, or points in a box. Dragging turns it, the wheel goes nearer or further; focused, the
 * arrow keys turn it. `what` it is, as the reader is told ("surface", "points"). */
function use3D(label: string, scene: Scene | null, own: number, what: string): FigureParts {
  const height = useDrawnHeight(own);
  const theme = useFigureTheme();
  const renderer = useRenderer3D(scene !== null);
  const drawable = renderer !== null && renderer.available();
  const view = useRef<View3D>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const drawn = useMemo(() => scene && withoutHidden(scene, hidden), [scene, hidden]);
  const toggle = (key: string) => setHidden((now) => {
    const next = new Set(now);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const turned = (event: KeyboardEvent) => {
    const by = ({ ArrowLeft: [-15, 0], ArrowRight: [15, 0], ArrowUp: [0, 10], ArrowDown: [0, -10] } as Record<string, [number, number]>)[event.key];
    if (!by) return;
    event.preventDefault();
    view.current?.turn(...by);
  };
  const side = (name: "above" | "front" | "side") => (
    <Button size="compact-xs" variant="subtle" color="gray" onClick={() => view.current?.viewFrom(name)}>{name}</Button>
  );
  const marked = (body: ReactNode) => <div {...{ [DRAWING]: height }}>{body}</div>;
  return {
    controls: drawable && (
      <>
        <Text size="xs" c="dimmed" pl={6}>View from</Text>{side("above")}{side("front")}{side("side")}
        <Control label="Taller" onClick={() => view.current?.heightBy(1.5)}><IconArrowAutofitHeight size={15} /></Control>
        <Control label="Flatter" onClick={() => view.current?.heightBy(1 / 1.5)}><IconArrowsMinimize size={15} /></Control>
        <Control label="Zoom in" onClick={() => view.current?.zoomBy(0.7)}><IconZoomIn size={15} /></Control>
        <Control label="Zoom out" onClick={() => view.current?.zoomBy(1 / 0.7)}><IconZoomOut size={15} /></Control>
        <Control label="Show everything" onClick={() => view.current?.reset()}><IconFocusCentered size={15} /></Control>
      </>
    ),
    body: marked(scene === null || drawn === null || renderer === null ? <div style={{ height }} />
      : !drawable ? <Text size="sm" c="dimmed">this browser cannot draw 3-D figures</Text> : (
      <>
        <Legend label={label} entries={scene.legend} hidden={hidden} onToggle={toggle} />
        <div tabIndex={0} onKeyDown={turned} aria-label={`${label}: ${what} in 3-D; the arrow keys turn it`} role="group">
          <Drawn renderer={renderer} label={label} scene={drawn} height={height} view={view} theme={theme} />
        </div>
        {scene.colourScale && <ColourScale label={label} scale={scene.colourScale} />}
      </>
    )),
  };
}

/** A figure of a scene drawn in 3-D (points of three coordinates). */
export function Figure3D({ label, scene, notes = [], height = 420, firstControls }: {
  label: string; scene: Scene; notes?: string[]; height?: number; firstControls?: ReactNode;
}) {
  const drawn = use3D(label, scene, height, "points");
  return <Frame label={label} notes={notes} controls={<>{firstControls}{drawn.controls}</>}>{drawn.body}</Frame>;
}

/** A grid: drawn flat, as cells coloured by value, or as a surface whose height is the value. Switching
 * keeps the figure and its toolbar; only what is drawn and its own controls change. */
export function GridFigure({ label, scene, notes = [], height = 420, firstControls, opensAs = "flat" }: {
  label: string; scene: (logY: boolean) => Scene; notes?: string[]; height?: number;
  /** Controls first in its toolbar (its owner's switches). */
  firstControls?: ReactNode;
  /** How it is drawn at first. */
  opensAs?: "flat" | "surface";
}) {
  const [drawnAs, setDrawnAs] = useState<"flat" | "surface">(opensAs);
  const flat = useFlat({ label, scene, height });
  const surfaceScene = useMemo(() => drawnAs === "surface" ? scene(false) : null, [drawnAs, scene]);
  const surface = use3D(label, surfaceScene, height, "surface");
  const shown = drawnAs === "surface" ? surface : flat;
  return (
    <Frame label={label} notes={notes} controls={(
      <>
        {firstControls}
        <SegmentedControl size="xs" aria-label={`${label}: drawn as`} value={drawnAs} onChange={(value) => setDrawnAs(value as "flat" | "surface")}
          data={[{ value: "flat", label: "Flat" }, { value: "surface", label: "Surface" }]} />
        {shown.controls}
      </>
    )}>
      {/* Keyed: the other drawing is let go of, not kept drawing out of sight. */}
      <div key={drawnAs}>{shown.body}</div>
    </Frame>
  );
}

/** What the range row tells its figure to show. */
type RangeCommand = { kind: "show"; first: number; last: number } | { kind: "follow"; width: number } | { kind: "everything" };

/** What a figure shows along x, kept as the view reports it, moved by its range row's commands, opened on the
 * latest when `ranged` says so, and told to `onShown`. Each figure moves alone. */
function useRange(view: RefObject<View2D | null>, drawable: boolean, extent: [number, number] | null, ranged: Ranged | undefined,
  onShown: ((shown: ShownRange | null) => void) | undefined) {
  const [shown, setShown] = useState<Shown2D | null>(null);
  const [following, setFollowing] = useState(false);
  /** The last x there was when the reader last moved by hand (null: following, or everything). */
  const [movedAt, setMovedAt] = useState<number | null>(null);
  const latest = useRef<Shown2D | null>(null);
  const opened = useRef(false);
  const last = extent?.[1] ?? null;
  const lastRef = useRef(last);
  lastRef.current = last;

  const command = (given: RangeCommand) => {
    const drawing = view.current;
    if (!drawing) return;
    opened.current = true;
    if (given.kind === "show") drawing.show(given.first, given.last);
    else if (given.kind === "follow") drawing.follow(given.width);
    else drawing.reset();
    setFollowing(given.kind === "follow");
    setMovedAt(given.kind === "show" ? lastRef.current : null);
  };
  const commandRef = useRef(command);
  commandRef.current = command;

  useEffect(() => {
    if (opened.current || extent === null || !view.current) return;
    opened.current = true;
    if (ranged?.live && ranged.opensOn !== null && extent[1] - extent[0] > ranged.opensOn) commandRef.current({ kind: "follow", width: ranged.opensOn });
  }, [extent, ranged, view, drawable]);

  const report = useRef(onShown);
  report.current = onShown;
  useEffect(() => { report.current?.(shown === null ? null : { ...shown, following }); }, [shown, following]);

  return {
    shown, following,
    newer: !following && movedAt !== null && last !== null && last > movedAt,
    command,
    /** The view changed: kept; by the reader's hand, it no longer follows. */
    viewed: (now: Shown2D | null, byReader: boolean) => {
      latest.current = now;
      setShown(now);
      if (!byReader) return;
      opened.current = true;
      setFollowing(false);
      setMovedAt(now === null ? null : lastRef.current);
    },
    /** A zoom control moved the view: as a move by hand. */
    moved: () => {
      setFollowing(false);
      setMovedAt(latest.current === null ? null : lastRef.current);
    },
  };
}

/** An image's pixels as a figure. */
export function ImageFigure({ label, image, notes = [] }: {
  label: string;
  image: { width: number; height: number; rgba: string; low: number; high: number };
  notes?: string[];
}) {
  const view = useRef<View>(null);
  const [drawable] = useState(canvasDrawn);
  return (
    <Frame label={label} notes={notes} controls={drawable && <Zooming view={view} />}>
      {drawable ? <ImageViewer image={image} view={view} /> : <Text size="sm" c="dimmed">this browser cannot draw images</Text>}
    </Frame>
  );
}

/** How tall the area a picture is drawn in is. */
const PICTURE_HEIGHT = 360;

/** A picture as it was recorded, as a figure: an area of one height, whatever the picture's size. */
export function PictureFigure({ label, png, notes = [] }: { label: string; png: string; notes?: string[] }) {
  const view = useRef<View>(null);
  const [drawable] = useState(canvasDrawn);
  const height = useDrawnHeight(PICTURE_HEIGHT);
  return (
    <Frame label={label} notes={notes} controls={drawable && <Zooming view={view} />}>
      <Box {...{ [DRAWING]: height }}>
        {drawable ? <PictureViewer png={png} height={height} view={view} /> : <Text size="sm" c="dimmed">this browser cannot draw pictures</Text>}
      </Box>
    </Frame>
  );
}
