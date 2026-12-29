/** The text of two sides' files, compared: a section folded until asked for (the bridge is asked only then,
 * `/comparisons/text-difference`), with the unified difference from the first to the second; "the same text"
 * where they are; what could not be read, quietly. */

import { useState } from "react";

import { useDomainPost } from "../../../api/hooks";
import { UnifiedDiff } from "../../../ui/UnifiedDiff";

/** A source as a line names it: a file by its path. */
const named = (source: string) => source.replace(/^file:/, "");

export function TextDifference({ left, right }: {
  /** What each side's components were read from (`file:<path>`): the first is the one read against. */
  left: string; right: string;
}) {
  const [open, setOpen] = useState(false);
  const query = useDomainPost("/api/v1/comparisons/text-difference", open ? { left, right } : null);
  // The answer for these two (not one kept while the next is read).
  const found = query.isPlaceholderData ? undefined : query.data;
  const title = `The text of ${named(left)} and ${named(right)}`;
  return (
    <div className="cc-text" role="group" aria-label={title}>
      <button type="button" className="cc-text-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden>{open ? "▾" : "▸"}</span> <span className="mo-title">Text</span>{" "}
        <span className="mo-dim mo-mono">{named(left)} → {named(right)}</span>
      </button>
      {open && (
        found ? (
          <>
            {found.same ? <div className="mo-dim">the same text</div>
              : found.difference ? <UnifiedDiff text={found.difference} label={`How the text of ${named(right)} differs from that of ${named(left)}`} /> : null}
            {found.problems.length > 0 && (
              <ul className="mo-dim cc-notes" aria-label="Notes on the text">{found.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
            )}
          </>
        ) : query.error ? <div className="mo-dim" role="alert">The text cannot be compared: {query.error.message}</div>
          : <div className="mo-dim">reading the text…</div>
      )}
    </div>
  );
}
