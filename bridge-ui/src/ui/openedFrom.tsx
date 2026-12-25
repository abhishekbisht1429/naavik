/** A box (a dialog, a drawer) opened from a button that may sit in a popover or a menu. A dialog's level is under
 * a popover's, and a press in the dialog is one outside the popover, which closes it and the box it holds: so the
 * box is drawn at the popover's level (opened later, so over it; what opens inside the box over it in turn), and
 * says where it was opened from, where the app's theme counts a press in it (`pressedAt` in `ui/theme`). */

import { getDefaultZIndex } from "@mantine/core";
import { useId } from "react";

import { OPENED_FROM } from "./theme";

/** `marker`: put where the box is opened from (beside its button); `box`: the props of its Modal or Drawer. */
export function useOpenedFrom() {
  const id = useId();
  return { marker: <span id={id} hidden />, box: { zIndex: getDefaultZIndex("popover"), [OPENED_FROM]: id } };
}
