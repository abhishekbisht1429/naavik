/** The nonce the bridge gives each page (`<meta name="csp-nonce">`): its
 * Content-Security-Policy applies no style element without it. "" when the
 * page has none (the dev server, tests). */
export function styleNonce(): string {
  return document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content ?? "";
}

/** Run `create` (which makes style elements of its own and cannot be given
 * a nonce: xterm.js's `open`) with every style element made meanwhile
 * given the page's nonce before it is in the page, so the policy applies
 * it. Only for the call: document.createElement is as it was after it. */
export function withStyleNonce<Result>(create: () => Result, nonce: string = styleNonce()): Result {
  if (!nonce) return create();
  const original = document.createElement;
  document.createElement = function (this: Document, name: string, options?: ElementCreationOptions) {
    const element = original.call(this, name, options);
    if (element instanceof HTMLStyleElement) element.nonce = nonce;
    return element;
  } as typeof document.createElement;
  try {
    return create();
  } finally {
    document.createElement = original;
  }
}
