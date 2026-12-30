/** What to insert on the canvas, chosen as a new presentation is in an
 * office suite: sources on the left -- a **new component** (a tab per
 * category: steps, hooks, resources), or a **shared** component file of the
 * session's campaign or of the repository, or a component **imported** from
 * another run's checkpoint (`ImportSource`) -- a card per choice in the
 * middle, what is chosen on the right, Insert (or a double-click) at the
 * bottom. Search filters every source. Opened from a pin, only what fits it
 * is offered. A new component is named before it is inserted: its registered
 * name and a suffix (`InstanceNameField`). A shared file is included whole,
 * or only the components ticked under **Take**. Without shared files (the
 * configuration editor), only new components are offered; without
 * `importing`, nothing is imported. */

import { Badge, Button, Checkbox, Group, Modal, NavLink, Paper, Radio, ScrollArea, SimpleGrid, Stack, Tabs, Text, TextInput, Tooltip, UnstyledButton } from "@mantine/core";
import { CATEGORIES, CATEGORY_COLOURS } from "../../ui/theme";
import { type Origin, useOriginNames } from "../components/origins";
import { useEffect, useMemo, useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain } from "../../api/hooks";
import type { CatalogComponent, OptionalComponent } from "../configs/catalog";
import { freeInstanceName, freeSuffix, InstanceNameField, instanceName, instanceNameProblem } from "../configs/InstanceName";
import type { SessionComponent } from "../configs/session";
import { SharedFile } from "../components/SharedFile";
import { ChoiceCard } from "./ChoiceCard";
import { ImportCards, ImportChosen, type Importing, importReady, NO_IMPORT, useOffered } from "./ImportSource";
import type { NewImport } from "./imports";
import { type Category, categoryOf } from "./wiring";

const COLOUR: Record<Category, string> = CATEGORY_COLOURS;

/** Where a choice comes from: a new component, a shared file of the campaign or the repository, or another run's checkpoint. */
type Source = "project" | "framework" | "campaign" | "repository" | "checkpoint";

const isCatalog = (source: Source) => source === "project" || source === "framework";
const isShared = (source: Source) => source === "campaign" || source === "repository";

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

/** An optional built-in the repository's environment cannot import: shown, not offered, saying what to install. */
function UnavailableCard({ component }: { component: OptionalComponent }) {
  return (
    <Tooltip label={component.unavailable} multiline w={320} withArrow>
      <Paper withBorder p="xs" h="100%" aria-label={`${component.name} (needs naavik[${component.extra}])`} aria-disabled
        style={{ opacity: 0.55, borderStyle: "dashed" }}>
        <Group gap={6} justify="space-between" wrap="nowrap" align="flex-start">
          <Text size="sm" ff="monospace" fw={600} style={{ overflowWrap: "anywhere" }}>{component.name}</Text>
          <Badge size="xs" variant="outline" color="gray" tt="none">needs naavik[{component.extra}]</Badge>
        </Group>
        <Text size="xs" c="dimmed" lineClamp={3} mt={4}>{component.summary}</Text>
      </Paper>
    </Tooltip>
  );
}

