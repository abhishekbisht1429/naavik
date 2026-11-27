import { afterEach, expect, test } from "vitest";

import { styleNonce, withStyleNonce } from "./nonce";

afterEach(() => document.head.querySelectorAll('meta[name="csp-nonce"]').forEach((meta) => meta.remove()));

function givePage(nonce: string) {
  const meta = document.createElement("meta");
  meta.name = "csp-nonce";
  meta.content = nonce;
  document.head.append(meta);
}

test("the page's nonce is read from its meta element", () => {
  expect(styleNonce()).toBe("");
  givePage("n0nce");
  expect(styleNonce()).toBe("n0nce");
});

test("style elements made during the call, and only then, have the page's nonce", () => {
  givePage("n0nce");
  const [style, other] = withStyleNonce(() => [document.createElement("style"), document.createElement("div")]);
  expect(style!.nonce).toBe("n0nce");
  expect((other as HTMLElement).nonce).toBe("");
  expect(document.createElement("style").nonce).toBe("");
});

test("document.createElement is as it was after a call that failed", () => {
  givePage("n0nce");
  const original = document.createElement;
  expect(() =>
    withStyleNonce(() => {
      throw new Error("boom");
    }),
  ).toThrow("boom");
  expect(document.createElement).toBe(original);
});

test("without a nonce on the page the call runs as it is", () => {
  const original = document.createElement;
  expect(withStyleNonce(() => document.createElement === original)).toBe(true);
});
