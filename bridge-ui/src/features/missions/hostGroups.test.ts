import { expect, test } from "vitest";

import { groupsText, hostGroups } from "./hostGroups";

const LISTED = ["cluster", "workstation"];

test("every job runs on the launch host unless it is given another", () => {
  expect(hostGroups(["train", "eval"], "cluster", {}, LISTED)).toEqual([{ host: "cluster", jobs: ["train", "eval"] }]);
  expect(hostGroups(["train", "eval", "probe"], "cluster", { eval: "workstation" }, LISTED)).toEqual([
    { host: "cluster", jobs: ["train", "probe"] },
    { host: "workstation", jobs: ["eval"] },
  ]);
});

test("a job given the launch host, or a host the hosts file does not list, stays with the launch host", () => {
  expect(hostGroups(["train", "eval"], "cluster", { eval: "cluster", train: "gone" }, LISTED))
    .toEqual([{ host: "cluster", jobs: ["train", "eval"] }]);
});

test("the default host is a launch host too, and every job may be moved off it", () => {
  expect(hostGroups(["train"], null, { train: "workstation" }, LISTED)).toEqual([{ host: "workstation", jobs: ["train"] }]);
});

test("what the groups launch is said in one sentence", () => {
  expect(groupsText([{ host: "cluster", jobs: ["train", "eval"] }])).toBe("One launch on cluster.");
  expect(groupsText([{ host: null, jobs: ["train"] }])).toBe("One launch on the default host.");
  expect(groupsText([{ host: "cluster", jobs: ["train"] }, { host: "workstation", jobs: ["eval", "probe"] }]))
    .toBe("2 launches: train on cluster; eval, probe on workstation.");
});
