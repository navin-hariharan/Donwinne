// Exports for the classic analysis tools INA, PROD, Maria, PEP and MC-Kit (Snoopy's export list).
//
// Each file is read back by a small reader written here from the tool's published syntax (the INA
// manual's EBNF, PEP's block format as PEP's own reader parses it, the Maria and PROD net languages),
// independent of the exporters, and the reachable behaviour is compared with the original net on
// random nets with read arcs. A fixed net checks the exact layout against what Snoopy writes, and
// INA's column layout against the example file in the INA manual.
import { describe, expect, it } from "vitest";
import { ArcKind, Net, NetClass, emptyNet } from "@pns/core";
import { ExportError, exportIna, exportMaria, exportMcKit, exportPep, exportProd } from "@pns/io";
import { Arc, Plain, fromPlain, lts, randomNet } from "./behaviour";

const SEEDS = Array.from({ length: 25 }, (_, i) => i + 1);

function plain(): Plain {
  return { places: new Map(), transitions: new Map() };
}
function trans(p: Plain, t: string) {
  if (!p.transitions.has(t)) p.transitions.set(t, { ins: [], outs: [] });
  return p.transitions.get(t)!;
}
const arc = (place: string, w: number): Arc => ({ place, w, kind: "normal" });

// ---- INA (.pnt), from the EBNF of the INA manual, sec. 2.3.4 -----------------------------------

function readIna(text: string): Plain {
  const lines = text.replace(/\n$/, "").split("\n");
  let i = 0;
  const header = /^P {3}M {3}PRE,POST {2}NETZ (\d+)(?::(\S+))?$/.exec(lines[i++]);
  if (!header) throw new Error(`bad header: ${lines[0]}`);
  const struct: { nr: number; tokens: number; pre: [number, number][]; post: [number, number][] }[] = [];
  const list = (s: string) => [...s.matchAll(/(\d+)(?:: (\d+))?/g)].map((m) => [Number(m[1]), m[2] ? Number(m[2]) : 1] as [number, number]);
  for (; lines[i] !== "@"; i++) {
    const m = /^ *(\d+) (\d+) {4}(.*)$/.exec(lines[i]);
    if (!m) throw new Error(`bad place line: ${lines[i]}`);
    const [pre, post = ""] = m[3].split(",");
    struct.push({ nr: Number(m[1]), tokens: Number(m[2]), pre: list(pre), post: list(post) });
  }
  i++;
  if (lines[i++] !== "place nr.             name capacity time") throw new Error("bad place header");
  const places = new Map<number, { name: string; cap?: number }>();
  for (; lines[i] !== "@"; i++) {
    const m = /^ *(\d+): (.{16}) +(oo|\d+) +(\d+)$/.exec(lines[i]);
    if (!m) throw new Error(`bad place data: ${lines[i]}`);
    places.set(Number(m[1]), { name: m[2].trim(), cap: m[3] === "oo" ? undefined : Number(m[3]) });
  }
  i++;
  if (lines[i++] !== "trans nr.             name priority time") throw new Error("bad transition header");
  const transNames = new Map<number, string>();
  for (; lines[i] !== "@"; i++) {
    const m = /^ *(\d+): (.{16}) +(\d+) +(\d+)$/.exec(lines[i]);
    if (!m) throw new Error(`bad transition data: ${lines[i]}`);
    transNames.set(Number(m[1]), m[2].trim());
  }
  if (i !== lines.length - 1) throw new Error("text after the last section");
  const p = plain();
  for (const t of transNames.values()) trans(p, t);
  for (const s of struct) {
    const info = places.get(s.nr)!;
    p.places.set(info.name, { m: s.tokens, cap: info.cap });
    for (const [t, w] of s.pre) trans(p, transNames.get(t)!).outs.push(arc(info.name, w));
    for (const [t, w] of s.post) trans(p, transNames.get(t)!).ins.push(arc(info.name, w));
  }
  return p;
}

// ---- PEP low-level net, parsed the way PEP's reader (readpep.c) does ---------------------------

