/** A figure: what is drawn, its controls, and what it says of itself.
 *
 * The wheel zooms and dragging pans (along x; with shift, along y; a grid
 * along both). The controls zoom in and out about the middle, switch
 * dragging to selecting the part to zoom to, put everything back, and turn
 * the y axis into a logarithm where that means something. A reader's view
 * survives the data changing under it. */

import { ActionIcon, Group, List, Text, Tooltip } from "@mantine/core";
import { IconFocusCentered, IconMathFunction, IconZoomIn, IconZoomInArea, IconZoomOut } from "@tabler/icons-react";
import type { EChartsCoreOption } from "echarts/core";
import { type ReactNode, useMemo, useRef, useState } from "react";

import { useShownScheme } from "../appearance";
import { canvasDrawn } from "../canvas";
import { Engine, type View } from "./engine";
import { ImageViewer } from "./ImageViewer";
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

function Zooming({ view, select }: { view: React.RefObject<View | null>; select?: { active: boolean; set: (active: boolean) => void } }) {
  return (
    <>
      <Control label="Zoom in" onClick={() => view.current?.zoomBy(0.5)}><IconZoomIn size={15} /></Control>
      <Control label="Zoom out" onClick={() => view.current?.zoomBy(2)}><IconZoomOut size={15} /></Control>
      {select && (
        <Control label="Drag to select what to zoom to" pressed={select.active} onClick={() => {
          view.current?.selectToZoom(!select.active);
          select.set(!select.active);
        }}><IconZoomInArea size={15} /></Control>
      )}
      <Control label="Show everything" onClick={() => view.current?.reset()}><IconFocusCentered size={15} /></Control>
    </>
  );
}

/** A figure drawn by the engine from `option(logY)`. */
export function ChartFigure({ label, option, notes = [], height = 300, logScale = false, onShown }: {
  label: string;
  /** The option to draw; called again with the y axis as a logarithm when the reader asks. */
  option: (logY: boolean) => EChartsCoreOption;
  notes?: string[];
  height?: number;
  /** Whether a logarithmic y axis is offered. */
  logScale?: boolean;
  onShown?: (first: number, last: number) => void;
}) {
  const view = useRef<View>(null);
  const [logY, setLogY] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [drawable] = useState(canvasDrawn);
  const drawn = useMemo(() => option(logY), [option, logY]);
  return (
    <Frame label={label} notes={notes} controls={drawable && (
      <>
        {logScale && <Control label="Logarithmic y axis" pressed={logY} onClick={() => setLogY(!logY)}><IconMathFunction size={15} /></Control>}
        <Zooming view={view} select={{ active: selecting, set: setSelecting }} />
      </>
    )}>
      {drawable
        ? <Engine option={drawn} height={height} view={view} onShown={onShown} />
        : <Text size="sm" c="dimmed">this browser cannot draw figures</Text>}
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
