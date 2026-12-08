import { Stack, Text, Tooltip, VisuallyHidden } from "@mantine/core";
import { IconBox, IconCheck, IconClipboardCheck, IconDatabase, IconLock, IconPackageImport, IconListCheck } from "@tabler/icons-react";

import type { Model } from "../../api/models";
import { at } from "../../ui/format";

type Stage = Model<"StepStageProgress">;
type Release = Model<"StepRelease">;

const stageIcons = {
  wait_for_lease: IconLock,
  create_environment: IconBox,
  install_requirements: IconPackageImport,
  check_requirements: IconListCheck,
  preflight: IconClipboardCheck,
  prepare_data: IconDatabase,
  mark_ready: IconCheck,
};

const statusText: Record<Stage["state"], string> = {
  pending: "Pending",
  running: "Running",
  done: "Completed",
  failed: "Failed",
  stopped: "Stopped",
  blocked: "Blocked",
  unknown: "Status unavailable",
};

/** What a login-node step did with the jobs held for it: one line, naming each job its scheduler refused. */
function HeldJobs({ step, release }: { step: string; release: Release }) {
  const done = release.action === "release" ? "Released" : "Cancelled";
  const count = `${release.jobs.length} held job${release.jobs.length === 1 ? "" : "s"}`;
  const refused = release.jobs.filter((job) => !job.ok);
  return (
    <Stack gap={2} aria-label={`Held jobs of ${step}`} role="group">
      <Text size="xs" c="dimmed">{done} {count} · {at(release.at)}</Text>
      {refused.map((job) => (
        <Text key={job.job_ref} size="xs" c="red" style={{ overflowWrap: "anywhere" }}>
          Could not {release.action} job {job.job_ref}{job.said ? `: ${job.said}` : ""}
        </Text>
      ))}
    </Stack>
  );
}

export function SetupPipeline({ step, stages, release }: { step: string; stages?: Stage[]; release?: Release }) {
  if (!stages?.length) return release ? <HeldJobs step={step} release={release} /> : null;
  return (
    <>
    <ol className="setup-pipeline" role="list" aria-label={`Stages for ${step}`}>
      {stages.map((stage) => {
        const Icon = stageIcons[stage.stage];
        const status = statusText[stage.state];
        const time = stage.ended_at ?? stage.started_at;
        const details = [status, time && at(time), stage.seconds !== null && `${stage.seconds.toFixed(1)} s`].filter(Boolean).join(" · ");
        return (
          <li key={stage.stage} className="setup-pipeline-stage mission-stage-status" data-tone={stage.state}>
            <Tooltip label={details}>
              <span className="mission-timeline-ring">{Icon && <Icon size={12} stroke={2} aria-hidden />}</span>
            </Tooltip>
            <Text span size="xs">{stage.label}</Text>
            <VisuallyHidden>{status}</VisuallyHidden>
          </li>
        );
      })}
    </ol>
    {release && <HeldJobs step={step} release={release} />}
    </>
  );
}
