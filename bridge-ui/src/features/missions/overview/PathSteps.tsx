/** The path to the best said a step a line, under the ring that draws it in gold without words: from each
 * configuration on it to the next (its starting point first, the best last), what changed on that step, and what
 * the step's verdict says. A step clicked selects the configuration it leads to, as that one's dot does. */

import { useMemo } from "react";

import { cautionsSay, linkChanges, linkVerdict, type Overview, pathSteps, scoredBy, scoreFormat, settingNames, verdictSays } from "./overview";

export function PathSteps({ overview, names, selected, onSelect }: {
  overview: Overview;
  /** Each configuration's name (A0, A1, ...), as the ring writes them. */
  names: readonly string[];
  selected: number | null;
  onSelect: (index: number) => void;
}) {
  const steps = useMemo(() => {
    const settings = settingNames(overview.facts);
    const format = scoreFormat(overview.configurations.flatMap((configuration) => (configuration.score ? [configuration.score.mean] : [])));
    const { tag } = scoredBy(overview);
    return pathSteps(overview).map(({ from, to, link }) => {
      const verdict = linkVerdict(overview, from, to);
      return {
        to, ends: `${names[from]} → ${names[to]}`, change: linkChanges(overview, overview.links[link]!, from, to, settings).join(" + "),
        verdict: verdict ? verdictSays(verdict, names, format, tag) : "", cautions: verdict ? cautionsSay(verdict) : [],
      };
    });
  }, [overview, names]);
  if (!steps.length) return null;
  return (
    <div className="mo-path" role="group" aria-label="The path to the best">
      <span className="mo-path-title">the path to the best</span>
      <ol>
        {steps.map((step) => (
          <li key={step.ends}>
            <button type="button" className="mo-path-step" aria-current={selected === step.to ? "true" : undefined} onClick={() => onSelect(step.to)}
              title={`Select ${names[step.to]}`}>
              <span className="mo-path-ends">{step.ends}</span>
              <span className="mo-path-change">{step.change}</span>
              <span className="mo-path-verdict">
                {step.verdict}
                {step.cautions.map((caution) => <span key={caution} className="mo-path-caution"> · {caution}</span>)}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
