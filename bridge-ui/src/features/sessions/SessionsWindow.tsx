/** The Sessions window: the repository's sessions by type (a tab each),
 * by folder, filtered by name; each opens in the main area, or starts a
 * mission. **New session** writes one where the project's layout says. */

import { Badge, Button, Group, Input, Modal, NumberInput, SegmentedControl, Select, Stack, Tabs, Text, TextInput, Tooltip } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useDomain, useDomainChange } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink } from "../../ui/links";
import { countsByType, nameOf, sessionFolders, typeLabel } from "./sessions";

function NewSession({ types, sessionType, onClose }: { types: string[]; sessionType: string; onClose: () => void }) {
  const layout = useDomain("/api/v1/project-layout", {});
  const create = useDomainChange("/api/v1/sessions/new");
  const queries = useQueryClient();
  const navigate = useNavigate();
  const [kind, setKind] = useState(sessionType);
  const [name, setName] = useState("");
  const [componentsPackage, setComponentsPackage] = useState("");
  const [sessionsDir, setSessionsDir] = useState("runs");
  const [seed, setSeed] = useState<number | string>(0);
  // How long it runs: exactly one of the two is given (the framework's rule).
  const [unit, setUnit] = useState<"max_iterations" | "epochs">("max_iterations");
  const [length, setLength] = useState<number | string>("");
  const ready = name.trim() !== "" && componentsPackage.trim() !== "" && sessionsDir.trim() !== "" && Number(length) >= 1;
  const submit = () =>
    create.mutate(
      {
        name: name.trim(),
        session_type: kind,
        session_config: {
          rng_seed: Number(seed),
          sessions_dir: sessionsDir.trim(),
          components_package: componentsPackage.trim(),
          [unit]: Number(length),
        },
      },
      {
        onSuccess: (saved) => {
          void queries.invalidateQueries({ queryKey: ["/api/v1/config-graph"] });
          onClose();
          void navigate({ to: "/sessions/$", params: { _splat: saved.path } });
        },
      },
    );
  return (
    <Stack>
      <Select label="Session type" data={types.map((value) => ({ value, label: typeLabel(value) }))} value={kind}
        onChange={(value) => value && setKind(value)} allowDeselect={false} />
      <TextInput
        label="Name"
        description={layout.data ? `written as ${layout.data.sessions}/${name.trim() || "<name>"}.yaml` : undefined}
        placeholder="vit/small"
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
        data-autofocus
      />
      <TextInput label="Components package" placeholder="my_project.components" value={componentsPackage}
        onChange={(event) => setComponentsPackage(event.currentTarget.value)} />
      <Group grow>
        <TextInput label="Sessions directory" value={sessionsDir} onChange={(event) => setSessionsDir(event.currentTarget.value)} />
        <NumberInput label="Random seed" value={seed} onChange={setSeed} allowDecimal={false} />
      </Group>
      <Input.Wrapper label="Length" description="how long it runs: in iterations, or in epochs of its data" required>
        <Group gap="sm" mt={4} wrap="nowrap" align="flex-end">
          <SegmentedControl size="xs" aria-label="Length in" value={unit} onChange={(value) => setUnit(value as typeof unit)}
            data={[{ value: "max_iterations", label: "by iterations" }, { value: "epochs", label: "by epochs" }]} />
          <NumberInput aria-label={unit === "epochs" ? "Epochs" : "Iterations"} value={length} onChange={setLength} min={1}
            allowDecimal={false} w={140} />
        </Group>
      </Input.Wrapper>
      {create.error && <ErrorPanel error={create.error} title="The session was not written" />}
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={submit} disabled={!ready} loading={create.isPending}>
          Create
        </Button>
      </Group>
    </Stack>
  );
}

export function SessionsWindow() {
  const graph = useDomain("/api/v1/config-graph", {});
  const types = useDomain("/api/v1/session-types", {}, { staleTime: Infinity });
  const [sessionType, setSessionType] = useState("training");
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  if (graph.error) return <ErrorPanel error={graph.error} />;
  const files = graph.data?.files ?? [];
  const counts = countsByType(files);
  const shownTypes = types.data ?? ["training"];
  const folders = sessionFolders(files, sessionType, filter);
  return (
    <Stack gap="sm">
      <Group gap="xs" wrap="nowrap">
        <TextInput size="xs" placeholder="filter by name" aria-label="Filter sessions" value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)} style={{ flex: 1 }} />
        <Button size="xs" variant="light" onClick={() => setCreating(true)}>
          New session
        </Button>
      </Group>
      <Tabs value={sessionType} onChange={(value) => value && setSessionType(value)}>
        <Tabs.List>
          {shownTypes.map((type) => (
            <Tabs.Tab key={type} value={type}>
              {typeLabel(type)} ({counts.get(type) ?? 0})
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs>
      <Stack gap="sm" aria-label="Sessions">
        {graph.data && folders.length === 0 && (
          <Text size="sm" c="dimmed">
            {filter ? "no session matches" : `no ${sessionType} sessions in the repository`}
          </Text>
        )}
        {folders.map(({ folder, sessions }) => (
          <Stack key={folder} gap={2}>
            {folder && (
              <Text size="xs" c="dimmed" ff="monospace">
                {folder}/
              </Text>
            )}
            {sessions.map((session) => (
              <Group key={session.path} gap="xs" wrap="nowrap" justify="space-between">
                <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                  <Tooltip label={session.path} openDelay={500}>
                    <AnchorLink to="/sessions/$" params={{ _splat: session.path }} size="sm" truncate>
                      {nameOf(session.path)}
                    </AnchorLink>
                  </Tooltip>
                  {session.problem && (
                    <Tooltip label={session.problem} multiline w={320}>
                      <Badge size="xs" color="red" variant="light">
                        problem
                      </Badge>
                    </Tooltip>
                  )}
                </Group>
                <AnchorLink to="/mission-files/new" search={{ from: session.path }} size="xs" c="dimmed"
                  aria-label={`New mission from ${session.path}`}>
                  mission
                </AnchorLink>
              </Group>
            ))}
          </Stack>
        ))}
      </Stack>
      <Modal opened={creating} onClose={() => setCreating(false)} title="New session" overlayProps={{ blur: 2 }}>
        <NewSession types={shownTypes} sessionType={sessionType} onClose={() => setCreating(false)} />
      </Modal>
    </Stack>
  );
}
