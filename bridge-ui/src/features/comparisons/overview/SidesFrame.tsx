/** What is compared, where sides are: each side on a line, with its colour and name, what it is, its runs and its
 * best score, and how it reads against the baseline in a few words. A line's own controls make its side the
 * baseline, split it (a side per configuration it has runs of) or put a split one together again, and, where the
 * sides are said outright in the address, take it out; with more than two sides, a side's name clicked shows its
 * reading (the ring's joins and the verdict are that side's). */

import { plural } from "../../missions/describe";
import type { PickedSide } from "../sides";
import { readingShort, targetsSay } from "../sidesSay";
import { readingText } from "./overview";
import type { SidesAsked, SidesCompared, SidesRead } from "./sidesCompared";
import { sideColour } from "./RingGraph";

/** What a side as picked stands for, in a few words: a launch, a tag, or what the targets it was said by name
 * (`kinds`: what the bridge read each to be, once it has). */
function pickedSays(side: PickedSide, kinds?: ReadonlyMap<string, string>): string {
  if ("tag" in side.picked) return `tag ${side.picked.tag}`;
  if ("targets" in side.picked) return targetsSay(side.picked.targets, kinds);
  return `launch ${side.picked.launch}`;
}

/** What a side is, as picked. */
function whatSays(side: PickedSide, partOf: string | null, kinds: ReadonlyMap<string, string>): string {
  if (side.part) return `one configuration of ${partOf ?? side.part.of}`;
  if ("tag" in side.picked) return "tag";
  if ("targets" in side.picked) return pickedSays(side, kinds);
  const { launch, experiments } = side.picked;
  return experiments ? `${plural(experiments, "experiment")} picked of launch ${launch}` : `launch ${launch}`;
}

/** A side's runs and best score, and what of it is not counted or not here. */
function runsSay(read: SidesRead, index: number): string {
  const side = read.answer.sides[index]!;
  const best = side.best === null || side.best === undefined ? null : read.answer.cells[side.best]?.score;
  return [
    side.experiments.length ? `${plural(side.experiments.length, "run")} of ${plural(side.cells.length, "configuration")}` : "nothing run",
    ...(best ? [`${side.cells.length > 1 ? "best " : ""}${read.format(best.mean)}`] : []),
    ...(side.elsewhere.length ? [`${plural(side.elsewhere.length, "run")} it names counted on another side`] : []),
    ...(side.not_here.length ? [`runs of ${side.not_here.join(", ")} not here: fetch them`] : []),
    ...(side.unplaced.length ? [`${plural(side.unplaced.length, "experiment")} not placed`] : []),
  ].join(" · ");
}

