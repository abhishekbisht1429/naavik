/** A YAML text editor (CodeMirror): it follows `value` as it changes from
 * outside, and says each change made in it (`onChange`). Loaded only
 * when shown: import it lazily. */

import { yaml } from "@codemirror/lang-yaml";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { basicSetup, EditorView } from "codemirror";
import { useEffect, useRef } from "react";

import { styleNonce } from "./nonce";

/** Its colours: the theme's (theme.css), so they follow it as it changes. */
const COLOURS = [
  EditorView.theme({
    "&": { color: "var(--mantine-color-text)", backgroundColor: "var(--mantine-color-body)" },
    ".cm-content": { caretColor: "var(--mantine-color-text)" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--mantine-color-text)" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "var(--code-selection)" },
    ".cm-gutters": { color: "var(--mantine-color-dimmed)", backgroundColor: "var(--mantine-color-body)", borderRight: "1px solid var(--mantine-color-default-border)" },
    ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "var(--code-line)" },
    ".cm-panels, .cm-tooltip": { color: "var(--mantine-color-text)", backgroundColor: "var(--mantine-color-default)" },
  }),
  syntaxHighlighting(HighlightStyle.define([
    { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: "var(--code-key)" },
    { tag: [tags.string, tags.special(tags.string)], color: "var(--code-string)" },
    { tag: [tags.comment, tags.lineComment], color: "var(--mantine-color-dimmed)", fontStyle: "italic" },
    { tag: [tags.keyword, tags.typeName, tags.labelName, tags.meta], color: "var(--code-mark)" },
  ])),
];

export default function YamlEditor({ value, label, onChange }: { value: string; label: string; onChange: (text: string) => void }) {
  const place = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const changed = useRef(onChange);
  changed.current = onChange;

  useEffect(() => {
    if (!place.current) return;
    const editor = new EditorView({
      doc: value,
      parent: place.current,
      extensions: [
        basicSetup,
        yaml(),
        COLOURS,
        EditorView.cspNonce.of(styleNonce()),
        EditorView.contentAttributes.of({ "aria-label": label }),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || update.transactions.every((item) => item.isUserEvent("follow"))) return;
          changed.current(update.state.doc.toString());
        }),
      ],
    });
    view.current = editor;
    return () => editor.destroy();
    // Made once, with the text as it is then; it follows `value` below.
  }, []);

  useEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.doc.toString() === value) return;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value }, userEvent: "follow" });
  }, [value]);

  return <div ref={place} />;
}
