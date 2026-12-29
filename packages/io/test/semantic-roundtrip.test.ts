// Semantic round trips: an exported model must behave like the net it came from, not just look like
// it. For every format the behaviour is compared as a labelled transition system (all reachable
// markings and every firing between them, by place and transition name):
//
// - formats Donwinne also reads (native, PNML, Snoopy, ANDL/CANDL): import(export(net)) has the
//   same transition system as net, for P/T, extended and coloured nets;
// - export-only formats (LoLA, TINA, APNN, PRISM, SBML): the text is read back by the small readers
//   in readers.ts, made from each format's grammar and independent of Donwinne's importers, and its
//   transition system (PRISM: the CTMC's state graph from guards and updates; SBML: the reactions
//   whose law is not 0) is compared.
//
// The nets are generated at random with a seed, conservative (every transition puts back as many
// tokens as it takes, so the state space is finite) and decorated with read, inhibitor, reset and
// equal arcs; formats that cannot express an arc kind refuse the net, which is checked too.
import { describe, expect, it } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import { ArcKind, Net, NetClass } from "@pns/core";
import {
  ExportError,
  exportAndl,
  exportApnn,
  exportCandl,
  exportLola,
  exportPnml,
  exportPrism,
  exportSbml,
  exportSnoopy,
  exportTina,
  importAndl,
  importPnml,
  importSnoopy,
  parseNet,
  serializeNet,
} from "@pns/io";
import { colouredNet } from "./fixtures";
import { fromPlain, lts, randomNet } from "./behaviour";
import { prismLts, readApnn, readLola, readTina, sbmlLts } from "./readers";
// Read-only use of the editor's built-in examples, so the shipped coloured and ambient nets are covered.
import { EXAMPLES } from "../../editor/src/examples";

const parser = new DOMParser({ onError: () => {} });

const SEEDS = Array.from({ length: 25 }, (_, i) => i + 1);
const exampleNets = (EXAMPLES as { title: string; net: Net | (() => Net) }[]).map((e) => ({ title: e.title, net: typeof e.net === "function" ? e.net() : e.net }));

// ---- formats Donwinne reads back ---------------------------------------------------------------

const readable: [string, (n: Net) => Net][] = [
  ["native", (n) => parseNet(serializeNet(n))],
  ["PNML", (n) => importPnml(exportPnml(n), parser)],
  ["Snoopy", (n) => importSnoopy(exportSnoopy(n), parser).net],
];

describe.each(readable)("%s: import(export(net)) behaves like net", (fmt, back) => {
  it.each(SEEDS)("random P/T net %i", (seed) => {
    const net = randomNet(seed, "pt");
    expect(lts(back(net))).toEqual(lts(net));
  });
  it.each(SEEDS)("random extended net %i (read, inhibitor, reset, equal arcs)", (seed) => {
    const net = randomNet(seed, "xpt", ["read", "inhibitor", "reset", "equal"]);
    expect(lts(back(net))).toEqual(lts(net));
  });
  it("the coloured philosophers fixture", () => {
    const net = colouredNet();
    expect(lts(back(net))).toEqual(lts(fmt === "Snoopy" ? withoutCapacities(net) : net));
  });
});

/** Snoopy and CANDL have no place capacities: the exporters drop them with a warning (checked in exporters.test.ts and snoopy.test.ts). */
function withoutCapacities(net: Net): Net {
  return { ...net, places: net.places.map(({ capacity: _c, ...p }) => p) };
}

describe("ANDL / CANDL: import(export(net)) behaves like net", () => {
  it.each(SEEDS)("random extended net %i through ANDL", (seed) => {
    const net = randomNet(seed, "xpt", ["read", "inhibitor", "reset", "equal"]);
    expect(lts(importAndl(exportAndl(net)).net)).toEqual(lts(net));
  });
  it.each(SEEDS)("random stochastic net %i through ANDL", (seed) => {
    const net = randomNet(seed, "stochastic", ["read", "inhibitor"]);
    expect(lts(importAndl(exportAndl(net)).net)).toEqual(lts(net));
  });
  it("the coloured philosophers fixture through CANDL", () => {
    const net = colouredNet();
    expect(lts(importAndl(exportCandl(net)).net)).toEqual(lts(withoutCapacities(net)));
  });
});

