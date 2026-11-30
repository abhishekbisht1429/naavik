/** A YAML text editor (CodeMirror): it follows `value` as it changes from
 * outside, and says each change made in it (`onChange`). Loaded only
 * when shown: import it lazily. */

import { yaml } from "@codemirror/lang-yaml";
import { basicSetup, EditorView } from "codemirror";
import { useEffect, useRef } from "react";

import { styleNonce } from "./nonce";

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
