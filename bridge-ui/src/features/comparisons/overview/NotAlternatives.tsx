/** Not two alternatives (an analysis and the training it analyses; two that cannot stand in for each other), over
 * the ring: no verdict is made up. The two as they are joined, by the relation's name; why they are not compared,
 * in the bridge's sentence; and what does compare: the training's runs alone, to score by what the analysis
 * recorded (under the overview's Outcome), and the analysis against another, picked on the page. */

import { Link } from "@tanstack/react-router";

import { comparisonOf } from "../search";
import { reasonSays, relatedSays } from "../sidesSay";
import type { LayoutProps } from "./sidesLayouts";
import { Swatch } from "./SidesVerdict";

/** A stage's relation, as written on the line that joins the two. */
const RELATIONS: Record<string, string> = { analyses: "analyses", trained_from: "trained from" };

export function NotAlternatives({ read, asked }: LayoutProps) {
  const { answer, labels, colours, focus, picked } = read;
  const base = answer.baseline;
  const against = answer.against[focus];
  if (!against) return null;
  const stage = against.related.stages[0];
  // Joined from the stage's source to its target (`forward`: the source is of the side in focus); else as read.
  const [from, to] = stage && !stage.forward ? [base, focus] : [focus, base];
  const named = (index: number) => <b className="mo-mono"><Swatch colour={colours[index]!} />{labels[index]}</b>;
  // The one that trains and the one that analyses, when the two are that.
  const runs = (index: number) => answer.sides[index]!.runs;
  const training = [focus, base].find((index) => runs(index) === "training");
  const analysis = [focus, base].find((index) => runs(index) === "analysis");
  const alone = training !== undefined && analysis !== undefined ? picked[training] : undefined;

  return (
    <section className="mo-panel" aria-label="Not two alternatives" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="mo-panel-head" style={{ marginBottom: 0 }}>
        <span className="mo-title">Not two alternatives</span>
        <span className="mo-note">no verdict is made between them</span>
      </div>
      <div className="mo-joined" aria-label="How they are joined">
        {named(from)}
        <span className="mo-joined-line" aria-hidden>──</span>
        {stage ? <span className="mo-dim">{RELATIONS[stage.relation] ?? stage.relation}</span> : null}
        <span className="mo-joined-line" aria-hidden>{stage ? "──▶" : "──"}</span>
        {named(to)}
      </div>
      {!stage && (
        <div className="mo-dim" style={{ fontSize: 12.5 }} aria-label="How they are related">
          {relatedSays(against.related, labels[focus]!, labels[base]!, read.nodeSays)}.
        </div>
      )}
      {against.reason && <div className="mo-verdict" aria-label="Why there is no verdict">{reasonSays(against.reason)}</div>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }} aria-label="What does compare">
        {alone && (
          <Link className="mo-button" {...comparisonOf([{ name: alone.name, targets: alone.targets }])}
            title="Opens its runs alone: under Outcome, choose what the analysis recorded to score them by">
            Score {labels[training!]}&apos;s runs by what this analysis recorded
          </Link>
        )}
        {analysis !== undefined && asked.onPickMore && (
          <button type="button" className="mo-button" onClick={asked.onPickMore}>Compare this analysis with…</button>
        )}
      </div>
    </section>
  );
}
