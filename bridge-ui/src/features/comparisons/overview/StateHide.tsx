/** The states a mission's configurations may be hidden by, as Home's state pills: a pill per state (its colour,
 * how many), a click hiding or showing it. */

import { Pills } from "../../../ui/graphs";
import { shownStateCounts } from "./runStates";

export interface StateHideProps {
  configurations: number;
  experiments: readonly { configuration: number; state?: string | null }[];
  /** The states hidden, by name. */
  hidden: readonly string[];
  onChange: (hidden: string[]) => void;
}

export function StateHide({ configurations, experiments, hidden, onChange }: StateHideProps) {
  const states = shownStateCounts(configurations, experiments);
  if (states.length < 2 && !hidden.length) return null;
  return (
    <Pills label="Show configurations by their runs' states" small
      onToggle={(name) => onChange(hidden.includes(name) ? hidden.filter((each) => each !== name) : [...hidden, name])}
      pills={states.map((state) => ({ ...state, on: !hidden.includes(state.name), faded: hidden.includes(state.name),
        hint: hidden.includes(state.name) ? `Show ${state.name} again` : `Hide ${state.name}: a configuration with no run left shown fades away` }))} />
  );
}
