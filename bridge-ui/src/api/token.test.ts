import { beforeEach, expect, test } from "vitest";

import { bridgeToken } from "./token";

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

test("the token in the address moves to this tab's storage and out of the address", () => {
  window.history.replaceState(null, "", "/missions?all=1#token=secret");
  expect(bridgeToken()).toBe("secret");
  expect(window.location.hash).toBe("");
  expect(window.location.pathname + window.location.search).toBe("/missions?all=1");
  expect(bridgeToken()).toBe("secret"); // read again: from storage
});

test("the rest of the fragment is kept", () => {
  window.history.replaceState(null, "", "/#token=secret&view=table");
  expect(bridgeToken()).toBe("secret");
  expect(window.location.hash).toBe("#view=table");
});

test("without a token anywhere there is none", () => {
  expect(bridgeToken()).toBeNull();
});