function FileCard({ path, chosen, included, onChoose, onInsert }: {
  path: string; chosen: boolean; included: boolean; onChoose: () => void; onInsert: () => void;
}) {
  const components = useSharedComponents(path);
  return (
    <UnstyledButton onClick={onChoose} onDoubleClick={included ? undefined : onInsert} aria-label={path} aria-pressed={chosen}>
      <Paper withBorder p="xs" h="100%" style={{ borderColor: chosen ? "var(--neon-contrast, var(--mantine-color-cyan-5))" : undefined, borderWidth: chosen ? 2 : 1,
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

/** Asked of no session: nothing is imported. */
const NO_QUERY = { components_package: null };

/** What `InsertChooser` takes: what may be chosen, and what is done with it. */
export interface InsertChoices {
  catalog: CatalogComponent[];
  /** Optional built-ins the repository's environment cannot import: shown greyed with their extra. */
  unavailable?: OptionalComponent[];
  /** The project's components registered only for the other session type: told under the project's. */
  elsewhere?: { sessionType: string; names: string[] } | null;
  /** The session's components: their names are taken. */
  components: SessionComponent[];
  /** Only this category (a pin's): new components of it, shared files defining one. */
  only?: Category;
  /** The shared files the session may include; none: new components only. */
  shared?: SharedFiles;
  /** The shared files the session includes (or is about to): shown, not offered again. */
  included?: Set<string>;
  /** A new `component`, under the instance name chosen for it. */
  onPick: (component: CatalogComponent, instance: string) => void;
  /** A shared file to include; `instance`, its component a pin is wired to (opened from a pin);
   * `components`, only those of its components (none given: all of it). */
  onPickShared?: (file: string, instance?: string, components?: string[]) => void;
  /** What a component imported from a checkpoint is imported into; none: importing is not offered. */
  importing?: Importing;
  /** Components to import from a checkpoint (one, when a pin's category is asked for: it is wired to it). */
  onImport?: (added: NewImport) => void;
  /** Where a new instance goes in the session, in words. */
  placement?: (component: CatalogComponent, instance: string) => string;
  onClose: () => void;
}

/** The insert dialog: `InsertChooser` in a modal. */
export function InsertPicker({ opened, ...choices }: InsertChoices & { opened: boolean }) {
  return (
    <Modal opened={opened} onClose={choices.onClose} size="90%" title={choices.only ? `Insert a ${choices.only}` : "Insert"}>
      <InsertChooser {...choices} opened={opened} />
    </Modal>
  );
}

/** The choosing itself, in any dialog: `pickLabel` names its last button (Insert, or Next where
 * more is asked after it); `opened` going true starts afresh. */
export function InsertChooser({ catalog, unavailable = [], elsewhere = null, components, only, shared, included = new Set(), onPick, onPickShared = () => {},
  importing, onImport = () => {}, placement, onClose, opened = true, pickLabel = "Insert" }: InsertChoices & { opened?: boolean; pickLabel?: string }) {
  const origins = useOriginNames();
  const [source, setSource] = useState<Source>("project");
  const [category, setCategory] = useState<Category>(only ?? "step");
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [instance, setInstance] = useState<string | null>(null);
  // The components of the chosen shared file to take (null: all of them).
  const [taking, setTaking] = useState<string[] | null>(null);
  // The new component's instance suffix (after its fixed registered name).
  const [suffix, setSuffix] = useState("");
  const [toImport, setToImport] = useState(NO_IMPORT);
  useEffect(() => {
    if (!opened) return;
    // A pin's category, else the first one the catalog has.
    const first = only ?? CATEGORIES.map(([kind]) => kind)
      .find((kind) => catalog.some((component) => !component.deprecated && categoryOf(component.kind) === kind)) ?? "step";
    setSource(catalog.some((component) => component.origin === "project" && categoryOf(component.kind) === first)
      ? "project" : "framework");
    setCategory(first);
    setSearch("");
    setChosen(null);
    setInstance(null);
    setTaking(null);
    setSuffix("");
    setToImport(NO_IMPORT);
  }, [opened, only]); // eslint-disable-line react-hooks/exhaustive-deps
  const words = search.trim().toLowerCase();
  const matches = (text: string) => !words || text.toLowerCase().includes(words);
  const found = useMemo(() => catalog.filter((component) => !component.deprecated && component.origin === source
    && categoryOf(component.kind) === category && matches(`${component.name} ${component.summary ?? ""}`)),
  [catalog, category, source, words]); // eslint-disable-line react-hooks/exhaustive-deps
  const notInstalled = source === "framework" ? unavailable.filter((component) => categoryOf(component.kind) === category
    && matches(`${component.name} ${component.summary}`)) : [];
  const files = (source === "campaign" ? shared?.campaign?.files ?? [] : source === "repository" ? shared?.repository ?? [] : [])
    .filter(matches);
  const byName = useMemo(() => new Map(catalog.map((component) => [component.name, component])), [catalog]);
  // A shared file chosen: its components (the ones of the pin's category, opened from a pin).
  const fileComponents = useSharedComponents(isShared(source) ? chosen : null)
    .filter((item) => !only || categoryOf(byName.get(item.component)?.kind) === only);
  const summaryOf = (component: string) => byName.get(component)?.summary;
  const offered = useOffered(source === "checkpoint" ? toImport.checkpoint : "", importing?.query ?? NO_QUERY, catalog);
  const picked = isCatalog(source) ? catalog.find((component) => component.name === chosen) : undefined;
  // Some of the file's components ticked (not all): only they are taken.
  const takingSome = !only && taking !== null && taking.length < fileComponents.length;
  const fits = source === "checkpoint" ? importing !== undefined && importReady(toImport, importing)
    : isCatalog(source) ? picked !== undefined && instanceNameProblem(picked.name, suffix, components) === null
    : chosen !== null && !included.has(chosen) && (!only || (fileComponents.length > 0 && (fileComponents.length === 1 || instance !== null)))
      && (taking === null || taking.length > 0);
  const insert = () => {
    if (source === "checkpoint" && fits) onImport({ ...toImport, checkpoint: toImport.checkpoint.trim() });
    else if (isCatalog(source) && picked && fits) onPick(picked, instanceName(picked.name, suffix));
    else if (isShared(source) && chosen && fits)
      onPickShared(chosen, only ? instance ?? fileComponents[0]?.instance : undefined,
        takingSome ? fileComponents.map((item) => item.instance).filter((name) => taking!.includes(name)) : undefined);
  };
  const choose = (next: Source) => {
    setSource(next);
    setChosen(null);
    setInstance(null);
    setTaking(null);
  };
  return (
    <Stack gap="sm">
      <TextInput placeholder="Search by name or what it does" value={search} onChange={(event) => setSearch(event.currentTarget.value)}
        data-autofocus aria-label="Search components" />
      <Group align="stretch" wrap="nowrap" gap="sm" mih="55vh">
        <Stack gap={2} w={220} style={{ flex: "none" }} aria-label="Sources">
          <Text size="xs" fw={700} c="dimmed" tt="uppercase">Components</Text>
          <NavLink label={origins.project} active={source === "project"} onClick={() => choose("project")} />
          <NavLink label={origins.framework} active={source === "framework"} onClick={() => choose("framework")} />
          {shared && <Text size="xs" fw={700} c="dimmed" tt="uppercase" mt="sm">Shared</Text>}
          {shared?.campaign && (
            <NavLink label={`In campaign ${shared.campaign.name}`} active={source === "campaign"} onClick={() => choose("campaign")}
              rightSection={<Badge size="xs" variant="light">{shared.campaign.files.length}</Badge>} />
          )}
          {shared && (
            <NavLink label="Global components" active={source === "repository"} onClick={() => choose("repository")}
              rightSection={<Badge size="xs" variant="light">{shared.repository.length}</Badge>} />
          )}
          {importing && (!only || only === "resource") && (
            <>
              <Text size="xs" fw={700} c="dimmed" tt="uppercase" mt="sm">Import</Text>
              <NavLink label="From a checkpoint" active={source === "checkpoint"} onClick={() => choose("checkpoint")} />
            </>
          )}
        </Stack>
        <Stack gap="xs" style={{ flex: 1, minWidth: 0 }}>
          {isCatalog(source) && (
            <Tabs value={category} onChange={(value) => {
              if (!value) return;
              const next = value as Category;
              // The source stays as chosen: an empty category says so.
              setCategory(next);
              setChosen(null);
            }}>
              <Tabs.List>
                {CATEGORIES.filter(([kind]) => !only || kind === only).map(([kind, title]) => (
                  <Tabs.Tab key={kind} value={kind}>{title}</Tabs.Tab>
                ))}
              </Tabs.List>
            </Tabs>
          )}
          {source === "checkpoint" && importing && (
            <ImportCards choice={toImport} onChoice={setToImport} importing={importing} offered={offered} matches={matches} summaryOf={summaryOf}
              single={only !== undefined} />
          )}
          {source !== "checkpoint" && <ScrollArea.Autosize mah="55vh">
            <SimpleGrid cols={{ base: 2, md: 3, lg: 4 }} spacing="xs" aria-label={isCatalog(source) ? `New ${category}s` : "Shared files"}>
              {isCatalog(source) ? found.map((component) => (
                <ChoiceCard key={component.name} label={component.name} name={component.name} summary={component.summary}
                  category={categoryOf(component.kind) ?? "resource"} chosen={chosen === component.name}
                  onClick={() => {
                    setChosen(component.name);
                    setSuffix(freeSuffix(component.name, components));
                  }}
                  onDoubleClick={() => onPick(component, freeInstanceName(component.name, components))} />
              )).concat(notInstalled.map((component) => <UnavailableCard key={`unavailable-${component.name}`} component={component} />))
                : files.map((path) => (
                <FileCard key={path} path={path} chosen={chosen === path} included={included.has(path)}
                  onChoose={() => {
                    setChosen(path);
                    setInstance(null);
                    setTaking(null);
                  }}
                  onInsert={() => {
                    setChosen(path);
                    if (!only) onPickShared(path);
                  }} />
              ))}
            </SimpleGrid>
            {source === "project" && elsewhere && (
              <Text size="xs" c="dimmed" mt="sm" aria-label="Components of the other session type">
                {elsewhere.names.length === 1 ? "1 project component is" : `${elsewhere.names.length} project components are`}{" "}
                for {elsewhere.sessionType} sessions only, so not offered here: {elsewhere.names.join(", ")}
              </Text>
            )}
            {(isCatalog(source) ? found.length + notInstalled.length : files.length) === 0 && (
              <Text size="sm" c="dimmed" mt="sm">{!isCatalog(source) ? "no shared component files here"
                : words ? "nothing matches" : `${origins[source as Origin]} has no ${category}s`}</Text>
            )}
          </ScrollArea.Autosize>}
        </Stack>
        <Stack gap="xs" w={320} style={{ flex: "none" }} aria-label="Chosen">
          {picked && (
            <>
              <Text fw={700} ff="monospace">{picked.name}</Text>
              <Group gap={4}>
                <Badge size="xs" color={COLOUR[categoryOf(picked.kind) ?? "resource"]}>{categoryOf(picked.kind)}</Badge>
                <Badge size="xs" variant="light" tt="none">{origins[picked.origin as Origin] ?? picked.origin}</Badge>
              </Group>
              {picked.summary && <Text size="sm">{picked.summary}</Text>}
              {picked.dependencies.length > 0 && (
                <Text size="xs" c="dimmed">needs: {picked.dependencies.map((item) => item.name).join(", ")}</Text>
              )}
              <InstanceNameField component={picked.name} suffix={suffix} onSuffix={setSuffix} components={components} />
              {placement && <Text size="xs" c="dimmed">{placement(picked, instanceName(picked.name, suffix))}</Text>}
            </>
          )}
          {source === "checkpoint" && importing && (
            <ImportChosen choice={toImport} onChoice={setToImport} importing={importing} offered={offered} summaryOf={summaryOf} />
          )}
          {isShared(source) && chosen && (
            <>
              <SharedFile path={chosen} users={[]} catalog={byName} />
              {included.has(chosen) && <Text size="xs" c="dimmed">The session includes it already.</Text>}
              {!only && !included.has(chosen) && fileComponents.length > 1 && (
                <Checkbox.Group label="Take" description="All: the whole file. Some: only those components."
                  value={taking ?? fileComponents.map((item) => item.instance)} onChange={setTaking}>
                  <Stack gap={4} mt={4}>
                    {fileComponents.map((item) => <Checkbox key={item.instance} value={item.instance} label={item.instance} />)}
                  </Stack>
                </Checkbox.Group>
              )}
              {taking !== null && taking.length === 0 && <Text size="xs" c="dimmed">Tick a component to take.</Text>}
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
          {(source === "checkpoint" ? toImport.components.length === 0 : chosen === null) && <Text size="sm" c="dimmed">Choose one to see what it is.</Text>}
        </Stack>
      </Group>
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>Cancel</Button>
        <Button leftSection={pickLabel === "Insert" ? <ActionGlyph action="insert" /> : undefined} onClick={insert} disabled={!fits}>{pickLabel}</Button>
      </Group>
    </Stack>
  );
}
