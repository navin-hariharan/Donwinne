// What the oldest supported browsers lack, for the page and its worker.

// structuredClone arrived in Safari 15.4, Chrome 98 and Firefox 94. Nets are plain JSON, which is all
// that the model code clones, so older browsers get a JSON copy.
if (typeof globalThis.structuredClone !== "function") {
  (globalThis as unknown as { structuredClone: <T>(v: T) => T }).structuredClone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
}
