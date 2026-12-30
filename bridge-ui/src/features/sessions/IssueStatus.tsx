/** A canvas's errors and warnings, kept out of the way: one icon at the canvas's top right (a green
 * tick when there is nothing, a neutral mark when all that is left is what only a launch can check,
 * a warning sign when there are only warnings, an error sign when anything stops the launch), and, folded open below it on a click, the list of them. */

import { ActionIcon, Button, Collapse, Group, Paper, Stack, Text, Tooltip } from "@mantine/core";
import { IconAlertTriangle, IconCircleCheck, IconCircleX, IconHelpCircle } from "@tabler/icons-react";
import type { ReactNode } from "react";

/** One thing wrong, or not checked. */
export interface Issue {
  /** An error stops the launch; a warning does not; `unchecked` is nothing wrong, known only at launch. */
  severity: "error" | "warning" | "unchecked";
  /** Whose it is, as listed: a component's instance, "session settings", "this edit". */
  subject: string;
  message: string;
  /** The full text, when `message` is a summary of it. */
  details?: string;
  /** Opens what it is about (its card). */
  onOpen?: () => void;
}

/** What the status shows, and whether its list is open. */
export interface IssueStatusProps {
  issues: Issue[];
  opened: boolean;
  onToggle: () => void;
  /** More in the list, below the issues (a way to fix one, say). */
  footer?: ReactNode;
}

const LOOKS = {
  error: { Icon: IconCircleX, colour: "var(--mantine-color-red-6)" },
  warning: { Icon: IconAlertTriangle, colour: "var(--mantine-color-orange-6)" },
  unchecked: { Icon: IconHelpCircle, colour: "var(--mantine-color-gray-6)" },
  none: { Icon: IconCircleCheck, colour: "var(--mantine-color-green-6)" },
} as const;

/** Each severity in the list: worst first, what its group is called, its subject's colour. */
const SEVERITIES = [
  { severity: "error", called: "errors", color: "red" },
  { severity: "warning", called: "warnings", color: "orange" },
  { severity: "unchecked", called: "not checked", color: "gray" },
] as const;

const counted = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;

function summary(issues: Issue[]) {
  const count = (severity: Issue["severity"]) => issues.filter((issue) => issue.severity === severity).length;
  const [errors, warnings, unchecked] = [count("error"), count("warning"), count("unchecked")];
  const level = errors ? "error" : warnings ? "warning" : unchecked ? "unchecked" : "none";
  const said = !errors && !warnings ? "no errors or warnings"
    : [errors && counted(errors, "error"), warnings && counted(warnings, "warning")].filter(Boolean).join(", ");
  return { level, said, left: unchecked ? `${unchecked} not checked until launch` : undefined } as const;
}

/** The icon: its look says how things stand; a click opens or closes the list. */
export function IssueStatusIcon({ issues, opened, onToggle }: IssueStatusProps) {
  const { level, said, left } = summary(issues);
  const { Icon, colour } = LOOKS[level];
  return (
    <Tooltip label={[said[0]!.toUpperCase() + said.slice(1), left].filter(Boolean).join("; ")} events={{ hover: true, focus: true, touch: false }}>
      <ActionIcon variant="default" aria-label={`Errors and warnings: ${said}`} aria-description={left} aria-expanded={opened}
        data-level={level} onClick={onToggle}>
        <Icon size={18} color={colour} aria-hidden />
      </ActionIcon>
    </Tooltip>
  );
}

/** The list, folded open below the icon: each subject once (a click opens it), what is wrong with it under it. */
export function IssueList({ issues, opened, footer }: IssueStatusProps) {
  const { said, left } = summary(issues);
  const wrong = issues.some((issue) => issue.severity !== "unchecked");
  const groups: { key: string; severity: Issue["severity"]; subject: string; onOpen?: () => void; issues: Issue[] }[] = [];
  for (const issue of SEVERITIES.flatMap(({ severity }) => issues.filter((each) => each.severity === severity))) {
    const key = `${issue.severity} ${issue.subject}`;
    const group = groups.find((each) => each.key === key);
    if (group) group.issues.push(issue);
    else groups.push({ key, severity: issue.severity, subject: issue.subject, onOpen: issue.onOpen, issues: [issue] });
  }
  return (
    <Collapse expanded={opened} keepMounted={false}>
      <Paper withBorder shadow="sm" p="xs" w={360} role="region" aria-label="Errors and warnings" className="nowheel"
        style={{ maxHeight: "min(420px, 60vh)", overflowY: "auto" }}>
        <Stack gap={6}>
          <Text size="xs" fw={700} c="dimmed">{[wrong ? said[0]!.toUpperCase() + said.slice(1) : "Nothing to fix", left].filter(Boolean).join("; ")}</Text>
          {groups.map((group) => {
            const { Icon, colour } = LOOKS[group.severity];
            const { called, color } = SEVERITIES.find((each) => each.severity === group.severity)!;
            return (
              <Stack key={group.key} gap={2} role="group" aria-label={`${group.subject}: ${called}`}>
                <Group gap={6} wrap="nowrap">
                  <Icon size={14} color={colour} aria-hidden style={{ flex: "none" }} />
                  {group.onOpen ? (
                    <Button size="compact-xs" variant="subtle" color={color} ff="monospace" tt="none"
                      onClick={group.onOpen}>
                      {group.subject}
                    </Button>
                  ) : (
                    <Text size="xs" ff="monospace" fw={600}>{group.subject}</Text>
                  )}
                </Group>
                {group.issues.map((issue, index) => (
                  <Stack key={index} gap={0} pl={20}>
                    <Text size="xs">{issue.message}</Text>
                    {issue.details && issue.details !== issue.message && (
                      <details><summary><Text span size="xs" c="dimmed">Technical details</Text></summary>
                        <Text size="xs" ff="monospace" style={{ whiteSpace: "pre-wrap" }}>{issue.details}</Text>
                      </details>
                    )}
                  </Stack>
                ))}
              </Stack>
            );
          })}
          {footer}
        </Stack>
      </Paper>
    </Collapse>
  );
}
