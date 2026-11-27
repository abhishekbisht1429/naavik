/** The API's models by their contract names (`Model<"Mission">`). */

import type { components } from "./schema";

export type Model<Name extends keyof components["schemas"]> = components["schemas"][Name];
