/** Components: every component class (by category, the project's apart from the framework's), the
 * configured components by scope (the global components, a campaign's, or one session's, each with
 * its level and the file it is in), and New component: a component class's values, filled in a
 * form, saved as a shared component file. */

import { Badge, Button, Code, Divider, Group, Modal, ScrollArea, SegmentedControl, Select, Stack, Switch, Table, Tabs, Text, TextInput, Title } from "@mantine/core";
import { ActionGlyph } from "../../ui/actionIcons";
import { CATEGORIES, CATEGORY_COLOURS } from "../../ui/theme";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useDomain, useDomainChange } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink, ButtonLink } from "../../ui/links";
import { usedBy } from "../campaigns/campaigns";
import { SharedComponents } from "../campaigns/CampaignsPage";
import type { CatalogComponent } from "../configs/catalog";
import { useOriginNames } from "./origins";
import { originFiles } from "../sessions/canvas";
import { ComponentCard } from "../sessions/InsertPicker";
import { FILE_QUERIES } from "../sessions/SessionList";
import { type Category, categoryOf } from "../sessions/wiring";
import { useComponentsPackage, useProjectCatalog } from "./projectCatalog";
import { fieldsOf, type SchemaField, valuesOf } from "./schemaForm";

const SECTIONS = CATEGORIES;

function CatalogList({ components }: { components: Map<string, CatalogComponent> }) {
  const origins = useOriginNames();
  const all = [...components.values()].filter((component) => !component.deprecated);
  return (
    <Stack gap="md">
      {SECTIONS.map(([category, title, colour]) => {
        const inSection = all.filter((component) => categoryOf(component.kind) === category);
        return (
          <Stack key={category} gap={4}>
            <Group gap={6}>
              <Badge color={colour} variant="filled" size="sm">{title}</Badge>
              <Text size="xs" c="dimmed">{inSection.length}</Text>
            </Group>
            {(["project", "framework"] as const).map((origin) => {
              const ofOrigin = inSection.filter((component) => component.origin === origin);
              return (
                <Stack key={origin} gap={2} pl="sm" aria-label={`${title}: ${origins[origin]} components`}>
                  <Divider label={`${origins[origin]} components`} labelPosition="left" />
                  {ofOrigin.length === 0 && <Text size="xs" c="dimmed">none</Text>}
                  {ofOrigin.map((component) => (
                    <Group key={component.name} gap="xs" wrap="nowrap" align="baseline">
                      <Text size="sm" ff="monospace" fw={600} style={{ whiteSpace: "nowrap" }}>{component.name}</Text>
                      <Text size="xs" c="dimmed" style={{ flex: 1 }}>{component.summary}</Text>
                      {component.dependencies.map((dependency) => (
                        <Badge key={dependency.name} size="xs" variant="outline" title={dependency.description ?? undefined}>
                          needs {dependency.name}
                        </Badge>
                      ))}
                    </Group>
                  ))}
                </Stack>
              );
            })}
          </Stack>
        );
      })}
    </Stack>
  );
}

/** One session's components: each with its level (this session, shared in
 * its campaign, global, from another file) and its file;
 * the framework defaults it activates, not written. */
