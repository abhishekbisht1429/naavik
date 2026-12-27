/** A run's progress by stage (`runStages`): a strip of its milestones (setup, the steps and hooks of its one
 * iteration or its pass over the data, wrap-up), filled to where it stands, what it runs now said under it; of a
 * pass, the chain one batch runs with the step running now lit. For a run whose iterations are no axis (an
 * analysis). */

import { Group, Stack, Text, Tooltip } from "@mantine/core";
import { Fragment } from "react";

import { useGlide } from "../../ui/glide";
import type { Tone } from "../../ui/theme";
import { valueText } from "../../ui/format";
import { type RunPlan, runStrip, stagePlace, type StageNow } from "../launches/runStages";
import "./RunStrip.css";

/** How long the strip takes to reach a new place: about the time between two reports of progress. */
const GLIDE_MS = 1000;

/** How long is left of a pass at `perSecond` iterations a second, in words (null: not known). */
export function leftText(iteration: number | null, iterations: number, perSecond: number | null): string | null {
  if (iteration === null || perSecond === null || perSecond <= 0 || iteration >= iterations) return null;
  const seconds = Math.round((iterations - iteration) / perSecond);
  if (seconds < 90) return `about ${seconds} s left`;
  if (seconds < 90 * 60) return `about ${Math.round(seconds / 60)} min left`;
  return `about ${(seconds / 3600).toFixed(1)} h left`;
}

export function RunStrip({ plan, now, done, tone, perSecond = null, stoppedAs = null }: {
  plan: RunPlan;
  now: StageNow | null;
  /** It ran to its end. */
  done: boolean;
  /** How its run is going (the strip's colour); the highlight moves only while it runs. */
  tone: Tone;
  perSecond?: number | null;
  /** It stopped short: how ("failed", "cancelled"), said where it stopped. */
  stoppedAs?: string | null;
}) {
  const strip = runStrip(plan);
  const place = stagePlace(plan, now, done);
  const position = useGlide(place.position, tone === "highlight" ? GLIDE_MS : 0) ?? place.position;
  const left = strip.pass && !done && !stoppedAs ? leftText(now?.iteration ?? null, strip.iterations, perSecond) : null;
  // Stopped short: where, when it had said where it was.
  const said = stoppedAs ? (now ? `${stoppedAs} in ${place.said}` : stoppedAs) : done && strip.pass ? `done · ${strip.iterations} ${strip.unit === "batch" ? "batches" : "iterations"}` : place.said;
  return (
    <Stack gap={4} className="run-strip" data-tone={tone} role="group" aria-label="Its progress by stage">
      <div className="run-strip-names" aria-hidden="true">
        {strip.milestones.map((milestone, index) => (
          <Tooltip key={`${milestone.label} ${index}`} label={milestone.members.join(" › ") || milestone.label} withinPortal
            disabled={milestone.members.length < 2}>
            <span className="run-strip-name" data-kind={milestone.kind} data-now={place.milestone === index && !done || undefined}
              style={{ left: `${milestone.from * 100}%`, maxWidth: `${(milestone.to - milestone.from) * 100}%` }}>
              {milestone.kind === "pass" ? `${milestone.label} · ${strip.iterations} ${strip.unit === "batch" ? "batches" : "iterations"}` : milestone.label}
            </span>
          </Tooltip>
        ))}
      </div>
      <div className="run-strip-track" role="progressbar" aria-label="progress" aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(place.position * 100)} aria-valuetext={said}>
        <div className="run-strip-filled" data-moving={tone === "highlight" || undefined} style={{ width: `${position * 100}%` }} />
        {strip.milestones.map((milestone, index) => (
          <span key={`${milestone.label} ${index}`} className="run-strip-mark" data-reached={place.position >= milestone.from && place.milestone !== null || undefined}
            style={{ left: `${milestone.from * 100}%` }} />
        ))}
        <span className="run-strip-mark" data-reached={done || undefined} data-end style={{ left: "100%" }} />
        {stoppedAs && <span className="run-strip-stopped" style={{ left: `${place.position * 100}%` }} aria-hidden="true">✕</span>}
      </div>
      <Group gap="xs">
        <Text size="sm" aria-label="What it runs now">{said}</Text>
        {perSecond != null && !done && !stoppedAs && strip.pass && (
          <Text size="sm" c="dimmed">· {valueText(perSecond)} {strip.unit === "batch" ? "batches" : "it"}/s</Text>
        )}
        {left && <Text size="sm" c="dimmed">· {left}</Text>}
      </Group>
      {strip.pass && strip.chain.length > 0 && (
        <Text size="xs" c="dimmed" aria-label={`What each ${strip.unit} runs`}>
          each {strip.unit}:{" "}
          {strip.chain.map((name, index) => (
            <Fragment key={`${name} ${index}`}>
              {index > 0 && " › "}
              <span className="run-strip-link" data-now={place.chainAt === index && !done && !stoppedAs || undefined}>{name}</span>
            </Fragment>
          ))}
        </Text>
      )}
    </Stack>
  );
}
