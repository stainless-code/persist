import { afterAll, beforeAll } from "bun:test";

/**
 * An adapter takes a place without a `document` for a server. The tests of this file run in
 * a browser instead, as far as the adapter can tell. Test-only; not shipped in `dist/`.
 */
export function inBrowser(): void {
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  beforeAll(() => {
    Object.defineProperty(globalThis, "document", {
      value: {},
      configurable: true,
    });
  });
  afterAll(() => {
    if (before) Object.defineProperty(globalThis, "document", before);
    else Reflect.deleteProperty(globalThis, "document");
  });
}
