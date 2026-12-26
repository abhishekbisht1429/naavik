/** The panel beside the ring (the selected configuration; where sides are compared, their verdict) folded away:
 * the control on its header that folds it, and the narrow strip left at the ring's side, which says what the panel
 * is of and opens it again. And what such a panel holds under its head (`PanelBody`), which scrolls inside it. */

import type { ReactNode } from "react";

/** What a panel beside the ring holds under its head. The panel is as tall as the ring's, not as its contents
 * (overview.css, `--mo-beside-least`): what does not fit scrolls here, and the head over it stays. `label`: what it
 * is called (not its panel's name); it takes the keyboard's focus whatever it holds, so the keys scroll it. */
export function PanelBody({ label, children }: { label: string; children: ReactNode }) {
  return <div className="mo-panel-body" role="region" aria-label={label} tabIndex={0}>{children}</div>;
}

/** On the panel's header: folds it to the ring's side. */
export function FoldButton({ onFold }: { onFold: () => void }) {
  return (
    <button type="button" className="mo-link mo-fold-button" aria-label="Fold this panel" title="Fold this panel to the side: the ring takes its room"
      onClick={onFold}>⟩</button>
  );
}

/** The folded panel: `said`, what it is of (the configuration selected and its score; the side read against the
 * baseline). A click opens the panel again. */
export function FoldedStrip({ said, onOpen }: { said: string; onOpen: () => void }) {
  return (
    <button type="button" className="mo-fold-strip" aria-label={`Open the panel: ${said}`} title="Open the panel" onClick={onOpen}>
      <span aria-hidden>⟨</span>
      <span className="mo-mono">{said}</span>
    </button>
  );
}