describe("the editor's coloured and ambient examples keep their behaviour", () => {
  // The two case-study models (ambient garage and conference room) have far larger interleaving
  // state spaces; their round trips are covered structurally elsewhere.
  const small = (net: Net) => {
    try {
      return lts(net, 5000);
    } catch {
      return null;
    }
  };
  const coloured = exampleNets.filter((e) => ["coloured", "apn", "tapn"].includes(e.net.netClass)).filter((e) => small(e.net));
  it("covers most of them", () => expect(coloured.length).toBeGreaterThanOrEqual(4));
  it.each(coloured.map((e) => [e.title, e.net] as const))("%s (native, PNML, Snoopy)", (_, net) => {
    const want = lts(net);
    expect(lts(parseNet(serializeNet(net)))).toEqual(want);
    expect(lts(importSnoopy(exportSnoopy(net), parser).net)).toEqual(want);
    expect(lts(importPnml(exportPnml(net), parser))).toEqual(want);
  });
});

// ---- export-only formats, read by independent readers -------------------------------------------

/** Run an exporter; ExportError means "this format cannot express the net" and is reported as null. */
function tryExport(f: () => string): string | null {
  try {
    return f();
  } catch (e) {
    if (e instanceof ExportError) return null;
    throw e;
  }
}

describe("export-only formats read back by independent readers behave like the net", () => {
  const cases: [string, NetClass, ArcKind[], (n: Net) => string, (text: string) => { states: string[]; edges: string[] }][] = [
    ["LoLA", "pt", ["read"], exportLola, (t) => lts(fromPlain(readLola(t)))],
    ["TINA", "xpt", ["read", "inhibitor", "equal"], exportTina, (t) => lts(fromPlain(readTina(t)))],
    ["APNN", "stochastic", ["read", "inhibitor", "reset", "equal"], exportApnn, (t) => lts(fromPlain(readApnn(t)))],
    ["SBML", "stochastic", ["read", "inhibitor", "equal"], (n) => exportSbml(n), sbmlLts],
    ["SBML Level 2 Version 3", "stochastic", ["read", "inhibitor", "equal"], (n) => exportSbml(n, { version: 3 }), sbmlLts],
    ["PRISM", "stochastic", ["read", "inhibitor", "reset", "equal"], (n) => exportPrism(n), prismLts],
  ];
  describe.each(cases)("%s", (_, netClass, kinds, write, readBack) => {
    it.each(SEEDS)("random net %i", (seed) => {
      const net = randomNet(seed, netClass, kinds);
      const text = write(net);
      expect(readBack(text)).toEqual(lts(net));
    });
  });

  it("formats refuse arc kinds they cannot express instead of changing the behaviour", () => {
    const withKind = (kind: ArcKind) => {
      for (let s = 1; s < 200; s++) {
        const n = randomNet(s, "xpt", [kind]);
        if (n.arcs.some((a) => a.kind === kind)) return n;
      }
      throw new Error("no net");
    };
    expect(tryExport(() => exportLola(withKind("inhibitor")))).toBeNull();
    expect(tryExport(() => exportLola(withKind("reset")))).toBeNull();
    expect(tryExport(() => exportLola(withKind("equal")))).toBeNull();
    expect(tryExport(() => exportTina(withKind("reset")))).toBeNull();
    // SBML can only say in a law what an inhibitor or equal arc asks for, and nets without rates have no laws.
    for (const kind of ["inhibitor", "reset", "equal"] as ArcKind[]) expect(tryExport(() => exportSbml(withKind(kind)))).toBeNull();
    expect(tryExport(() => exportSbml({ ...withKind("reset"), netClass: "stochastic" }))).toBeNull();
  });
});
