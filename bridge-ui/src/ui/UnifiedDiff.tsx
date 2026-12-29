/** A unified difference (`diff -u`) as text, each line coloured by what it is: added, removed, a hunk's
 * place, the files compared, or kept. */

import { Box } from "@mantine/core";

type LineKind = "files" | "added" | "removed" | "place" | "kept";

const COLOURS: Record<LineKind, string | undefined> = {
  files: "dimmed", added: "green.8", removed: "red.8", place: "blue.7", kept: undefined,
};

function kindOf(line: string): LineKind {
  if (line.startsWith("+++") || line.startsWith("---")) return "files";
  if (line.startsWith("+")) return "added";
  if (line.startsWith("-")) return "removed";
  if (line.startsWith("@@")) return "place";
  return "kept";
}

export function UnifiedDiff({ text, label = "Difference" }: { text: string; label?: string }) {
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  return (
    <Box component="pre" aria-label={label} ff="monospace" fz="xs" m={0} p="xs"
      style={{ overflowX: "auto", border: "1px solid var(--mantine-color-default-border)", borderRadius: 4 }}>
      {lines.map((line, index) => {
        const kind = kindOf(line);
        return (
          <Box key={index} component="span" c={COLOURS[kind]} data-line={kind} style={{ display: "block" }}>
            {line || " "}
          </Box>
        );
      })}
    </Box>
  );
}
