// Semantic round trips: an exported model must behave like the net it came from, not just look like
// it. For every format the behaviour is compared as a labelled transition system (all reachable
// markings and every firing between them, by place and transition name):
//
// - formats Donwinne also reads (native, PNML, Snoopy, ANDL/CANDL): import(export(net)) has the
//   same transition system as net, for P/T, extended and coloured nets;
// - export-only formats (LoLA, TINA, APNN, PRISM, SBML): the text is read back by small readers
//   written here from each format's grammar, independent of Donwinne's importers, and its
//   transition system (PRISM: the CTMC's state graph from guards and updates) is compared.
//
// The nets are generated at random with a seed, conservative (every transition puts back as many
// tokens as it takes, so the state space is finite) and decorated with read, inhibitor, reset and
// equal arcs; formats that cannot express an arc kind refuse the net, which is checked too.
import { describe, expect, it } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import { ArcKind, Net, NetClass, compile, emptyNet, enabledBindings, fire, initialMarking, showBinding, showTokens } from "@pns/core";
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
// Read-only use of the editor's built-in examples, so the shipped coloured and ambient nets are covered.
import { EXAMPLES } from "../../editor/src/examples";

const parser = new DOMParser({ onError: () => {} });

// ---- the behaviour of a net ------------------------------------------------------------------

/** All reachable markings and firings, by name. Markings list non-empty places in name order. */
function lts(net: Net, maxStates = 4000): { states: string[]; edges: string[] } {
  const cn = compile(net);
  const errors = cn.problems.filter((p) => p.severity === "error");
  if (errors.length) throw new Error(errors.map((e) => e.message).join("; "));
  const slots = new Map<number, string>();
  for (const p of cn.places) if (!slots.has(p.slot)) slots.set(p.slot, p.name);
  const order = [...slots].sort((a, b) => a[1].localeCompare(b[1]));
  const key = (M: ReturnType<typeof initialMarking>) =>
    order
      .map(([s, n]) => [n, showTokens(cn, M[s])] as const)
      .filter(([, t]) => t && t !== "0")
      .map(([n, t]) => `${n}=${t}`)
      .join(",");
  const M0 = initialMarking(cn);
  const seen = new Map([[key(M0), M0]]);
  const queue = [M0];
  const edges: string[] = [];
  while (queue.length) {
    const M = queue.shift()!;
    const k = key(M);
    for (const t of cn.transitions) {
      const r = enabledBindings(cn, t.index, M);
      for (const b of r.bindings) {
        const M2 = fire(cn, t.index, b, M);
        const k2 = key(M2);
        if (!seen.has(k2)) {
          if (seen.size >= maxStates) throw new Error(`more than ${maxStates} states`);
          seen.set(k2, M2);
          queue.push(M2);
        }
        const label = Object.keys(b).length ? `${t.name}${showBinding(b)}` : t.name;
        edges.push(`${k} -${label}-> ${k2}`);
      }
    }
  }
  return { states: [...seen.keys()].sort(), edges: edges.sort() };
}

// ---- nets ------------------------------------------------------------------------------------------

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random conservative net p1..pn, t1..tm, optionally with read/inhibitor/reset/equal arcs. */
function randomNet(seed: number, netClass: NetClass, extraKinds: ArcKind[] = []): Net {
  const r = rng(seed);
  const n = 3 + Math.floor(r() * 4);
  const m = 2 + Math.floor(r() * 4);
  const net = emptyNet(netClass, `net${seed}`);
  net.places = Array.from({ length: n }, (_, i) => ({ id: `P${i}`, name: `p${i + 1}`, x: 0, y: 0, marking: r() < 0.5 ? String(1 + Math.floor(r() * 3)) : "" }));
  net.transitions = Array.from({ length: m }, (_, i) => ({ id: `T${i}`, name: `t${i + 1}`, x: 0, y: 0, ...(netClass === "stochastic" ? { rate: `MassAction(${1 + i})` } : {}) }));
  const pick = () => net.places[Math.floor(r() * n)].id;
  let arc = 0;
  for (const t of net.transitions) {
    // Take w tokens from one or two places and put w back, spread over one or two places.
    const w = 1 + Math.floor(r() * 2);
    const ins = r() < 0.5 ? [[pick(), w]] : [[pick(), 1], [pick(), w]];
    const total = ins.reduce((s, [, k]) => s + (k as number), 0);
    const a = Math.floor(r() * total);
    const outs = a > 0 && r() < 0.5 ? [[pick(), a], [pick(), total - a]] : [[pick(), total]];
    const merge = (xs: (string | number)[][]) => {
      const mm = new Map<string, number>();
      for (const [p, k] of xs) mm.set(p as string, (mm.get(p as string) ?? 0) + (k as number));
      return mm;
    };
    for (const [p, k] of merge(ins)) net.arcs.push({ id: `a${arc++}`, source: p, target: t.id, kind: "normal", inscription: String(k) });
    for (const [p, k] of merge(outs)) net.arcs.push({ id: `a${arc++}`, source: t.id, target: p, kind: "normal", inscription: String(k) });
    for (const kind of extraKinds) {
      if (r() < 0.4) continue;
      const p = pick();
      if (net.arcs.some((x) => x.source === p && x.target === t.id && x.kind === kind)) continue;
      net.arcs.push({ id: `a${arc++}`, source: p, target: t.id, kind, inscription: kind === "reset" ? "" : String(1 + Math.floor(r() * 2)) });
    }
  }
  return net;
}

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

