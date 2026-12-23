import { expect, test } from "vitest";

import { experimentNodeId, fileNodeId, launchNodeId, launchOfNode } from "./pages";

test("a launch's node and its experiments' nodes are of that launch; any other node is of none", () => {
  expect(launchOfNode(launchNodeId("sweep-1"))).toBe("sweep-1");
  expect(launchOfNode(experimentNodeId("sweep-1", "probes/lr/001"))).toBe("sweep-1");
  expect(launchOfNode(fileNodeId("campaigns/vit/missions/sweep.yaml"))).toBeNull();
});
