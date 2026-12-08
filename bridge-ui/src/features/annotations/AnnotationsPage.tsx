/** Every starred, tagged or noted mission, experiment and run on this
 * machine, filtered by the bridge (starred, a tag), each linking to its
 * own page. The filters are kept in the page's address. */

import { Checkbox, Code, Group, Select, Stack, Text, Title } from "@mantine/core";

import { useDomain } from "../../api/hooks";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { ago } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { type Annotated, useAnnotations } from "./annotations";
import { StarToggle, TagBadges } from "./Annotations";

export interface AnnotationFilters {
  starred?: boolean;
  tag?: string;
}

/** The filters an address's search holds; anything else is dropped. */
export function annotationFilters(search: Record<string, unknown>): AnnotationFilters {
  const filters: AnnotationFilters = {};
  if (search.starred === true || search.starred === "1" || search.starred === 1) filters.starred = true;
  if (typeof search.tag === "string" && search.tag.trim()) filters.tag = search.tag.trim();
  return filters;
}

function TargetLink({ item }: { item: Annotated }) {
  const { mission, experiment, run } = item.target;
  if (run) {
    return (
      <AnchorLink to="/runs/$run" params={{ run }} ff="monospace" size="sm">
        {run}
      </AnchorLink>
    );
  }
  if (mission && experiment) {
    return (
      <AnchorLink to="/launches/$launch/experiments/$" params={{ launch: mission, _splat: experiment }} ff="monospace" size="sm">
        {mission} {experiment}
      </AnchorLink>
    );
  }
  return (
    <AnchorLink to="/launches/$launch" params={{ launch: mission ?? "" }} ff="monospace" size="sm">
      {mission}
    </AnchorLink>
  );
}

function targetOf(item: Annotated) {
  const { mission, experiment, run } = item.target;
  return run ? { run } : experiment ? { mission: mission ?? "", experiment } : { mission: mission ?? "" };
}

const column = columnsOf<Annotated>();
const columns = [
  column.display({ id: "star", header: "", cell: (cell) => <StarToggle target={targetOf(cell.row.original)} /> }),
  column.accessor((item) => [item.target.mission, item.target.experiment, item.target.run].join(" "), {
    id: "target",
    header: "Mission, experiment or run",
    cell: (cell) => <TargetLink item={cell.row.original} />,
  }),
  column.display({ id: "tags", header: "Tags", cell: (cell) => <TagBadges target={targetOf(cell.row.original)} /> }),
  column.accessor((item) => item.note ?? "", { id: "note", header: "Note", enableSorting: false }),
  column.accessor("changed", { header: "Changed", sortFn: "datetime", cell: (cell) => <Text size="sm">{ago(cell.getValue())}</Text> }),
];

export function AnnotationsPage({ filters, onFilters }: { filters: AnnotationFilters; onFilters: (next: AnnotationFilters) => void }) {
  const listed = useDomain("/api/v1/annotations", { params: { query: filters } });
  const tags = [...new Set([...useAnnotations().values()].flatMap((item) => item.tags))].sort();
  return (
    <Stack>
      <Title order={3}>Starred & tagged</Title>
      <Group align="end">
        <Checkbox
          label="Only starred"
          checked={!!filters.starred}
          onChange={(event) => onFilters({ ...filters, starred: event.currentTarget.checked || undefined })}
        />
        <Select
          label="Tagged"
          placeholder="any tag"
          clearable
          searchable
          data={tags}
          value={filters.tag ?? null}
          onChange={(tag) => onFilters({ ...filters, tag: tag ?? undefined })}
          w={200}
        />
      </Group>
      <Loading query={listed}>
        {(data) => (
          <DataTable
            rows={data.items}
            columns={columns}
            rowKey={(item) => JSON.stringify(item.target)}
            label="Annotated"
            empty={
              <Text size="sm" c="dimmed">
                nothing yet: star a mission, an experiment or a run on its page, or <Code>naavik annotate</Code>
              </Text>
            }
          />
        )}
      </Loading>
    </Stack>
  );
}
