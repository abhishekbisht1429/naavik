/** Opening a page of the control room in a tab of its own, as a Ctrl or Cmd click on its link does. */

import { createContext, useContext } from "react";

/** Opens the page at `href` in a tab of its own (the tab already showing it, if one does) and shows it; null outside
 * the tabs (a page drawn alone, a test): there a page opens where it is. */
export const OpenInTabContext = createContext<((href: string) => void) | null>(null);

export function useOpenInTab(): ((href: string) => void) | null {
  return useContext(OpenInTabContext);
}
