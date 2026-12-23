/** A bar between two panes side by side that sets the width of one of them (`useWidthHandle`): dragged, or with
 * the arrow keys; double-clicked, back to how they were shared. */

import { useWidthHandle, type WidthHandleOptions } from "./widthHandle";

import "./SplitHandle.css";

export function SplitHandle(props: WidthHandleOptions & { className?: string }) {
  const handle = useWidthHandle(props);
  return (
    <div className={["split-handle", props.className].filter(Boolean).join(" ")} {...handle}
      title={`${props.label}: drag, or the arrow keys; double-click to put it back`}>
      <span className="split-handle-line" />
    </div>
  );
}