function readPep(text: string): Plain {
  // "%" starts a comment that runs to the end of the line.
  const lines = text.split("\n").map((l) => l.replace(/%.*$/, "").trim()).filter(Boolean);
  if (lines[0] !== "PEP" || !["PTNet", "PetriBox"].includes(lines[1]) || !lines[2].startsWith("FORMAT_N")) throw new Error("bad header");
  const blocks = new Map<string, string[]>();
  let current = "";
  for (const l of lines.slice(3)) {
    if (/^[A-Z][A-Z]/.test(l)) {
      current = l;
      blocks.set(l, []);
    } else blocks.get(current)!.push(l);
  }
  for (const b of ["PL", "TR", "TP", "PT"]) if (!blocks.has(b)) throw new Error(`block ${b} missing`);
  const p = plain();
  const placeNames = new Map<number, string>();
  blocks.get("PL")!.forEach((l, k) => {
    const m = /^(\d+)"([^"]*)"(-?\d+)@(-?\d+)(.*)$/.exec(l);
    if (!m) throw new Error(`bad place: ${l}`);
    if (Number(m[1]) !== k + 1) throw new Error("places must be numbered 1, 2, ...");
    const marking = /M(\d+)/.exec(m[5]);
    const cap = /k(-?\d+)/.exec(m[5]);
    placeNames.set(Number(m[1]), m[2]);
    p.places.set(m[2], { m: marking ? Number(marking[1]) : 0, cap: cap && Number(cap[1]) >= 0 ? Number(cap[1]) : undefined });
  });
  const transNames = new Map<number, string>();
  blocks.get("TR")!.forEach((l, k) => {
    const m = /^(\d+)"([^"]*)"(-?\d+)@(-?\d+)$/.exec(l);
    if (!m || Number(m[1]) !== k + 1) throw new Error(`bad transition: ${l}`);
    transNames.set(Number(m[1]), m[2]);
    trans(p, m[2]);
  });
  for (const l of blocks.get("TP")!) {
    const m = /^(\d+)<(\d+)(?:w(\d+))?$/.exec(l);
    if (!m) throw new Error(`bad TP arc: ${l}`);
    trans(p, transNames.get(Number(m[1]))!).outs.push(arc(placeNames.get(Number(m[2]))!, m[3] ? Number(m[3]) : 1));
  }
  for (const l of blocks.get("PT")!) {
    const m = /^(\d+)>(\d+)(?:w(\d+))?$/.exec(l);
    if (!m) throw new Error(`bad PT arc: ${l}`);
    trans(p, transNames.get(Number(m[2]))!).ins.push(arc(placeNames.get(Number(m[1]))!, m[3] ? Number(m[3]) : 1));
  }
  return p;
}

// ---- Maria, from the net description language (Maria manual, ch. 1) ---------------------------

function readMaria(text: string): Plain {
  const src = text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  if (!/typedef\s+struct\s*\{\s*\}\s*t\s*;/.test(src) || !/\bt\s+t\s*=\s*<t\s*;/.test(src)) throw new Error("black token type missing");
  const p = plain();
  for (const m of src.matchAll(/place\s+"([^"]+)"\s*(?:\(0\.\.(\d+)\)\s*)?t\s*(?::\s*(\d+)#t\s*)?;/g)) p.places.set(m[1], { m: m[3] ? Number(m[3]) : 0, cap: m[2] ? Number(m[2]) : undefined });
  const body = src.slice(src.search(/\btrans\b/) >= 0 ? src.search(/\btrans\b/) : src.length);
  for (const m of body.matchAll(/trans\s+"([^"]+)"\s*((?:(?:in|out)\s*\{[^}]*\}\s*)*);/g)) {
    const t = trans(p, m[1]);
    for (const part of m[2].matchAll(/(in|out)\s*\{([^}]*)\}/g))
      for (const a of part[2].matchAll(/place\s+"([^"]+)"\s*:\s*(\d+)#t\s*;/g)) (part[1] === "in" ? t.ins : t.outs).push(arc(a[1], Number(a[2])));
  }
  const left = body.replace(/trans\s+"([^"]+)"\s*((?:(?:in|out)\s*\{[^}]*\}\s*)*);/g, "").trim();
  if (left) throw new Error(`unparsed: ${left}`);
  return p;
}

// ---- PROD ------------------------------------------------------------------------------------------

function readProd(text: string): Plain {
  const p = plain();
  let t: ReturnType<typeof trans> | null = null;
  let side: "in" | "out" | null = null;
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (!l) continue;
    let m: RegExpExecArray | null;
    if ((m = /^#place (\w+)\s+lo\(<\.1\.>\) hi\(<\.1\.>\)(?: mk\((\d+)<\.1\.>\))?$/.exec(l))) p.places.set(m[1], { m: m[2] ? Number(m[2]) : 0 });
    else if ((m = /^#trans (\w+)$/.exec(l))) t = trans(p, m[1]);
    else if (l === "in {" || l === "out {") side = l === "in {" ? "in" : "out";
    else if (l === "}") side = null;
    else if ((m = /^(\w+): (\d+) <\.d\.>;$/.exec(l)) && t && side) (side === "in" ? t.ins : t.outs).push(arc(m[1], Number(m[2])));
    else if (l === "#endtr") t = null;
    else throw new Error(`unparsed line: ${l}`);
  }
  return p;
}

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
  it("INA, PEP and Maria keep them", () => {
    for (const [, write, read] of FORMATS.slice(0, 3)) {
      const back = read(write(capped()));
      expect(back.places.get("p1")?.cap).toBe(4);
      expect(lts(fromPlain(back))).toEqual(lts(capped()));
    }
  });
  it("PROD has none, so it refuses a net with one", () => {
    expect(() => exportProd(capped())).toThrow(/PROD has no place capacities/);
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