type Arc = { place: string; w: number; kind: ArcKind };
interface Plain {
  places: Map<string, { m: number; cap?: number }>;
  transitions: Map<string, { ins: Arc[]; outs: Arc[] }>;
}

/** A Plain net as a Net, so its transition system is computed the same way. */
function fromPlain(p: Plain, netClass: NetClass = "xpt"): Net {
  const net = emptyNet(netClass, "read back");
  net.places = [...p.places].map(([name, v]) => ({ id: `p:${name}`, name, x: 0, y: 0, marking: v.m ? String(v.m) : "", ...(v.cap !== undefined ? { capacity: v.cap } : {}) }));
  net.transitions = [...p.transitions.keys()].map((name) => ({ id: `t:${name}`, name, x: 0, y: 0 }));
  let i = 0;
  for (const [t, { ins, outs }] of p.transitions) {
    for (const a of ins) net.arcs.push({ id: `a${i++}`, source: `p:${a.place}`, target: `t:${t}`, kind: a.kind, inscription: a.kind === "reset" ? "" : String(a.w) });
    for (const a of outs) net.arcs.push({ id: `a${i++}`, source: `t:${t}`, target: `p:${a.place}`, kind: "normal", inscription: String(a.w) });
  }
  return net;
}

/** LoLA 2: PLACE a, b; SAFE k: c;  MARKING a : 1;  TRANSITION t CONSUME a : 1; PRODUCE b : 1; */
function readLola(text: string): Plain {
  const src = text.replace(/\{[^}]*\}/g, " ");
  const out: Plain = { places: new Map(), transitions: new Map() };
  const placeDecl = /PLACE([^;]*(?:;\s*SAFE\s+\d+\s*:[^;]*)*);/.exec(src)![1];
  let cap: number | undefined;
  for (const part of placeDecl.split(";")) {
    const m = /^\s*SAFE\s+(\d+)\s*:(.*)$/.exec(part);
    const names = (m ? m[2] : part).split(",").map((s) => s.trim()).filter(Boolean);
    cap = m ? Number(m[1]) : undefined;
    for (const n of names) out.places.set(n, { m: 0, ...(cap !== undefined ? { cap } : {}) });
  }
  const pairs = (s: string) =>
    s
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => {
        const [p, w] = x.split(":").map((y) => y.trim());
        return [p, Number(w)] as const;
      });
  for (const [p, w] of pairs(/MARKING([^;]*);/.exec(src)![1])) out.places.get(p)!.m = w;
  const tre = /TRANSITION\s+(\S+)\s+CONSUME([^;]*);\s*PRODUCE([^;]*);/g;
  let m: RegExpExecArray | null;
  while ((m = tre.exec(src)))
    out.transitions.set(m[1], {
      ins: pairs(m[2]).map(([place, w]) => ({ place, w, kind: "normal" })),
      outs: pairs(m[3]).map(([place, w]) => ({ place, w, kind: "normal" })),
    });
  return out;
}

