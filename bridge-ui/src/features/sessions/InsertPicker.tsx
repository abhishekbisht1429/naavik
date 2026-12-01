/** What to insert on the canvas, chosen as a new presentation is in an
 * office suite: sources on the left -- a **new component** (a tab per
 * category: steps, hooks, resources), or a **shared** component file of the
 * session's campaign or of the repository -- a card per choice in the
 * middle, what is chosen on the right, Insert (or a double-click) at the
 * bottom. Search filters every source. Opened from a pin, only what fits it
 * is offered. */

import { Badge, Button, Group, Modal, NavLink, Paper, Radio, ScrollArea, SimpleGrid, Stack, Tabs, Text, TextInput, UnstyledButton } from "@mantine/core";
import { useEffect, useMemo, useState } from "react";

import { useDomain } from "../../api/hooks";
import type { CatalogComponent } from "../configs/catalog";
import { SharedFile } from "../components/SharedFile";
import { type Category, categoryOf } from "./wiring";

const CATEGORIES: [Category, string, string][] = [
  ["step", "Steps", "blue"],
  ["hook", "Hooks", "grape"],
  ["resource", "Resources", "teal"],
];
const COLOUR: Record<Category, string> = { step: "blue", hook: "grape", resource: "teal" };

/** Where a choice comes from: a new component, or a shared file of the campaign or the repository. */
type Source = "project" | "framework" | "campaign" | "repository";

const isCatalog = (source: Source) => source === "project" || source === "framework";

/** The shared files the session may include: its campaign's (when in one) and the repository's. */
export interface SharedFiles {
  campaign?: { name: string; files: string[] };
  repository: string[];
}

/** A shared file's components (instance, registered component), as the bridge reads the file. */
function useSharedComponents(path: string | null) {
  const view = useDomain("/api/v1/configs/{path}", { params: { path: { path: path ?? "" } } }, { enabled: path !== null, staleTime: 30_000 });
  return view.data?.components ?? [];
}

function ComponentCard({ component, chosen, onChoose, onInsert }: {
  component: CatalogComponent; chosen: boolean; onChoose: () => void; onInsert: () => void;
}) {
  const category = categoryOf(component.kind) ?? "resource";
  return (
    <UnstyledButton onClick={onChoose} onDoubleClick={onInsert} aria-label={component.name} aria-pressed={chosen}>
      <Paper withBorder p="xs" h="100%" style={{ borderColor: chosen ? `var(--mantine-color-${COLOUR[category]}-5)` : undefined,
        borderWidth: chosen ? 2 : 1 }}>
        <Text size="sm" ff="monospace" fw={600} style={{ overflowWrap: "anywhere" }}>{component.name}</Text>
        <Text size="xs" c="dimmed" lineClamp={3} mt={4}>{component.summary ?? ""}</Text>
      </Paper>
    </UnstyledButton>
  );
}

function FileCard({ path, chosen, included, onChoose, onInsert }: {
  path: string; chosen: boolean; included: boolean; onChoose: () => void; onInsert: () => void;
}) {
  const components = useSharedComponents(path);
  return (
    <UnstyledButton onClick={onChoose} onDoubleClick={included ? undefined : onInsert} aria-label={path} aria-pressed={chosen}>
      <Paper withBorder p="xs" h="100%" style={{ borderColor: chosen ? "var(--mantine-color-cyan-5)" : undefined, borderWidth: chosen ? 2 : 1,
        opacity: included ? 0.6 : 1 }}>
        <Text size="sm" ff="monospace" fw={600} truncate>{path.split("/").at(-1)}</Text>
        <Text size="xs" c="dimmed" truncate>{path}</Text>
        <Group gap={4} mt={4}>
          {components.map((item) => <Badge key={item.instance} size="xs" variant="light" tt="none">{item.instance}</Badge>)}
          {included && <Badge size="xs" color="gray">included</Badge>}
        </Group>
      </Paper>
    </UnstyledButton>
  );
}

