/** One operation as it runs and once it ended: what it was to do, its log
 * as the action reports it, how it ended, and Cancel while it runs. */

import { Alert, Button, Code, Group, List, Progress, Stack, Table, Text, Title } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { IconCheck, IconX } from "@tabler/icons-react";

import { ActionGlyph, actionIcons } from "../../ui/actionIcons";
import { markChanged, type Operation, useAnswerOperation, useCancelOperation, useDomain, useStream } from "../../api/hooks";
import { streamUrl } from "../../api/stream";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago, at, size } from "../../ui/format";
import { AnchorLink, ButtonLink } from "../../ui/links";
import { LogLines } from "../logs/Log";
import { Loading } from "../../ui/Loading";
import { StateBadge, stateLabel, stateTone } from "../../ui/StateBadge";
import {
  type Amount, followedAt, foldOperationLog,
  type FollowedAt, resultLines, summaryLines, } from "./describe";
import { launchPage } from "../home/pages";

/** A button to the page where what an operation acted on is followed. */
export function FollowLink({
  at,
  variant = "light",
  size = "sm",
}: {
  at: FollowedAt;
  variant?: string;
  size?: string;
}) {
  switch (at.page) {
    case "experiment":
      return (
        <ButtonLink
          to="/launches/$launch/experiments/$"
          params={{ launch: at.mission, _splat: at.experiment }}
          variant={variant}
          size={size}
          tt="none"
        >
          Open experiment {at.experiment}
        </ButtonLink>
      );
    case "mission":
      return (
        <ButtonLink
          to="/launches/$launch"
          params={{ launch: at.mission }}
          variant={variant}
          size={size}
        >
          Open launch
        </ButtonLink>
      );
  }
}

/** How often a running operation's record is read again. */
export const RUNNING_REFRESH_MS = 1_000;

/** How far each long step is: a bar while it runs, full once done. */
/** How a long step ended, or that it goes on: what its bar shows. */
const amountEnds = {
  done: { Icon: IconCheck, color: "green", label: "done" },
  failed: { Icon: IconX, color: "red", label: "failed" },
  stopped: { Icon: actionIcons.cancel, color: "orange", label: "stopped" },
} as const;

/** A step not finished when its operation ended stopped with it (`ended`:
 * the operation's state once it is not running). */
function amountEnd(amount: Amount, ended: string | null): keyof typeof amountEnds | null {
  if (amount.finished) return "done";
  if (ended === null) return null;
  return ended === "cancelled" ? "stopped" : "failed";
}

function Amounts({ amounts, ended }: { amounts: Amount[]; ended: string | null }) {
  if (amounts.length === 0) return null;
  return (
    <Stack gap="xs" aria-label="How far it is">
      {amounts.map((amount) => {
        const end = amountEnd(amount, ended);
        const style = end === null ? null : amountEnds[end];
        const value = amount.finished || amount.checking ? 100 : amount.total ? (100 * amount.done) / amount.total : 0;
        return (
          <Stack key={amount.key} gap={2}>
            <Group gap={6} wrap="nowrap" align="flex-start">
              {style && <style.Icon size={16} aria-label={style.label} color={`var(--mantine-color-${style.color}-text)`}
                style={{ flexShrink: 0, marginTop: 2 }} />}
              <Text size="sm">{amount.text}</Text>
            </Group>
            <Progress
              value={value}
              color={style?.color ?? (amount.checking ? "gray" : undefined)}
              striped={end === null && amount.checking}
              animated={end === null}
              aria-label={amount.text}
            />
          </Stack>
        );
      })}
    </Stack>
  );
}

const EMPTY_LOG = { lines: [], amounts: [] };

/** How far its long steps are, and (`lines`) its log's lines. `ended`: the
 * operation's state once it is not running (null while it runs). */
function Log({ operation, title, lines = true, ended = null }: {
  operation: string; title: string; lines?: boolean; ended?: string | null;
}) {
  const url = streamUrl("/api/v1/operations/{operation}/events", { path: { operation } });
  const log = useStream(url, foldOperationLog, EMPTY_LOG);
  if (log.error) return <ErrorPanel error={log.error} title={`${title} could not be read`} />;
  return (
    <Stack gap={2} aria-label={title}>
      <Amounts amounts={log.state.amounts} ended={ended} />
      {lines && log.state.lines.length === 0 && log.state.amounts.length === 0 && (
        <Text size="sm" c="dimmed">
          nothing reported yet
        </Text>
      )}
      {lines && <LogLines entries={log.state.lines.map(({ level, ...line }) => ({
        ...line,
        level: level === "finished"
          ? line.text === "finished: failed" ? "error" : line.text === "finished: succeeded" ? "success" : "note"
          : level,
      }))} />}
      {log.dropped && (
        <Text size="xs" c="yellow">
          connection lost, reconnecting…
        </Text>
      )}
    </Stack>
  );
}

type Asked = NonNullable<Operation["question"]>;

/** The answers' words, by question and answer. */
const ANSWER_LABELS: Record<string, Record<string, string>> = {
  confirm_uploads: { upload_and_launch: "Upload and launch", do_not_upload: "Don't upload" },
};

