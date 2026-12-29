// Exports for the classic analysis tools INA, PROD, Maria, PEP and MC-Kit (Snoopy's export list).
//
// Each file is read back by a small reader (readers.ts) made from the tool's published syntax (the INA
// manual's EBNF, PEP's block format as PEP's own reader parses it, the Maria and PROD net languages),
// independent of the exporters, and the reachable behaviour is compared with the original net on
// random nets with read arcs. A fixed net checks the exact layout against what Snoopy writes, and
// INA's column layout against the example file in the INA manual.
import { describe, expect, it } from "vitest";
import { ArcKind, Net, NetClass, emptyNet } from "@pns/core";
import { ExportError, exportIna, exportMaria, exportMcKit, exportPep, exportProd } from "@pns/io";
import { Plain, fromPlain, lts, randomNet, withoutFreePlaces } from "./behaviour";
import { readIna, readMaria, readPep, readProd } from "./readers";

const SEEDS = Array.from({ length: 25 }, (_, i) => i + 1);

// ---- behaviour ---------------------------------------------------------------------------------

const FORMATS: [string, (n: Net) => string, (t: string) => Plain][] = [
  ["INA", exportIna, readIna],
  ["PEP", exportPep, readPep],
  ["Maria", exportMaria, readMaria],
  ["PROD", exportProd, readProd],
];

describe.each(FORMATS)("%s: the file read back behaves like the net", (_, write, read) => {
  it.each(SEEDS)("random P/T net %i", (seed) => {
    const net = randomNet(seed, "pt");
    expect(lts(fromPlain(read(write(net))))).toEqual(lts(net));
  });
  it.each(SEEDS)("random net %i with read arcs", (seed) => {
    const net = randomNet(seed, "xpt", ["read"]);
    expect(lts(fromPlain(read(write(net))))).toEqual(lts(net));
  });
  it("refuses inhibitor, reset and equal arcs, and coloured or continuous nets", () => {
    for (const kind of ["inhibitor", "reset", "equal"] as ArcKind[]) {
      let net: Net | null = null;
      for (let s = 1; !net; s++) {
        const n = randomNet(s, "xpt", [kind]);
        if (n.arcs.some((a) => a.kind === kind)) net = n;
      }
      expect(() => write(net!)).toThrow(ExportError);
    }
    for (const c of ["coloured", "continuous", "hybrid"] as NetClass[]) expect(() => write(emptyNet(c))).toThrow(ExportError);
  });
});

describe("capacities", () => {
  const capped = () => {
    const net = randomNet(3, "pt");
    net.places[0].capacity = 4;
    return net;
  };
  it("are places for the free room, so that they also hold for a tool that ignores them", () => {
    for (const [format, write, read] of FORMATS) {
      const back = read(write(capped()));
      expect(back.places.get("p1")?.cap).toBe(format === "PROD" ? undefined : 4);
      expect(withoutFreePlaces(lts(fromPlain(back))), format).toEqual(lts(capped()));
      for (const p of back.places.values()) delete p.cap;
      expect(withoutFreePlaces(lts(fromPlain(back))), format).toEqual(lts(capped()));
    }
  });
});

describe("MC-Kit", () => {
  it("writes the PEP low-level net of a 1-safe net", () => {
    const net = emptyNet("pt", "mutex");
    net.places = [
      { id: "a", name: "idle", x: 0, y: 0, marking: "1" },
      { id: "b", name: "busy", x: 50, y: 0, marking: "" },
    ];
    net.transitions = [
      { id: "t", name: "enter", x: 25, y: -20 },
      { id: "u", name: "leave", x: 25, y: 20 },
    ];
    net.arcs = [
      { id: "1", source: "a", target: "t", kind: "normal", inscription: "1" },
      { id: "2", source: "t", target: "b", kind: "normal", inscription: "1" },
      { id: "3", source: "b", target: "u", kind: "normal", inscription: "1" },
      { id: "4", source: "u", target: "a", kind: "normal", inscription: "1" },
    ];
    expect(exportMcKit(net)).toBe(exportPep(net));
    expect(lts(fromPlain(readPep(exportMcKit(net))))).toEqual(lts(net));
  });
  it("refuses nets that are not 1-safe from the start", () => {
    const net = randomNet(1, "pt");
    net.places[0].marking = "2";
    expect(() => exportMcKit(net)).toThrow(/1-safe/);
    const weighted = randomNet(2, "pt");
    weighted.arcs[0].inscription = "2";
    weighted.places.forEach((p) => (p.marking = p.marking ? "1" : ""));
    expect(() => exportMcKit(weighted)).toThrow(/1-safe/);
  });
});

// ---- layout, against Snoopy's exporters ------------------------------------------------------------

describe("the files look as Snoopy writes them", () => {
  const net = emptyNet("pt", "demo");
  net.places = [
    { id: "a", name: "p1", x: 10, y: 20, marking: "2" },
    { id: "b", name: "p2", x: 30, y: 20, marking: "" },
  ];
  net.transitions = [{ id: "t", name: "t1", x: 20, y: 40 }];
  net.arcs = [
    { id: "1", source: "a", target: "t", kind: "normal", inscription: "2" },
    { id: "2", source: "t", target: "b", kind: "normal", inscription: "1" },
  ];

  it("INA", () => {
    expect(exportIna(net)).toBe(
      [
        "P   M   PRE,POST  NETZ 0:demo",
        "  0 2     , 1: 2",
        "  1 0     1,",
        "@",
        "place nr.             name capacity time",
        "       0: p1                     oo    0",
        "       1: p2                     oo    0",
        "@",
        "trans nr.             name priority time",
        "       1: t1                      0    0",
        "@",
        "",
      ].join("\n"),
    );
  });
  it("PROD (SP_ExportProd)", () => {
    expect(exportProd(net)).toBe(
      ["#place p1    lo(<.1.>) hi(<.1.>) mk(2<.1.>)", "#place p2    lo(<.1.>) hi(<.1.>)", "", "#trans t1", "in {", "    p1: 2 <.d.>;", "}", "out {", "    p2: 1 <.d.>;", "}", "#endtr", ""].join("\n"),
    );
  });
  it("Maria (SP_ExportMaria)", () => {
    expect(exportMaria(net)).toBe(
      ["typedef struct {} t;", "t t = <t;", "", 'place "p1" t: 2#t;', 'place "p2" t;', "", 'trans "t1"', "in {", '    place "p1": 2#t;', "}", "out {", '    place "p2": 1#t;', "}", ";", ""].join("\n"),
    );
  });
  it("PEP (SP_ExportLLPEP)", () => {
    expect(exportPep(net)).toBe(["PEP", "PTNet", "FORMAT_N", "PL", '1"p1"10@20M2m2k-1', '2"p2"30@20k-1', "TR", '1"t1"20@40', "TP", "1<2", "PT", "1>1w2", ""].join("\n"));
  });
});