export function InsertPicker({ opened, catalog, only, shared, included, onPick, onPickShared, onClose }: {
  opened: boolean;
  catalog: CatalogComponent[];
  /** Only this category (a pin's): new components of it, shared files defining one. */
  only?: Category;
  /** The shared files the session may include. */
  shared: SharedFiles;
  /** The shared files the session includes (or is about to): shown, not offered again. */
  included: Set<string>;
  onPick: (component: CatalogComponent) => void;
  /** A shared file to include; `instance`, its component a pin is wired to (opened from a pin). */
  onPickShared: (file: string, instance?: string) => void;
  onClose: () => void;
}) {
  const [source, setSource] = useState<Source>("project");
  const [category, setCategory] = useState<Category>(only ?? "step");
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [instance, setInstance] = useState<string | null>(null);
  useEffect(() => {
    if (!opened) return;
    setSource(catalog.some((component) => component.origin === "project" && categoryOf(component.kind) === (only ?? "step"))
      ? "project" : "framework");
    setCategory(only ?? "step");
    setSearch("");
    setChosen(null);
    setInstance(null);
  }, [opened, only]); // eslint-disable-line react-hooks/exhaustive-deps
  const words = search.trim().toLowerCase();
  const matches = (text: string) => !words || text.toLowerCase().includes(words);
  const found = useMemo(() => catalog.filter((component) => !component.deprecated && component.origin === source
    && categoryOf(component.kind) === category && matches(`${component.name} ${component.summary ?? ""}`)),
  [catalog, category, source, words]); // eslint-disable-line react-hooks/exhaustive-deps
  const files = (source === "campaign" ? shared.campaign?.files ?? [] : source === "repository" ? shared.repository : []).filter(matches);
  const byName = useMemo(() => new Map(catalog.map((component) => [component.name, component])), [catalog]);
  // A shared file chosen: its components (the ones of the pin's category, opened from a pin).
  const fileComponents = useSharedComponents(!isCatalog(source) ? chosen : null)
    .filter((item) => !only || categoryOf(byName.get(item.component)?.kind) === only);
  const picked = isCatalog(source) ? catalog.find((component) => component.name === chosen) : undefined;
  const fits = isCatalog(source) ? picked !== undefined
    : chosen !== null && !included.has(chosen) && (!only || (fileComponents.length > 0 && (fileComponents.length === 1 || instance !== null)));
  const insert = () => {
    if (isCatalog(source) && picked) onPick(picked);
    else if (!isCatalog(source) && chosen && fits) onPickShared(chosen, only ? instance ?? fileComponents[0]?.instance : undefined);
  };
  const choose = (next: Source) => {
    setSource(next);
    setChosen(null);
    setInstance(null);
  };
  return (
    <Modal opened={opened} onClose={onClose} size="90%" title={only ? `Insert a ${only}` : "Insert"}>
      <Stack gap="sm">
        <TextInput placeholder="Search by name or what it does" value={search} onChange={(event) => setSearch(event.currentTarget.value)}
          data-autofocus aria-label="Search components" />
        <Group align="stretch" wrap="nowrap" gap="sm" mih="55vh">
          <Stack gap={2} w={220} style={{ flex: "none" }} aria-label="Sources">
            <Text size="xs" fw={700} c="dimmed" tt="uppercase">Components</Text>
            <NavLink label="Project" active={source === "project"} onClick={() => choose("project")} />
            <NavLink label="Framework" active={source === "framework"} onClick={() => choose("framework")} />
            <Text size="xs" fw={700} c="dimmed" tt="uppercase" mt="sm">Shared</Text>
            {shared.campaign && (
              <NavLink label={`In campaign ${shared.campaign.name}`} active={source === "campaign"} onClick={() => choose("campaign")}
                rightSection={<Badge size="xs" variant="light">{shared.campaign.files.length}</Badge>} />
            )}
            <NavLink label="In the repository" active={source === "repository"} onClick={() => choose("repository")}
              rightSection={<Badge size="xs" variant="light">{shared.repository.length}</Badge>} />
          </Stack>
          <Stack gap="xs" style={{ flex: 1, minWidth: 0 }}>
            {isCatalog(source) && (
              <Tabs value={category} onChange={(value) => {
                if (!value) return;
                const next = value as Category;
                setCategory(next);
                if (!catalog.some((item) => item.origin === source && categoryOf(item.kind) === next))
                  setSource(source === "project" ? "framework" : "project");
                setChosen(null);
              }}>
                <Tabs.List>
                  {CATEGORIES.filter(([kind]) => !only || kind === only).map(([kind, title]) => (
                    <Tabs.Tab key={kind} value={kind}>{title}</Tabs.Tab>
                  ))}
                </Tabs.List>
              </Tabs>
            )}
            <ScrollArea.Autosize mah="55vh">
              <SimpleGrid cols={{ base: 2, md: 3, lg: 4 }} spacing="xs" aria-label={isCatalog(source) ? `New ${category}s` : "Shared files"}>
                {isCatalog(source) ? found.map((component) => (
                  <ComponentCard key={component.name} component={component} chosen={chosen === component.name}
                    onChoose={() => setChosen(component.name)} onInsert={() => onPick(component)} />
                )) : files.map((path) => (
                  <FileCard key={path} path={path} chosen={chosen === path} included={included.has(path)}
                    onChoose={() => {
                      setChosen(path);
                      setInstance(null);
                    }}
                    onInsert={() => {
                      setChosen(path);
                      if (!only) onPickShared(path);
                    }} />
                ))}
              </SimpleGrid>
              {(isCatalog(source) ? found.length : files.length) === 0 && (
                <Text size="sm" c="dimmed" mt="sm">{isCatalog(source) ? "nothing matches" : "no shared component files here"}</Text>
              )}
            </ScrollArea.Autosize>
          </Stack>
          <Stack gap="xs" w={320} style={{ flex: "none" }} aria-label="Chosen">
            {picked && (
              <>
                <Text fw={700} ff="monospace">{picked.name}</Text>
                <Group gap={4}>
                  <Badge size="xs" color={COLOUR[categoryOf(picked.kind) ?? "resource"]}>{categoryOf(picked.kind)}</Badge>
                  <Badge size="xs" variant="light">{picked.origin}</Badge>
                </Group>
                {picked.summary && <Text size="sm">{picked.summary}</Text>}
                {picked.dependencies.length > 0 && (
                  <Text size="xs" c="dimmed">needs: {picked.dependencies.map((item) => item.name).join(", ")}</Text>
                )}
              </>
            )}
            {!isCatalog(source) && chosen && (
              <>
                <SharedFile path={chosen} users={[]} catalog={byName} />
                {included.has(chosen) && <Text size="xs" c="dimmed">The session includes it already.</Text>}
                {only && fileComponents.length > 1 && (
                  <Radio.Group label="Wire the pin to" value={instance} onChange={setInstance}>
                    <Stack gap={4} mt={4}>
                      {fileComponents.map((item) => <Radio key={item.instance} value={item.instance} label={item.instance} />)}
                    </Stack>
                  </Radio.Group>
                )}
                {only && fileComponents.length === 0 && <Text size="xs" c="dimmed">It defines no {only}.</Text>}
              </>
            )}
            {!chosen && <Text size="sm" c="dimmed">Choose one to see what it is.</Text>}
          </Stack>
        </Group>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button onClick={insert} disabled={!fits}>Insert</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
