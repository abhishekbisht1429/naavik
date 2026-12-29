/** The canvas's line router off the page's thread (`useRoutes` asks it): a
 * `RoutingInput` in, its routes out. */

import { type RoutingInput, routesOf } from "./orthogonal";

self.onmessage = (event: MessageEvent<RoutingInput>) => self.postMessage(routesOf(event.data));