/** TINA .net: tr t [I] p*2 q?1 r?-1 -> s*3 ;  pl p (2) */
function readTina(text: string): Plain {
  const out: Plain = { places: new Map(), transitions: new Map() };
  for (const line of text.split("\n")) {
    const pl = /^pl\s+(\S+)(?:\s+\((\d+)\))?/.exec(line);
    if (pl) out.places.set(pl[1], { m: Number(pl[2] ?? 0) });
  }
  for (const line of text.split("\n")) {
    const tr = /^tr\s+(\S+)\s*(?:[[\]][^[\]]*[[\]])?\s*(.*?)\s*->\s*(.*)$/.exec(line);
    if (!tr) continue;
    const ins: Arc[] = [];
    for (const tok of tr[2].split(/\s+/).filter(Boolean)) {
      const x = /^([^*?]+)(?:\*(\d+)|\?(-?)(\d+))?$/.exec(tok)!;
      if (x[4] !== undefined) ins.push({ place: x[1], w: Number(x[4]), kind: x[3] ? "inhibitor" : "read" });
      else ins.push({ place: x[1], w: Number(x[2] ?? 1), kind: "normal" });
    }
    const outs: Arc[] = tr[3]
      .split(/\s+/)
      .filter(Boolean)
      .map((tok) => {
        const x = /^([^*]+)(?:\*(\d+))?$/.exec(tok)!;
        return { place: x[1], w: Number(x[2] ?? 1), kind: "normal" };
      });
    out.transitions.set(tr[1], { ins, outs });
  }
  return out;
}

/** APNN: \place{P_0}{\name{a} \init{3}} \transition{T_0}{\name{t}} \arc{A}{\from{P_0} \to{T_0} \weight{1} \type{ordinary}} */
function readApnn(text: string): Plain {
  const out: Plain = { places: new Map(), transitions: new Map() };
  const placeName = new Map<string, string>();
  const transName = new Map<string, string>();
  for (const m of text.matchAll(/\\place\{([^}]*)\}\{\\name\{([^}]*)\}\s*\\init\{(\d+)\}/g)) {
    placeName.set(m[1], m[2]);
    out.places.set(m[2], { m: Number(m[3]) });
  }
  for (const m of text.matchAll(/\\transition\{([^}]*)\}\{\\name\{([^}]*)\}/g)) {
    transName.set(m[1], m[2]);
    out.transitions.set(m[2], { ins: [], outs: [] });
  }
  const KIND: Record<string, ArcKind> = { ordinary: "normal", readarc: "read", inhibitor: "inhibitor", resetarc: "reset", equalarc: "equal" };
  for (const m of text.matchAll(/\\arc\{[^}]*\}\{\\from\{([^}]*)\}\s*\\to\{([^}]*)\}\s*\\weight\{(\d+)\}\s*\\type\{(\w+)\}/g)) {
    const w = Number(m[3]);
    if (placeName.has(m[1])) out.transitions.get(transName.get(m[2])!)!.ins.push({ place: placeName.get(m[1])!, w, kind: KIND[m[4]] });
    else out.transitions.get(transName.get(m[1])!)!.outs.push({ place: placeName.get(m[2])!, w, kind: "normal" });
  }
  return out;
}

/** SBML level 2: species with initialAmount, reactions with reactants and products. */
function readSbml(text: string): Plain {
  const doc = parser.parseFromString(text, "text/xml");
  const out: Plain = { places: new Map(), transitions: new Map() };
  const els = (tag: string, root: { getElementsByTagName(t: string): ArrayLike<Element> } = doc as unknown as Element) => Array.from(root.getElementsByTagName(tag));
  for (const s of els("species")) out.places.set(s.getAttribute("id")!, { m: Number(s.getAttribute("initialAmount") ?? 0) });
  for (const r of els("reaction")) {
    const refs = (list: string) => els(list, r).flatMap((l) => els("speciesReference", l)).map((x) => ({ place: x.getAttribute("species")!, w: Number(x.getAttribute("stoichiometry") ?? 1), kind: "normal" as ArcKind }));
    out.transitions.set(r.getAttribute("id")!, { ins: refs("listOfReactants"), outs: refs("listOfProducts") });
  }
  return out;
}

/**
 * PRISM CTMC, interpreted directly: integer variables with init values; a command
 * [t] guard -> rate : (x' = e) & ... is enabled when its guard holds and moves to the updated state.
 */
