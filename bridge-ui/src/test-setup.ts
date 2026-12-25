/** What a browser has and jsdom does not, for Mantine and xterm.js. */

import { afterEach } from "vitest";

import { autoSaveDefault } from "./ui/autoSave";
import { forgetRemembered } from "./ui/kept";

window.matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList;

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

Element.prototype.scrollIntoView ??= () => {};

// Mantine's autosizing Textarea measures again once fonts load.
if (!("fonts" in document)) {
  Object.defineProperty(document, "fonts", {
    value: { addEventListener: () => {}, removeEventListener: () => {}, ready: Promise.resolve() },
  });
}

// The router scrolls on navigation; xterm.js measures text with a canvas.
window.scrollTo = () => {};
HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;

// Each test starts as a browser that remembers nothing of how a page was looked at.
afterEach(forgetRemembered);

// Tests written before auto-save save by hand (Save); a test of auto-save turns it on (its preference stored).
autoSaveDefault.on = false;
