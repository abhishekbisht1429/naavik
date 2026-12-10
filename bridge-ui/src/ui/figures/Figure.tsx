/** A figure: what is drawn, its controls, its legend, the read-out under
 * the pointer, and what it says of itself.
 *
 * The wheel zooms and dragging pans (along x; with shift, along y; a grid
 * along both). The controls zoom in and out about the middle, switch
 * dragging to selecting the part to zoom to, put everything back, and turn
 * the y axis into a logarithm where that means something. A reader's view
 * survives the data changing under it. What draws it is a renderer
 * (`renderers/`); everything a reader sees besides the plot is drawn here,
 * the same whichever renderer draws. */

import { ActionIcon, Box, Group, List, Text, Tooltip, UnstyledButton } from "@mantine/core";
import { IconFocusCentered, IconMathFunction, IconZoomIn, IconZoomInArea, IconZoomOut } from "@tabler/icons-react";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";

import { useShownScheme } from "../appearance";
import { canvasDrawn } from "../canvas";
import { valueText } from "../format";
import { ImageViewer } from "./ImageViewer";
import { type ReadOut, readOutAt } from "./readout";
import type { Drawing2D, Renderer2D, View, View2D } from "./renderers/renderer";
import { useRenderer2D } from "./renderers/registry";
import { type LegendEntry, type Scene, withoutHidden } from "./scene";
import { type FigureTheme, figureTheme } from "./theme";

export function useFigureTheme(): FigureTheme {
  const scheme = useShownScheme();
  return useMemo(() => figureTheme(scheme), [scheme]);
}

function Control({ label, onClick, pressed, children }: { label: string; onClick: () => void; pressed?: boolean; children: ReactNode }) {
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
        <List size="xs" c="dimmed" aria-label={`${label}: notes`}>
          {notes.map((note) => <List.Item key={note}>{note}</List.Item>)}
        </List>
      )}
    </figure>
  );
}

function Zooming({ view, select }: { view: RefObject<View | null>; select?: { active: boolean; set: (active: boolean) => void } }) {
  return (
    <>
      <Control label="Zoom in" onClick={() => view.current?.zoomBy(0.5)}><IconZoomIn size={15} /></Control>
      <Control label="Zoom out" onClick={() => view.current?.zoomBy(2)}><IconZoomOut size={15} /></Control>
      {select && (
        <Control label="Drag to select what to zoom to" pressed={select.active} onClick={() => {
          (view.current as View2D | null)?.selectToZoom(!select.active);
          select.set(!select.active);
        }}><IconZoomInArea size={15} /></Control>
      )}
      <Control label="Show everything" onClick={() => view.current?.reset()}><IconFocusCentered size={15} /></Control>
    </>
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

/** A scene drawn by the 2-D renderer into a box of `height`, its read-out over it. */
function Drawn2D({ renderer, label, scene, height, view, onShown, theme }: {
  renderer: Renderer2D; label: string; scene: Scene; height: number; view: RefObject<View2D | null>;
  onShown?: (first: number, last: number) => void; theme: FigureTheme;
}) {
  const element = useRef<HTMLDivElement>(null);
  const drawing = useRef<Drawing2D | null>(null);
  const [pointer, setPointer] = useState<{ left: number; top: number; readOut: ReadOut } | null>(null);
  const shown = useRef(scene);
  shown.current = scene;
  const told = useRef(onShown);
  told.current = onShown;

  useEffect(() => {
    if (!element.current) return;
    const drawn = renderer.mount(element.current);
    drawing.current = drawn;
    view.current = drawn.view;
    const left = [
      drawn.onViewChange((range) => told.current?.(range.first, range.last)),
      drawn.onPointer((at) => {
        const readOut = at && at.x !== undefined && at.y !== undefined ? readOutAt(shown.current, at.x, at.y) : null;
        setPointer(at && readOut ? { left: at.left, top: at.top, readOut } : null);
      }),
    ];
    drawn.draw(shown.current);
    const resized = new ResizeObserver(() => drawn.resize());
    resized.observe(element.current);
    return () => {
      resized.disconnect();
      for (const leave of left) leave();
      drawn.dispose();
      drawing.current = null;
      view.current = null;
    };
  }, [renderer, view]);

  useEffect(() => { drawing.current?.draw(scene); }, [scene]);

  return (
    <div style={{ position: "relative" }} onPointerLeave={() => setPointer(null)}>
      <div ref={element} style={{ width: "100%", height }} />
      {pointer && <ReadOutBox label={label} readOut={pointer.readOut} left={pointer.left} top={pointer.top} theme={theme} />}
    </div>
  );
}

/** A figure of the scene `scene(logY)`. */
export function SceneFigure({ label, scene, notes = [], height = 300, logScale = false, onShown }: {
  label: string;
  /** The scene to draw; called again with the y axis as a logarithm when the reader asks. */
  scene: (logY: boolean) => Scene;
  notes?: string[];
  height?: number;
  /** Whether a logarithmic y axis is offered. */
  logScale?: boolean;
  onShown?: (first: number, last: number) => void;
}) {
  const theme = useFigureTheme();
  const renderer = useRenderer2D();
  const drawable = renderer !== null && renderer.available();
  const view = useRef<View2D>(null);
  const [logY, setLogY] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const whole = useMemo(() => scene(logY), [scene, logY]);
  const drawn = useMemo(() => withoutHidden(whole, hidden), [whole, hidden]);
  const toggle = (key: string) => setHidden((now) => {
    const next = new Set(now);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  return (
    <Frame label={label} notes={notes} controls={drawable && (
      <>
        {logScale && <Control label="Logarithmic y axis" pressed={logY} onClick={() => setLogY(!logY)}><IconMathFunction size={15} /></Control>}
        <Zooming view={view} select={{ active: selecting, set: setSelecting }} />
      </>
    )}>
      {renderer === null ? <div style={{ height }} /> : !drawable ? <Text size="sm" c="dimmed">this browser cannot draw figures</Text> : (
        <>
          <Legend label={label} entries={whole.legend} hidden={hidden} onToggle={toggle} />
          <Drawn2D renderer={renderer} label={label} scene={drawn} height={height} view={view} onShown={onShown} theme={theme} />
          {whole.colourScale && <ColourScale label={label} scale={whole.colourScale} />}
        </>
      )}
    </Frame>
  );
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