function prismLts(text: string): { states: string[]; edges: string[] } {
  const consts = new Map<string, number>();
  for (const m of text.matchAll(/const\s+(?:int|double)\s+(\w+)\s*=\s*([^;]+);/g)) consts.set(m[1], Number(m[2]));
  const vars: string[] = [];
  const init: number[] = [];
  for (const m of text.matchAll(/^\s*(\w+)\s*:\s*\[[^\]]*\]\s*init\s+(\d+);/gm)) {
    vars.push(m[1]);
    init.push(Number(m[2]));
  }
  const cmds = [...text.matchAll(/^\s*\[(\w*)\]\s*(.*?)\s*->\s*.*?\s:\s*(\(.*\));?\s*$/gm)].map((m) => ({
    label: m[1],
    guard: m[2],
    updates: [...m[3].matchAll(/\((\w+)'\s*=\s*([^)]*)\)/g)].map((u) => [u[1], u[2]] as const),
  }));
  // Integer arithmetic and comparisons over variables and constants: a small recursive descent.
  const evalExpr = (src: string, env: Map<string, number>): number => {
    const toks = src.match(/\d+(?:\.\d+)?|\w+|>=|<=|!=|[-+*/()<>=&|!]/g) ?? [];
    let i = 0;
    const peek = () => toks[i];
    const atom = (): number => {
      const t = toks[i++];
      if (t === "(") {
        const v = or();
        i++;
        return v;
      }
      if (t === "-") return -atom();
      if (t === "!") return atom() ? 0 : 1;
      if (/^\d/.test(t)) return Number(t);
      if (t === "true") return 1;
      if (t === "false") return 0;
      const v = env.get(t) ?? consts.get(t);
      if (v === undefined) throw new Error(`unknown ${t}`);
      return v;
    };
    const mul = (): number => {
      let v = atom();
      while (peek() === "*" || peek() === "/") v = toks[i++] === "*" ? v * atom() : v / atom();
      return v;
    };
    const add = (): number => {
      let v = mul();
      while (peek() === "+" || peek() === "-") v = toks[i++] === "+" ? v + mul() : v - mul();
      return v;
    };
    const cmp = (): number => {
      const a = add();
      const op = peek();
      if (!["<", "<=", ">", ">=", "=", "!="].includes(op)) return a;
      i++;
      const b = add();
      return Number(op === "<" ? a < b : op === "<=" ? a <= b : op === ">" ? a > b : op === ">=" ? a >= b : op === "=" ? a === b : a !== b);
    };
    const and = (): number => {
      let v = cmp();
      while (peek() === "&") {
        i++;
        const w = cmp();
        v = Number(!!v && !!w);
      }
      return v;
    };
    const or = (): number => {
      let v = and();
      while (peek() === "|") {
        i++;
        const w = and();
        v = Number(!!v || !!w);
      }
      return v;
    };
    return or();
  };
  const key = (s: number[]) =>
    vars
      .map((v, j) => [v.replace(/_$/, ""), s[j]] as const)
      .filter(([, n]) => n)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([v, n]) => `${v}=${n}`)
      .join(",");
  const seen = new Map([[key(init), init]]);
  const queue = [init];
  const edges: string[] = [];
  while (queue.length) {
    const s = queue.shift()!;
    const env = new Map(vars.map((v, j) => [v, s[j]]));
    for (const c of cmds) {
      if (!evalExpr(c.guard, env)) continue;
      const next = s.slice();
      for (const [v, e] of c.updates) next[vars.indexOf(v)] = evalExpr(e, env);
      const k2 = key(next);
      if (!seen.has(k2)) {
        seen.set(k2, next);
        queue.push(next);
      }
      edges.push(`${key(s)} -${c.label}-> ${k2}`);
    }
  }
  return { states: [...seen.keys()].sort(), edges: edges.sort() };
}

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
    ["SBML", "stochastic", [], exportSbml, (t) => lts(fromPlain(readSbml(t)))],
    ["PRISM", "stochastic", ["read", "inhibitor", "reset", "equal"], exportPrism, prismLts],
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
    const stoch = (kind: ArcKind) => ({ ...withKind(kind), netClass: "stochastic" as NetClass });
    // SBML reactions have no inhibitor, reset or equal arcs.
    for (const k of ["inhibitor", "reset", "equal"] as ArcKind[]) {
      const text = tryExport(() => exportSbml(stoch(k)));
      if (text !== null) expect(lts(fromPlain(readSbml(text)))).toEqual(lts(stoch(k)));
    }
  });
});
