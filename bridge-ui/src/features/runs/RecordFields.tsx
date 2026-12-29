import { Box, Button, Code, CopyButton, Group, Paper, Stack, Tabs, Text, Title } from "@mantine/core";

import { TextBlock } from "../../ui/TextBlock";

const SECTIONS = [
  { title: "Run", keys: ["run_id", "state", "status", "started", "finished", "ended", "exit_status", "error"] },
  { title: "Process", keys: ["host", "user", "pid", "process_start_time"] },
  { title: "Launch and environment", keys: ["launch", "code", "environment", "context_error"] },
] as const;

const KNOWN = new Set<string>(SECTIONS.flatMap(({ keys }) => [...keys]));

function label(key: string): string {
  return key.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase());
}

function Scalar({ value }: { value: unknown }) {
  return <Code style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
    {value === "" ? '""' : String(value)}
  </Code>;
}

function FieldValue({ value }: { value: unknown }) {
  if (value === null || typeof value !== "object") return <Scalar value={value} />;
  const array = Array.isArray(value);
  const entries = Object.entries(value);
  if (entries.length === 0) return <Scalar value={array ? "[]" : "{}"} />;
  return (
    <Box component="details">
      <Box component="summary" style={{ cursor: "pointer", color: "var(--mantine-color-anchor)" }}>
        {entries.length} {array ? (entries.length === 1 ? "item" : "items") : (entries.length === 1 ? "field" : "fields")}
      </Box>
      {array ? (
        <Box component="ol" my={4} pl="lg">
          {value.map((item, index) => <li key={index}><FieldValue value={item} /></li>)}
        </Box>
      ) : <Fields entries={entries} />}
    </Box>
  );
}

function Fields({ entries }: { entries: [string, unknown][] }) {
  return (
    <Stack component="dl" gap="xs" m={0}>
      {entries.map(([key, value]) => (
        <Box key={key} style={{ overflowWrap: "anywhere" }}>
          <Text component="dt" size="sm" fw={600}>{label(key)}</Text>
          <Box component="dd" m={0} mt={2}><FieldValue value={value} /></Box>
        </Box>
      ))}
    </Stack>
  );
}

export function RecordFields({ record }: { record: Record<string, unknown> }) {
  const entries = Object.entries(record);
  const sections = [
    ...SECTIONS.map(({ title, keys }) => ({ title, fields: [...keys].filter((key) => Object.hasOwn(record, key)).map((key): [string, unknown] => [key, record[key]]) })),
    { title: "Other fields", fields: entries.filter(([key]) => !KNOWN.has(key)) },
  ].filter(({ fields }) => fields.length > 0);
  return (
    <Tabs defaultValue="structured" keepMounted={false}>
      <Tabs.List aria-label="Record format">
        <Tabs.Tab value="structured">Structured</Tabs.Tab>
        <Tabs.Tab value="json">Raw JSON</Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="structured" pt="sm">
        <Stack gap="sm">
          {sections.length === 0 && <Text size="sm" c="dimmed">No record fields</Text>}
          {sections.map(({ title, fields }) => (
            <Paper key={title} component="section" aria-label={title} withBorder p="sm">
              <Title order={5} mb="xs">{title}</Title>
              <Fields entries={fields} />
            </Paper>
          ))}
        </Stack>
      </Tabs.Panel>
      <Tabs.Panel value="json" pt="sm">
        <Stack>
          <Group justify="flex-end">
            <CopyButton value={JSON.stringify(record, null, 2)}>
              {({ copied, copy }) => <Button onClick={copy} size="compact-sm" variant="light">{copied ? "Copied" : "Copy JSON"}</Button>}
            </CopyButton>
          </Group>
          <TextBlock value={record} />
        </Stack>
      </Tabs.Panel>
    </Tabs>
  );
}