interface UploadsAsked {
  items: {
    name: string; source: string; destination: string; bytes: number | null;
    copied_from?: { host: string; on_this_machine: boolean; fetch_only: boolean; checkpoint: string } | null;
  }[];
  known_bytes: number;
  limit_bytes: number | null;
  unknown_size: boolean;
  over_limit: boolean;
}

function UploadsAskedAbout({ uploads }: { uploads: UploadsAsked }) {
  return (
    <Stack gap="xs">
      <Table withTableBorder fz="sm" aria-label="Pending uploads">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Upload</Table.Th>
            <Table.Th>From → on the host</Table.Th>
            <Table.Th>Size</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {uploads.items.map((item) => (
            <Table.Tr key={`${item.name}:${item.destination}`}>
              <Table.Td>{item.copied_from ? `checkpoint ${item.name}` : item.name}</Table.Td>
              <Table.Td>
                {item.copied_from && !item.copied_from.on_this_machine && `host ${item.copied_from.host} → `}
                {item.copied_from?.fetch_only ? (
                  <Code>{item.destination}</Code>
                ) : (
                  <><Code>{item.source}</Code> → <Code>{item.destination}</Code></>
                )}
              </Table.Td>
              <Table.Td>{item.bytes === null ? "unknown" : size(item.bytes)}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <Text size="sm">
        {size(uploads.known_bytes)}{uploads.unknown_size ? " measured, plus uploads of unknown size" : " to transfer"}.
        {uploads.limit_bytes !== null && ` This host’s confirmation threshold is ${size(uploads.limit_bytes)}.`}
        {uploads.over_limit && " The pending uploads exceed that threshold."}
      </Text>
    </Stack>
  );
}

/** The question a running operation waits on, and its answers. */
function Question({ operation, asked }: { operation: string; asked: Asked }) {
  const answer = useAnswerOperation(operation);
  const labels = ANSWER_LABELS[asked.question] ?? {};
  const label = (choice: string) => labels[choice] ?? choice;
  return (
    <Alert color="yellow" title={asked.text} aria-label="It asks">
      <Stack gap="sm">
        {asked.question === "confirm_uploads" && <UploadsAskedAbout uploads={asked.details as unknown as UploadsAsked} />}
        <Text size="xs" c="dimmed">
          Not answered by {at(asked.answer_by)}, it takes “{label(asked.default)}”.
        </Text>
        <Group>
          {asked.choices.map((choice) => (
            <Button
              key={choice}
              size="sm"
              variant={choice === asked.default ? "default" : "filled"}
              loading={answer.isPending && answer.variables?.answer === choice}
              disabled={answer.isPending}
              onClick={() => answer.mutate({ question_id: asked.question_id, answer: choice })}
            >
              {label(choice)}
            </Button>
          ))}
        </Group>
        {answer.error && <ErrorPanel error={answer.error} title="Answer not accepted" />}
      </Stack>
    </Alert>
  );
}

/** What an operation's end changes: once it is seen to end, what other screens show is asked again; once it is seen
 * to have succeeded, `onSucceeded` is told (once). */
function useOperationEnds(state: string | undefined, onSucceeded?: () => void) {
  const queries = useQueryClient();
  const running = useRef(false);
  useEffect(() => {
    if (state === "running") running.current = true;
    else if (state !== undefined && running.current) {
      running.current = false;
      void markChanged(queries);
    }
  }, [state, queries]);
  const told = useRef(false);
  useEffect(() => {
    if (state === "succeeded" && !told.current) {
      told.current = true;
      onSucceeded?.();
    }
  }, [state, onSucceeded]);
}

/** An operation in one line, in the place of the button that started it: how far it is (its step under way, as
 * the operation panel's bars show it), how it ended, and Details (the whole panel: `onDetails`). `onAgain`: offered
 * once it did not succeed. */
export function OperationProgress({ operation, label, onDetails, onAgain, onSucceeded }: {
  operation: string; label: string; onDetails: () => void; onAgain?: () => void; onSucceeded?: () => void;
}) {
  const record = useOperationRecord(operation);
  const state = record.data?.state;
  useOperationEnds(state, onSucceeded);
  const url = streamUrl("/api/v1/operations/{operation}/events", { path: { operation } });
  const log = useStream(url, foldOperationLog, EMPTY_LOG);
  const amounts = log.state.amounts;
  const step = amounts.find((amount) => !amount.finished) ?? amounts[amounts.length - 1];
  const ended = state === undefined || state === "running" ? null : { text: stateLabel(state), color: stateTone(state) };
  const counted = step && !step.checking && step.total ? (100 * step.done) / step.total : null;
  const value = ended ? 100 : step?.finished ? 100 : counted ?? 100;
  const said = ended ? `${label}: ${ended.text}` : step ? step.text : `${label}…`;
  return (
    <Stack gap={3} style={{ minWidth: 180, maxWidth: "100%" }} role="status" aria-label={`${label}: ${ended ? ended.text : "under way"}`}>
      <Group gap={6} justify="space-between" wrap="nowrap">
        <Text size="xs" style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={said}>{said}</Text>
        <Group gap={4} wrap="nowrap">
          {ended && state !== "succeeded" && onAgain && <Button size="compact-xs" variant="subtle" onClick={onAgain}>Again</Button>}
          <Button size="compact-xs" variant="subtle" onClick={onDetails}>Details</Button>
        </Group>
      </Group>
      <Progress value={value} size="sm" color={ended?.color} animated={!ended} striped={!ended && counted === null}
        aria-label={said} />
    </Stack>
  );
}

/** The operation's record, read again while it runs (one query, wherever it is shown). */
function useOperationRecord(operation: string) {
  return useDomain(
    "/api/v1/operations/{operation}",
    { params: { path: { operation } } },
    { refetchInterval: (query) => (query.state.data?.state === "running" ? RUNNING_REFRESH_MS : false) },
  );
}

/** An operation as it goes: how far its long steps are, the question it
 * waits on, its log (`showLog`: its lines too), and Cancel while it runs. */
export function OperationLive({ operation, title, showLog = true }: {
  operation: string;
  title: string;
  showLog?: boolean;
}) {
  const record = useOperationRecord(operation);
  const cancel = useCancelOperation();
  const { refetch } = record;
  useEffect(() => {
    if (cancel.isSuccess) void refetch();
  }, [cancel.isSuccess, refetch]);
  const data = record.data;
  const running = data?.state === "running";
  return (
    <Stack gap="sm">
      {running && data?.question && <Question operation={operation} asked={data.question} />}
      <Log operation={operation} title={title} lines={showLog}
        ended={data === undefined || running ? null : data.state} />
      {running && (
        <Group>
          <Button
            color="red"
            variant="light"
            leftSection={<ActionGlyph action="cancel" />}
            onClick={() => cancel.mutate(operation)}
            loading={cancel.isPending}
            disabled={data.cancel_requested}
          >
            {data.cancel_requested ? "Cancel asked: stopping at its next step" : "Cancel"}
          </Button>
        </Group>
      )}
      {cancel.error && <ErrorPanel error={cancel.error} title="Could not cancel" />}
    </Stack>
  );
}

/** What the action says it would do (its plan), one line each. */
export function OperationPlan({ summary }: { summary: Operation["summary"] }) {
  return (
    <List size="sm">
      {summaryLines(summary).map((line) => (
        <List.Item key={line}>
          <Code>{line}</Code>
        </List.Item>
      ))}
    </List>
  );
}

/** Where to follow it: its experiment, its mission. */
function Follow({ operation }: { operation: Operation }) {
  const at = followedAt(operation);
  if (at.length === 0) return null;
  return (
    <Group gap="xs" aria-label="Follow it">
      {at.map((where, index) => <FollowLink key={where.page} at={where} variant={index === 0 ? "filled" : "light"} />)}
    </Group>
  );
}

export function OperationPanel({ operation, onSucceeded }: {
  operation: string;
  /** Called once, when the operation is seen to have succeeded. */
  onSucceeded?: () => void;
}) {
  const record = useOperationRecord(operation);
  const isLaunch = record.data?.kind === "launch";
  const logTitle = isLaunch ? "Launch log" : "Operation log";
  /** A launch whose mission is made shows itself as it goes on that mission's page. */
  const onMissionPage = isLaunch && Boolean(record.data?.mission);
  useOperationEnds(record.data?.state, onSucceeded);
  return (
    <Loading query={record}>
      {(data) => (
        <Stack>
          <Group justify="space-between">
            <Group gap="xs">
              <Text fw={600}>{data.kind}</Text>
              {data.mission && (
                <AnchorLink {...launchPage(data.mission)} ff="monospace" size="sm">
                  {data.mission}
                </AnchorLink>
              )}
            </Group>
            <StateBadge state={data.state} />
          </Group>
          <Text size="xs" c="dimmed">
            started {ago(data.created)}
            {data.finished ? ` · ended ${ago(data.finished)}` : ""}
            {data.cancel_requested ? " · cancel asked" : ""}
          </Text>
          {onMissionPage && <Follow operation={data} />}
          {onMissionPage && data.state === "running" && data.question && (
            <Question operation={operation} asked={data.question} />
          )}
          <Title order={5}>{isLaunch ? "Launch plan" : "Operation plan"}</Title>
          <OperationPlan summary={data.summary} />
          {onMissionPage ? (
            <Text size="sm" c="dimmed">Launch log, upload progress and Cancel are on the launch page.</Text>
          ) : (
            <>
              <Title order={5}>{logTitle}</Title>
              <OperationLive operation={operation} title={logTitle} />
            </>
          )}
          {data.result && (
            <Alert color="green" title="It did">
              {resultLines(data.result).map((line) => (
                <Text key={line} size="sm">
                  {line}
                </Text>
              ))}
            </Alert>
          )}
          {data.error && (
            <ErrorPanel error={data.error} title={data.state === "cancelled" ? "It was cancelled" : "It failed"} />
          )}
          {!onMissionPage && <Follow operation={data} />}
        </Stack>
      )}
    </Loading>
  );
}
