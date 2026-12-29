// What is kept between two visits, and what happens to it when it cannot be read or there is no room.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Net, emptyNet } from "@pns/core";

const KEY = "pns.autosave.v1";

/** A browser's storage with room for so many characters. */
class Storage {
  items = new Map<string, string>();
  constructor(private room = Infinity) {}
  getItem = (k: string) => this.items.get(k) ?? null;
  removeItem = (k: string) => void this.items.delete(k);
  setItem = (k: string, v: string) => {
    let used = v.length;
    for (const [key, text] of this.items) if (key !== k) used += text.length;
    if (used > this.room) throw new Error("QuotaExceededError");
    this.items.set(k, v);
  };
}

const page = globalThis as unknown as Record<string, unknown>;
let events: Record<string, () => void> = {};

/** Load the editor's store as a page does that finds this storage. */
async function visit(storage: Storage) {
  events = {};
  const listen = (name: string, fn: () => void) => void (events[name] = fn);
  page.localStorage = storage;
  page.window = { innerWidth: 1400, innerHeight: 900, addEventListener: listen };
  page.document = { addEventListener: listen, visibilityState: "visible" };
  vi.resetModules();
  return import("../src/store");
}

function sample(): Net {
  const net = emptyNet("pt", "sample");
  net.places = [{ id: "p", name: "P", x: 0, y: 0, marking: "" }];
  return net;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  for (const k of ["localStorage", "window", "document"]) delete page[k];
});

describe("the model of the last visit", () => {
  it("comes back, and counts as unsaved if it was", async () => {
    const storage = new Storage();
    let store = await visit(storage);
    store.loadNet(sample(), "a.pns.json");
    vi.advanceTimersByTime(1000);
    store = await visit(storage);
    expect(store.useStore.getState()).toMatchObject({ dirty: false, fileName: "a.pns.json", dialog: null });
    store.addPlace(10, 10);
    vi.advanceTimersByTime(1000);
    store = await visit(storage);
    expect(store.useStore.getState().net.places).toHaveLength(2);
    expect(store.useStore.getState()).toMatchObject({ dirty: true, fileName: "a.pns.json" });
    store.markSaved("a.pns.json", null);
    vi.advanceTimersByTime(1000);
    expect((await visit(storage)).useStore.getState().dirty).toBe(false);
  });

  it("holds the changes made just before the page went away", async () => {
    const storage = new Storage();
    let store = await visit(storage);
    store.addPlace(10, 10);
    events.pagehide();
    store = await visit(storage);
    expect(store.useStore.getState().net.places).toHaveLength(1);
    store.addPlace(20, 20);
    (page.document as { visibilityState: string }).visibilityState = "hidden";
    events.visibilitychange();
    expect((await visit(storage)).useStore.getState().net.places).toHaveLength(2);
  });

  it("is left out when it cannot be read", async () => {
    const broken = ['{"net":{"format":"pns/1"', "null", "5", '{"net":{"format":"pns/1","places":[{"id":5}]}}', '{"net":{"format":"pns/1","places":[{"id":"p","x":"left"}]}}', '{"net":null}'];
    for (const text of broken) {
      const storage = new Storage();
      storage.setItem(KEY, text);
      storage.setItem("pns.prefs.v1", "null");
      const { useStore } = await visit(storage);
      expect(useStore.getState(), text).toMatchObject({ dialog: "new", dirty: false });
      expect(useStore.getState().net.places, text).toEqual([]);
    }
  });

  it("opens from a version that did not note whether it was saved, with a question before it is dropped", async () => {
    const storage = new Storage();
    storage.setItem(KEY, JSON.stringify({ net: sample(), fileName: "a.pns.json" }));
    expect((await visit(storage)).useStore.getState()).toMatchObject({ dirty: true, fileName: "a.pns.json" });
  });

  it("takes the room of the recent files when there is none left", async () => {
    const storage = new Storage(20_000);
    const store = await visit(storage);
    for (const name of ["old", "newer", "newest"]) store.rememberFile(name, name[0].repeat(6000));
    const net = sample();
    net.comment = "x".repeat(5000);
    store.loadNet(net, null);
    vi.advanceTimersByTime(1000);
    expect(store.useStore.getState().recentFiles.map((r) => r.name)).toEqual(["newest", "newer"]);
    expect((await visit(storage)).useStore.getState().net.comment).toBe(net.comment);
  });
});
