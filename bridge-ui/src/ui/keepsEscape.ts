/** Escape in a list open over a dialog closes the list, not the dialog. A dialog closes on Escape pressed anywhere,
 * unless what it is pressed in says that it takes the key itself (Mantine's own lists do): the props of the list that
 * make whatever is focused in it say so. */

import type { FocusEvent } from "react";

const TAKES_ESCAPE = "data-mantine-stop-propagation";

export const keepsEscape = { onFocus: (event: FocusEvent<HTMLElement>) => event.target.setAttribute(TAKES_ESCAPE, "true") };

/** The same for one element that takes the key only while its list is open. */
export const takesEscape = (open: boolean) => ({ [TAKES_ESCAPE]: open || undefined });
