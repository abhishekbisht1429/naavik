import { Box } from "@mantine/core";

import { useStream } from "../../api/hooks";
import { streamUrl } from "../../api/stream";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { at } from "../../ui/format";
import { LogLines } from "../logs/Log";
import { describe, foldTimeline, RUN_EVENT_TYPES } from "./timeline";

export function MissionRunEvents({ mission }: { mission: string }) {
  const url = streamUrl("/api/v1/missions/{mission}/events", { path: { mission }, query: { types: RUN_EVENT_TYPES } });
  const events = useStream(url, foldTimeline, []);
  if (events.error && events.error.code !== "not_found") {
    return <ErrorPanel error={events.error} title="Run events could not be read" />;
  }
  if (!events.state.length) return null;
  return (
    <Box component="details">
      <Box component="summary" style={{ cursor: "pointer" }}>Run events</Box>
      <LogLines entries={events.state.map((event) => ({
        key: `${event.epoch}:${event.seq}`, text: describe(event), time: at(event.time),
      }))} />
    </Box>
  );
}
