/** An axis of iterations to slide along: a tick where something was recorded, on a true scale (a gap shows
 * where nothing was), and a thumb on the one shown. It draws no figure: it says which iteration is chosen. */

import { Box, Button, Group, Stack, Text } from "@mantine/core";
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import { type KeyboardEvent, type PointerEvent, useMemo, useRef } from "react";

import { niceTicks, shortNumber } from "../axis";
import { Control } from "./Figure";
import "./IterationStrip.css";

/** The place in `iterations` (rising) nearest to `at`; the earlier of two as near. */
export function nearestIteration(iterations: number[], at: number): number {
  let low = 0;
  let high = iterations.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (iterations[middle]! < at) low = middle + 1; else high = middle;
  }
  return low > 0 && at - iterations[low - 1]! <= iterations[low]! - at ? low - 1 : low;
}

/** Ticks are drawn at this many places at most: more would lie on each other. */
const PLACES = 1000;

/** `iterations`: those recorded, rising. `chosen`: the one shown, null for the newest, whichever that is as
 * more arrive. `live`: more may arrive, so following the newest is offered. */
export function IterationStrip({ iterations, chosen, live = false, label, onChange }: {
  iterations: number[]; chosen: number | null; live?: boolean;
  /** What slides ("attention/map"). */
  label: string;
  onChange: (chosen: number | null) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const newest = iterations.length - 1;
  const index = chosen === null ? newest : nearestIteration(iterations, chosen);
  const first = iterations[0] ?? 0;
  const last = iterations[newest] ?? 0;
  const share = (iteration: number) => (last > first ? (iteration - first) / (last - first) : 0);
  const ticks = useMemo(() => {
    const places = new Set(iterations.map((iteration) => Math.round(share(iteration) * PLACES)));
    return [...places].map((place) => `M${place} 0V1`).join("");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `share` is of `iterations`
  }, [iterations]);
  if (iterations.length === 0) return null;

  const choose = (at: number) => {
    const within = Math.min(newest, Math.max(0, at));
    onChange(within === newest ? null : iterations[within]!);
  };
  const keyed = (event: KeyboardEvent) => {
    const page = Math.max(1, Math.round(iterations.length / 10));
    const to = { ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1,
      PageDown: index - page, PageUp: index + page, Home: 0, End: newest }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    choose(to);
  };
  const slid = (event: PointerEvent) => {
    const box = track.current?.getBoundingClientRect();
    if (!box?.width) return;
    const at = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    choose(nearestIteration(iterations, first + at * (last - first)));
  };
  return (
    <Stack gap={2}>
      <Group gap={8} wrap="wrap">
        {iterations.length > 1 && (
          <>
            <Control label="Show the one before" onClick={() => choose(index - 1)}><IconChevronLeft size={15} /></Control>
            <Control label="Show the next one" onClick={() => choose(index + 1)}><IconChevronRight size={15} /></Control>
          </>
        )}
        <Text size="xs" fw={500}>
          Iteration {iterations[index]}{chosen === null && iterations.length > 1 ? " (newest)" : ""} · {index + 1} of {iterations.length}
        </Text>
        {live && (
          <Button size="compact-xs" variant={chosen === null ? "light" : "subtle"} color="gray" aria-pressed={chosen === null}
            onClick={() => onChange(null)}>Follow latest</Button>
        )}
      </Group>
      {iterations.length > 1 && (
        <Box className="iteration-strip" role="slider" tabIndex={0} aria-label={`Iteration of ${label}`} aria-valuemin={first} aria-valuemax={last}
          aria-valuenow={iterations[index]} aria-valuetext={`iteration ${iterations[index]}, ${index + 1} of ${iterations.length}`}
          onKeyDown={keyed}
          onPointerDown={(event) => { event.currentTarget.setPointerCapture?.(event.pointerId); slid(event); }}
          onPointerMove={(event) => { if (event.buttons & 1) slid(event); }}>
          <div ref={track} className="iteration-strip-track">
            <svg viewBox={`0 0 ${PLACES} 1`} preserveAspectRatio="none" aria-hidden><path d={ticks} vectorEffect="non-scaling-stroke" /></svg>
            {niceTicks(first, last, 5).filter(Number.isInteger).map((at) => (
              <span key={at} className="iteration-strip-number" style={{ left: `${share(at) * 100}%` }}>{shortNumber(at)}</span>
            ))}
            <div className="iteration-strip-thumb" style={{ left: `${share(iterations[index]!) * 100}%` }} />
          </div>
        </Box>
      )}
    </Stack>
  );
}