function SessionComponents({ session, campaignShared, repositoryShared, catalog }: {
  session: string;
  campaignShared: Set<string>;
  repositoryShared: Set<string>;
  catalog: Map<string, CatalogComponent>;
}) {
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path: session } } });
  const graph = useDomain("/api/v1/sessions/{path}/execution-graph", { params: { path: { path: session } } });
  if (view.error) return <ErrorPanel error={view.error} />;
  if (!view.data) return null;
  const written = new Set(view.data.components.map((item) => item.instance));
  const imported = new Set(graph.data?.imported?.map((item) => item.instance));
  const levelOf = (file: string | undefined) =>
    !file || file === session ? "this session"
      : campaignShared.has(file) ? "shared in campaign"
        : repositoryShared.has(file) ? "global" : "included";
  const rows = [
    ...view.data.components.map((item) => {
      const file = [...originFiles(view.data!.session, item.path)].find((origin) => origin !== session) ?? session;
      return { instance: item.instance, component: item.component, level: levelOf(file), file };
    }),
    ...(graph.data?.nodes ?? []).filter((node) => !written.has(node.name))
      .map((node) => ({ instance: node.name, component: node.component, level: imported.has(node.name) ? "checkpoint import" : "framework default", file: null })),
  ];
  return (
    <Table aria-label="The session's components" verticalSpacing={4}>
      <Table.Thead>
        <Table.Tr><Table.Th>Component</Table.Th><Table.Th>Category</Table.Th><Table.Th>Level</Table.Th><Table.Th>File</Table.Th><Table.Th /></Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((row) => (
          <Table.Tr key={row.instance}>
            <Table.Td>
              <Text size="sm" ff="monospace">{row.instance}</Text>
              {row.component !== row.instance && <Text size="xs" c="dimmed" ff="monospace">{row.component}</Text>}
            </Table.Td>
            <Table.Td><Text size="xs">{categoryOf(catalog.get(row.component)?.kind) ?? ""}</Text></Table.Td>
            <Table.Td><Badge size="xs" variant="light" color={row.level === "this session" ? "blue" : row.level === "framework default" ? "gray" : "violet"}>{row.level}</Badge></Table.Td>
            <Table.Td>
              {row.file && <AnchorLink to="/configs/$" params={{ _splat: row.file }} size="xs" ff="monospace">{row.file}</AnchorLink>}
            </Table.Td>
            <Table.Td>
              <ButtonLink to="/sessions/$" params={{ _splat: session }} search={{ focus: row.instance }}
                size="compact-xs" variant="light">Open in canvas</ButtonLink>
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

const REPOSITORY = "";
/** `NewComponent`'s level of a global component (the repository's shared-components/). */
export const GLOBAL = REPOSITORY;

/** The configured components of a scope: the repository's shared ones, a campaign's, or one session's. */
function Configured({ catalog }: { catalog: Map<string, CatalogComponent> }) {
  const campaigns = useDomain("/api/v1/campaigns", {});
  const outside = useDomain("/api/v1/outside-campaigns", {});
  const graph = useDomain("/api/v1/config-graph", {});
  const [campaign, setCampaign] = useState<string>(REPOSITORY);
  const [session, setSession] = useState<string | null>(null);
  const chosen = campaigns.data?.find((item) => item.name === campaign);
  const files = graph.data?.files ?? [];
  const references = graph.data?.references ?? [];
  const repositoryShared = outside.data?.shared_components ?? [];
  return (
    <Stack gap="sm">
      <Group gap="sm" align="end">
        <Select label="Where" w={260} allowDeselect={false} value={campaign}
          data={[{ value: REPOSITORY, label: "Every campaign (the repository's)" },
            ...(campaigns.data ?? []).map((item) => ({ value: item.name, label: `Campaign ${item.name}` }))]}
          onChange={(value) => {
            setCampaign(value ?? REPOSITORY);
            setSession(null);
          }} />
        {chosen && (
          <Select label="Session" w={360} clearable searchable placeholder="the campaign's shared components" value={session}
            data={chosen.sessions} onChange={setSession} />
        )}
      </Group>
      {chosen && session ? (
        <SessionComponents session={session} catalog={catalog} campaignShared={new Set(chosen.shared_components)}
          repositoryShared={new Set(repositoryShared)} />
      ) : (
        <Stack gap={6} aria-label="Shared components">
          {(chosen ? chosen.shared_components : repositoryShared).length === 0 && (
            <Text size="sm" c="dimmed">no shared components here yet: New component makes one</Text>
          )}
          <SharedComponents paths={chosen ? chosen.shared_components : repositoryShared} users={(path) => usedBy(files, references, path)} />
        </Stack>
      )}
    </Stack>
  );
}

function FieldInput({ field, value, onChange }: { field: SchemaField; value: string | boolean | undefined; onChange: (value: string | boolean) => void }) {
  const label = `${field.name}${field.required ? " *" : ""}`;
  const description = [field.description, field.default !== null ? `default: ${field.default}` : null].filter(Boolean).join(" · ");
  if (field.type === "boolean")
    return <Switch label={label} description={description} checked={Boolean(value ?? field.default === "true")} onChange={(event) => onChange(event.currentTarget.checked)} />;
  if (field.type === "choice")
    return <Select label={label} description={description} data={field.choices} value={(value as string) || null} clearable onChange={(next) => onChange(next ?? "")} />;
  return (
    <TextInput label={label} description={description || (field.type === "yaml" ? "YAML (a list or mapping)" : undefined)}
      placeholder={field.default ?? undefined} value={(value as string) ?? ""} onChange={(event) => onChange(event.currentTarget.value)}
      ff={field.type === "yaml" ? "monospace" : undefined} />
  );
}

/** A new shared component, in two steps: its component class, chosen from them all (by category,
 * searched, as cards), then its name, where it is shared (`level`: a campaign's name, or `GLOBAL`,
 * preset when given; made from a campaign (`campaign`), in that campaign or globally, else in any
 * campaign or globally), its file's name, and its values. */
export function NewComponent({ catalog, onClose, level: preset = REPOSITORY, campaign }: {
  catalog: Map<string, CatalogComponent>; onClose: () => void; level?: string; campaign?: string;
}) {
  const [name, setName] = useState<string | null>(null);
  const [filling, setFilling] = useState(false);
  const component = name ? catalog.get(name) : undefined;
  if (filling && component)
    return <NewComponentValues component={component} preset={preset} campaign={campaign} onBack={() => setFilling(false)} onClose={onClose} />;
  return <ComponentClassChooser catalog={catalog} chosen={name} onChoose={setName}
    onNext={(next) => { setName(next); setFilling(true); }} onClose={onClose} />;
}

type ClassCategory = Category | "all";

/** The component classes as cards, by category (vertical tabs, each with how many), searched by
 * name or what it does; the project's first. */
function ComponentClassChooser({ catalog, chosen, onChoose, onNext, onClose }: {
  catalog: Map<string, CatalogComponent>; chosen: string | null; onChoose: (name: string) => void;
  onNext: (name: string) => void; onClose: () => void;
}) {
  const origins = useOriginNames();
  const [category, setCategory] = useState<ClassCategory>("all");
  const [search, setSearch] = useState("");
  const usable = [...catalog.values()].filter((item) => !item.deprecated)
    .sort((a, b) => Number(b.origin === "project") - Number(a.origin === "project") || a.name.localeCompare(b.name));
  const needle = search.trim().toLowerCase();
  const found = usable.filter((item) => (category === "all" || categoryOf(item.kind) === category)
    && (!needle || item.name.toLowerCase().includes(needle) || (item.summary ?? "").toLowerCase().includes(needle)));
  const count = (wanted: ClassCategory) => usable.filter((item) => wanted === "all" || categoryOf(item.kind) === wanted).length;
  const tabs: [ClassCategory, string][] = [["all", "All"], ...CATEGORIES.map(([kind, title]) => [kind, title] as [ClassCategory, string])];
  return (
    <Stack gap="sm">
      <TextInput placeholder="Search component classes by name or what they do" value={search} data-autofocus
        aria-label="Search component classes" onChange={(event) => setSearch(event.currentTarget.value)} />
      <Group align="stretch" wrap="nowrap" gap="md" mih="50vh">
        <Tabs orientation="vertical" variant="pills" value={category} onChange={(value) => value && setCategory(value as ClassCategory)}>
          <Tabs.List miw={160} aria-label="Categories">
            {tabs.map(([kind, title]) => (
              <Tabs.Tab key={kind} value={kind} rightSection={<Badge size="xs" variant="default">{count(kind)}</Badge>}>{title}</Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs>
        <ScrollArea.Autosize mah="55vh" style={{ flex: 1, minWidth: 0 }}>
          <div aria-label="Component classes" style={{ display: "grid", gap: "var(--mantine-spacing-xs)",
            gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))" }}>
            {found.map((item) => (
              <ComponentCard key={item.name} component={item} chosen={chosen === item.name}
                onChoose={() => onChoose(item.name)} onInsert={() => onNext(item.name)}
                badge={item.origin === "project" ? <Badge size="xs" variant="light" tt="none">{origins.project}</Badge> : undefined} />
            ))}
          </div>
          {found.length === 0 && <Text size="sm" c="dimmed" mt="sm">No component class matches</Text>}
        </ScrollArea.Autosize>
      </Group>
      <Group justify="space-between">
        <Text size="sm" c="dimmed">{chosen ? <>Chosen: <Code>{chosen}</Code></> : "Choose a component class (double click to go on)"}</Text>
        <Group gap="xs">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button disabled={!chosen} onClick={() => chosen && onNext(chosen)}>Next</Button>
        </Group>
      </Group>
    </Stack>
  );
}

/** A chosen component class's new shared component: its name, level, file and values. */
function NewComponentValues({ component, preset, campaign, onBack, onClose }: {
  component: CatalogComponent; preset: string; campaign?: string; onBack: () => void; onClose: () => void;
}) {
  const campaigns = useDomain("/api/v1/campaigns", {});
  const save = useDomainChange("/api/v1/shared-components");
  const queries = useQueryClient();
  const [componentsPackage] = useComponentsPackage();
  const [entry, setEntry] = useState(component.name);
  const [level, setLevel] = useState<string>(preset);
  const [fragment, setFragment] = useState("");
  const [inputs, setInputs] = useState<Record<string, string | boolean>>({});
  const [saved, setSaved] = useState<string | null>(null);
  const fields = fieldsOf(component.config_schema as never);
  const { values, problems } = valuesOf(fields, inputs);
  const category = categoryOf(component.kind);
  return (
    <Stack>
      <Button variant="subtle" size="compact-sm" w="fit-content" leftSection={<ActionGlyph action="back" size={14} />} onClick={onBack}>
        Component classes
      </Button>
      <Stack gap={4}>
        <Group gap="xs">
          <Text fw={700} ff="monospace" aria-label="Component class">{component.name}</Text>
          {category && <Badge size="xs" color={CATEGORY_COLOURS[category]}>{category}</Badge>}
        </Group>
        {component.summary && <Text size="sm" c="dimmed">{component.summary}</Text>}
      </Stack>
      <Group grow align="start">
        <TextInput label="Name" description="its entry: the class's name, or name#instance" value={entry} onChange={(event) => setEntry(event.currentTarget.value)} />
        {campaign ? (
          <Stack gap={4}>
            <Text size="sm" fw={500} id="new-component-shared">Shared</Text>
            <SegmentedControl aria-labelledby="new-component-shared" value={level} onChange={setLevel}
              data={[{ value: campaign, label: "This campaign" }, { value: REPOSITORY, label: "Global" }]} />
          </Stack>
        ) : (
          <Select label="Shared" allowDeselect={false} value={level}
            data={[{ value: REPOSITORY, label: "global (every campaign)" },
              ...(campaigns.data ?? []).map((item) => ({ value: item.name, label: `in campaign ${item.name}` }))]}
            onChange={(next) => setLevel(next ?? REPOSITORY)} />
        )}
        <TextInput label="File" description="in shared-components/ (default: its name)" placeholder={`${entry.replace("#", "-")}.yaml`}
          value={fragment} onChange={(event) => setFragment(event.currentTarget.value)} />
      </Group>
      <Stack gap="xs" aria-label="Its values">
        {fields.length === 0 && <Text size="sm" c="dimmed">It takes no values</Text>}
        {fields.map((field) => (
          <FieldInput key={field.name} field={field} value={inputs[field.name]} onChange={(value) => setInputs((all) => ({ ...all, [field.name]: value }))} />
        ))}
      </Stack>
      {problems.length > 0 && <Text size="xs" c="orange">{problems.join("; ")}</Text>}
      {save.error && <ErrorPanel error={save.error} />}
      {saved && (
        <Group gap="xs">
          <Text size="sm" c="green">Saved to {saved}</Text>
          <AnchorLink to="/component-files/$" params={{ _splat: saved }} size="sm" onClick={onClose}>Open its canvas</AnchorLink>
        </Group>
      )}
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>Close</Button>
        <Button disabled={!entry.trim() || problems.length > 0} loading={save.isPending}
          onClick={() => save.mutate({
            entry: entry.trim(), values, campaign: level || null, fragment: fragment.trim() || null,
            components_package: componentsPackage.trim() || null,
          }, {
            onSuccess: (written) => {
              setSaved(written.path);
              for (const key of FILE_QUERIES) void queries.invalidateQueries({ queryKey: [key] });
            },
          })} leftSection={<ActionGlyph action="save" />}>
          Save
        </Button>
      </Group>
    </Stack>
  );
}

export function ComponentsPage() {
  const [componentsPackage, setComponentsPackage] = useComponentsPackage();
  const [typed, setTyped] = useState(componentsPackage);
  const { components, error } = useProjectCatalog(componentsPackage);
  const [creating, setCreating] = useState(false);
  return (
    <Stack>
      <Group justify="space-between" align="end">
        <Title order={3}>Components</Title>
        <Group gap="sm" align="end">
          <TextInput size="xs" w={280} label="Project components package" placeholder="as a session's components_package"
            value={typed} onChange={(event) => setTyped(event.currentTarget.value)}
            onBlur={() => setComponentsPackage(typed)} onKeyDown={(event) => event.key === "Enter" && setComponentsPackage(typed)} />
          <Button size="xs" leftSection={<ActionGlyph action="insert" />} onClick={() => setCreating(true)}>
            New shared component
          </Button>
        </Group>
      </Group>
      {error && <ErrorPanel error={error} title="Could not read the component catalog" />}
      <Tabs defaultValue="configured" keepMounted={false}>
        <Tabs.List>
          <Tabs.Tab value="configured">Configured</Tabs.Tab>
          <Tabs.Tab value="catalog">Component classes</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="configured" pt="sm">
          <Configured catalog={components} />
        </Tabs.Panel>
        <Tabs.Panel value="catalog" pt="sm">
          <CatalogList components={components} />
        </Tabs.Panel>
      </Tabs>
      <Modal opened={creating} onClose={() => setCreating(false)} title="New shared component" size="80%">
        <NewComponent catalog={components} onClose={() => setCreating(false)} />
      </Modal>
    </Stack>
  );
}
