/** An `ApiError` as the bridge gave it: its message and each problem,
 * located where it is (file, then the path of keys in it). */

import { Alert, List, Text } from "@mantine/core";

import type { ApiError, Problem } from "../api/client";

function where(problem: Problem): string {
  const location = problem.location;
  if (!location) return "";
  const path = location.path.map((segment) => (typeof segment === "number" ? `[${segment}]` : `.${segment}`)).join("");
  return `${location.file ?? ""}${path ? ` ${path.replace(/^\./, "")}` : ""}`;
}

/** What the panel shows of an error: an `ApiError`, or an error the bridge
 * recorded (an operation's: its body, with no response). */
type Shown = Pick<ApiError, "message" | "problems">;

export function ErrorPanel({ error, title = "The bridge refused this" }: { error: Shown; title?: string }) {
  // A problem that only repeats the message, placed nowhere inside a file, says nothing more.
  const problems = error.problems.filter((problem) => problem.message !== error.message || (problem.location?.path.length ?? 0) > 0);
  return (
    <Alert color="red" title={title} role="alert" style={{ overflowWrap: "anywhere" }}>
      <Text size="sm">{error.message}</Text>
      {problems.length > 0 && (
        <List size="sm" mt="xs">
          {problems.map((problem, index) => (
            <List.Item key={index}>
              {where(problem) && (
                <Text span ff="monospace" size="xs" mr="xs">
                  {where(problem)}
                </Text>
              )}
              {problem.message}
            </List.Item>
          ))}
        </List>
      )}
    </Alert>
  );
}
