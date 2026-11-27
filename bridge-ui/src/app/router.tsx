/** The control room's pages, by address (each feature adds its routes). */

import { createRootRoute, createRoute, createRouter } from "@tanstack/react-router";

import { Overview, Shell } from "./Shell";

const root = createRootRoute({ component: Shell });
const overview = createRoute({ getParentRoute: () => root, path: "/", component: Overview });

export const router = createRouter({ routeTree: root.addChildren([overview]) });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
