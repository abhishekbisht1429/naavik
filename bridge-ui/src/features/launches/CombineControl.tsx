/** How a quantity of the analyses is combined over their batches (`/presentation/analysis/combine`): the one
 * control for it wherever its results are shown. Its strategy comes from the session file's `data_recorder`
 * (`config`) or from a choice made here (`override`, kept on the bridge's machine and undone by ⟲); nothing is
 * assumed, so a quantity may have none. A choice is the quantity's, not a chart's: every chart, table and
 * overview of it reads by it. */

import { ActionIcon, Badge, Group, Select, Text } from "@mantine/core";
import { IconArrowBackUp } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";

import type { AnalysisQuantity } from "../../api/analysis";
import { useDomainChange } from "../../api/hooks";

const CHOICES = "/api/v1/presentation/analysis/combine";
/** What is read of how one run's values are combined. */
const OF_ONE = ["combine", "values", "combined"].map((each) => `/api/v1/presentation/experiment/${each}`);
/** The strategies that give one value per analysis: what a chart across checkpoints or a score needs. */
export const REDUCING = ["mean", "sum", "min", "max", "last"];
type Strategy = "none" | "mean" | "sum" | "min" | "max" | "last" | "concat";

/** What the control needs of a quantity (`AnalysisQuantityView` has it all). */
export type Combined = Pick<AnalysisQuantity, "name" | "kind" | "combine" | "combine_source" | "combines" | "weight" | "sample_axis" | "session_file" | "axes" | "analyses">;

/** Whether the quantity has one value per analysis. */
export function hasValuePerAnalysis(quantity: Pick<AnalysisQuantity, "combine">): boolean {
  return quantity.combine !== null && REDUCING.includes(quantity.combine);
}

/** Why a chart across checkpoints (or a score) cannot be of `quantity`: null when it can. */
export function noValueReason(quantity: Pick<AnalysisQuantity, "name" | "combine">): string | null {
  if (hasValuePerAnalysis(quantity)) return null;
  return quantity.combine === null
    ? `${quantity.name} has no combine; a chart across checkpoints needs one value per run`
    : `${quantity.name} is combined by ${quantity.combine}; a chart across checkpoints needs one value per run`;
}

/** Setting and removing a choice; what was read of the analyses is read again after. */
export function useChooseCombine() {
  const queries = useQueryClient();
  const change = useDomainChange(CHOICES);
  const again = () => queries.refetchQueries({
    type: "active",
    predicate: (query) => typeof query.queryKey[0] === "string"
      && (query.queryKey[0].startsWith("/api/v1/presentation/analysis/") || OF_ONE.includes(query.queryKey[0]) || query.queryKey[0].startsWith("/api/v1/missions/overview")),
  });
  return {
    error: change.error,
    pending: change.isPending,
    choose: (body: { session_file: string; quantity: string; combine?: Strategy; weight?: string | null; sample_axis?: string | null; present?: boolean }) =>
      change.mutateAsync({ combine: "none", weight: null, sample_axis: null, present: true, ...body }).then(again, () => undefined),
  };
}

export function CombineControl({ quantity, weights = [], labelled = true }: {
  quantity: Combined;
  /** The scalars a mean may be weighed by (the quantity itself left out). */
  weights?: readonly string[];
  /** Whether "Combine over batches" is written before it, after the quantity's name where several are (`named`). */
  labelled?: boolean | "named";
}) {
  const { choose, error, pending } = useChooseCombine();
  const { name, session_file: file } = quantity;
  const numbers = quantity.kind === "scalar" || quantity.kind === "family";
  const tensor = quantity.kind === "tensor";
  const strategy = (quantity.combine ?? "none") as Strategy;
  const set = (next: { combine?: Strategy; weight?: string | null; sample_axis?: string | null }) => {
    if (file === null) return;
    const combine = next.combine ?? strategy;
    void choose({
      session_file: file, quantity: name, combine,
      weight: numbers && combine === "mean" ? (next.weight !== undefined ? next.weight : quantity.weight) : null,
      sample_axis: tensor ? (next.sample_axis !== undefined ? next.sample_axis : quantity.sample_axis) : null,
    });
  };
  const axes = [...new Set([...(quantity.sample_axis ? [quantity.sample_axis] : []), ...quantity.axes.map((axis) => axis.name)])];
  const disabled = file === null || pending;
  const why = file !== null ? undefined : quantity.analyses > 1 ? "the analyses shown ran more than one analysis session file: narrow to one to choose"
    : "a choice is kept by analysis session file, and which one this analysis ran is not known";
  return (
    <Group gap={6} wrap="wrap" align="center" role="group" aria-label={`${name}: combine`}>
      {labelled && <Text size="xs" c="dimmed">{labelled === "named" ? `${name}: combine over batches` : "Combine over batches"}</Text>}
      <Select size="xs" w={110} aria-label={`${name}: combine over batches`} allowDeselect={false} disabled={disabled} title={why}
        value={quantity.combine_source === "mixed" ? null : strategy} placeholder="mixed"
        data={["none", ...quantity.combines]} onChange={(next) => next !== null && set({ combine: next as Strategy })} />
      {numbers && strategy === "mean" && (
        <Select size="xs" w={150} aria-label={`${name}: weight`} allowDeselect={false} disabled={disabled} value={quantity.weight ?? ""}
          leftSection={<Text size="xs" c="dimmed" pl={6}>weight</Text>} leftSectionWidth={54}
          data={[{ value: "", label: "none" }, ...[...new Set([...(quantity.weight ? [quantity.weight] : []), ...weights])].filter((each) => each !== name)
            .map((each) => ({ value: each, label: each }))]}
          onChange={(next) => next !== null && set({ weight: next === "" ? null : next })} />
      )}
      {tensor && strategy !== "none" && axes.length > 0 && (
        <Select size="xs" w={190} aria-label={`${name}: sample_axis`} allowDeselect={false} disabled={disabled} value={quantity.sample_axis ?? ""}
          leftSection={<Text size="xs" c="dimmed" pl={6}>sample_axis</Text>} leftSectionWidth={84}
          data={[{ value: "", label: "none" }, ...axes.map((each) => ({ value: each, label: each }))]}
          onChange={(next) => next !== null && set({ sample_axis: next === "" ? null : next })} />
      )}
      {quantity.combine_source === "config" && (
        <Badge size="xs" variant="outline" color="gray" tt="none"
          title={`from the session file${file ? ` ${file}` : ""}: data_recorder's values.${name} (combine, weight or role)`}>config</Badge>
      )}
      {quantity.combine_source === "mixed" && (
        <Badge size="xs" variant="outline" color="yellow" tt="none" title="the analyses shown do not agree on it; an override settles it">mixed</Badge>
      )}
      {quantity.combine_source === "override" && (
        <Group gap={2} wrap="nowrap">
          <Badge size="xs" variant="light" tt="none" title="chosen here; kept by the bridge, in place of what the session file says">override</Badge>
          <ActionIcon size="xs" variant="subtle" aria-label={`${name}: remove override`} title="Remove the override" disabled={disabled}
            onClick={() => file !== null && void choose({ session_file: file, quantity: name, present: false })}>
            <IconArrowBackUp size={12} />
          </ActionIcon>
        </Group>
      )}
      {error && <Text size="xs" c="red">{error.message}</Text>}
    </Group>
  );
}