export function SidesFrame({ asked, sides }: { asked: SidesAsked; sides: SidesCompared }) {
  const { read, picked } = sides;
  const outcome = read?.answer.outcome;
  const several = picked.length > 2;
  // What a part is a part of, as picked (the side it was split from is no longer one of them).
  const partOf = (side: PickedSide) => {
    const whole = side.part ? asked.sides.find((each) => each.name === side.part!.of) : undefined;
    return whole ? pickedSays(whole) : null;
  };
  // What the bridge read each target picked to be (a file: a mission file, a session file, one sessions include).
  const kinds = new Map((read?.answer.sides ?? []).flatMap((side) => side.picks.map((pick) => [pick.target, pick.kind] as const)));
  // The side a line's "remove" takes out: its own, or the one it is the first part of.
  const removed = (side: PickedSide, first: boolean | undefined) => (side.part ? (first ? side.part.of : null) : side.name);
  return (
    <section className="mo-panel" aria-label="What is compared">
      <div className="mo-panel-head">
        <span className="mo-title">What is compared</span>
        <span className="mo-note">
          {outcome ? `scored by ${outcome.tag} · ${readingText(outcome.reading)} · ${outcome.higher_is_better ? "higher" : "lower"} is better`
            : read ? "nothing to score by: no run read here writes a metric" : ""}
          {read && read.answer.upto !== null && read.answer.upto !== undefined ? ` · read no further than step ${read.answer.upto}` : ""}
        </span>
      </div>
      <div className="mo-sides" role="list" aria-label="The sides">
        {picked.map((side, index) => {
          const label = read?.labels[index] ?? side.name;
          const colour = read?.colours[index] ?? sideColour(index);
          const baseline = read ? read.answer.baseline === index : false;
          const against = read?.answer.against[index];
          const first = side.part && picked.findIndex((each) => each.part?.of === side.part!.of) === index;
          return (
            <div key={side.name} role="listitem" aria-label={`Side ${label}`} className="mo-side" data-shown={(several && read?.focus === index) || undefined}>
              {several && read && !baseline ? (
                <button type="button" className="mo-side-name" aria-pressed={read.focus === index} title="Show its reading against the baseline"
                  onClick={() => sides.onFocus(side.name)}>
                  <span className="mo-side-swatch" style={{ background: colour }} />{label}
                </button>
              ) : (
                <span className="mo-side-name"><span className="mo-side-swatch" style={{ background: colour }} />{label}</span>
              )}
              <span className="mo-dim">{whatSays(side, partOf(side), kinds)}{read ? ` · ${runsSay(read, index)}` : ""}</span>
              <span aria-label="How it reads">
                {baseline ? <b>baseline</b> : read && against ? readingShort(against, read.answer.sides[index]!.cells, read.format) : ""}
                {several && read?.focus === index && !baseline ? <span className="mo-dim"> ◀ shown</span> : null}
              </span>
              <span className="mo-side-does">
                {read && !baseline && (
                  <button type="button" className="mo-link" onClick={() => asked.onChange({ baseline: side.name })}>make baseline</button>
                )}
                {read && !side.part && read.answer.sides[index]!.cells.length > 1 && (
                  <button type="button" className="mo-link" title="A side per configuration it has runs of"
                    onClick={() => asked.onChange({ split: [...asked.split, side.name] })}>split by configuration</button>
                )}
                {first && (
                  <button type="button" className="mo-link" title="Its configurations as one side again"
                    onClick={() => asked.onChange({ split: asked.split.filter((name) => name !== side.part!.of) })}>one side again</button>
                )}
                {asked.onRemove && removed(side, first) !== null && (
                  <button type="button" className="mo-link" aria-label={`Remove ${side.part ? side.part.of : label}`}
                    title="Take it out of the comparison" onClick={() => asked.onRemove!(removed(side, first)!)}>remove</button>
                )}
              </span>
            </div>
          );
        })}
      </div>
      {sides.pending && <div className="mo-dim" style={{ fontSize: 12, marginTop: 6 }}>reading the sides…</div>}
      {sides.error && <div className="mo-dim" role="alert" style={{ fontSize: 12, marginTop: 6 }}>The sides cannot be read: {sides.error.message}</div>}
      {read && read.answer.shared.length > 0 && (
        <div className="mo-dim" style={{ fontSize: 12, marginTop: 6 }}>
          {plural(read.answer.shared.length, "run")} named by sides that overlap count on neither.
        </div>
      )}
      {read && read.answer.problems.length > 0 && (
        <details className="mo-dim" style={{ fontSize: 12, marginTop: 6 }}>
          <summary>{plural(read.answer.problems.length, "note")} on what is compared</summary>
          <ul style={{ margin: "4px 0" }}>{read.answer.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
        </details>
      )}
    </section>
  );
}

/** One side picked that has runs of several configurations: what splits it, to compare them with each other. */
export function SplitOffer({ asked, sides }: { asked: SidesAsked; sides: SidesCompared }) {
  if (!sides.splittable) return null;
  const { side, configurations } = sides.splittable;
  return (
    <div className="mo-dim" style={{ fontSize: 12 }} aria-label="Compare its configurations">
      One side is picked, with runs of {configurations} configurations ·{" "}
      <button type="button" className="mo-link" onClick={() => asked.onChange({ split: [...asked.split, side.name] })}>
        compare them with each other
      </button>
    </div>
  );
}

/** Under the ring's heading: each side's colour and name, and what a join means (as a tree: where the joins are). */
export function SidesKey({ read, view = "graph" }: { read: SidesRead; view?: "graph" | "tree" }) {
  const { labels, colours, focus, answer } = read;
  return (
    <div className="mo-sides-key" aria-label="The sides on the ring">
      {labels.map((label, index) => (
        <span key={label}><span className="mo-side-swatch" style={{ background: colours[index] }} />{label}{index === answer.baseline ? " (baseline)" : ""}</span>
      ))}
      <span className="mo-dim">
        {view === "tree" ? "a configuration wears the colours of the sides with runs of it · the pairs compared are joined on the Graph"
          : `a dot wears the colours of the sides with runs of it · a pair compared is joined: gold where ${labels[focus]} is clearly ahead`}
      </span>
    </div>
  );
}
