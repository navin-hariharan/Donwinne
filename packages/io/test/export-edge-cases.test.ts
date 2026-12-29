// Cases in which one of the formats that are only written once lost something, or meant another net
// than the one that was exported. The files are read back by the readers in readers.ts.
import { describe, expect, it } from "vitest";
import { ArcKind, Net, NetClass, compile, emptyNet, initialMarking } from "@pns/core";
import {
  ExportError,
  exportAndl,
  exportApnn,
  exportCsvDeclarations,
  exportIna,
  exportLola,
  exportMaria,
  exportMcKit,
  exportPep,
  exportPnml,
  exportPrism,
  exportProd,
  exportSbml,
  exportTina,
} from "@pns/io";
import { simulate, traceToCsv } from "@pns/sim";
import { Plain, fromPlain, lts, randomNet, rng, withoutFreePlaces } from "./behaviour";
import { prismLts, readApnn, readIna, readLola, readMaria, readPep, readPrism, readProd, readSbml, readTina, sbmlLts } from "./readers";

const SEEDS = Array.from({ length: 25 }, (_, i) => i + 1);

type P = [name: string, marking: string, extra?: Partial<Net["places"][number]>];
type T = [name: string, extra?: Partial<Net["transitions"][number]>];
type A = [source: string, target: string, inscription?: string, kind?: ArcKind];

/** A net whose nodes have their names as ids. */
function net(netClass: NetClass, places: P[], transitions: T[], arcs: A[], constants: Record<string, string> = {}): Net {
  const out = emptyNet(netClass, "n");
  out.places = places.map(([name, marking, extra]) => ({ id: name, name, x: 0, y: 0, marking, ...extra }));
  out.transitions = transitions.map(([name, extra]) => ({ id: name, name, x: 0, y: 0, ...extra }));
  out.arcs = arcs.map(([source, target, inscription = "1", kind = "normal"], i) => ({ id: `a${i}`, source, target, inscription, kind }));
  out.declarations.constants = Object.entries(constants).map(([name, value]) => ({ name, value }));
  return out;
}

function warningsOf(write: (warn: (w: string) => void) => unknown): string[] {
  const out: string[] = [];
  write((w) => out.push(w));
  return out;
}

/** The capacity of about half of the places is one or two above their marking. */
function limited(n: Net, seed: number): Net {
  const r = rng(seed * 7919);
  for (const p of n.places) if (r() < 0.6) p.capacity = Number(p.marking || 0) + 1 + Math.floor(r() * 2);
  return n;
}

const ORDINARY: [string, (n: Net) => string, (t: string) => Plain][] = [
  ["LoLA", (n) => exportLola(n), readLola],
  ["TINA", (n) => exportTina(n), readTina],
  ["INA", (n) => exportIna(n), readIna],
  ["PROD", (n) => exportProd(n), readProd],
  ["Maria", (n) => exportMaria(n), readMaria],
  ["PEP", (n) => exportPep(n), readPep],
];

describe("capacities", () => {
  describe.each(ORDINARY)("%s", (format, write, read) => {
    it.each(SEEDS)("random net %i keeps its behaviour, whether or not the tool obeys capacities", (seed) => {
      const n = limited(randomNet(seed, "xpt", format === "TINA" ? ["read", "inhibitor", "equal"] : ["read"]), seed);
      const want = lts(n);
      const file = read(write(n));
      const found = lts(fromPlain(file));
      expect(withoutFreePlaces(found)).toEqual(want);
      for (const p of file.places.values()) delete p.cap;
      expect(withoutFreePlaces(lts(fromPlain(file)))).toEqual(want);
      // What the file promises about the greatest number of tokens is true.
      for (const state of found.states)
        for (const [, p, tokens] of state.matchAll(/(\w+)=(\d+)/g)) expect(Number(tokens)).toBeLessThanOrEqual(file.places.get(p)!.safe ?? Infinity);
    });
  });

  it.each(SEEDS)("random stochastic net %i keeps its behaviour in SBML, PRISM and APNN", (seed) => {
    const n = limited(randomNet(seed, "stochastic", ["read", "inhibitor", "equal"]), seed);
    expect(sbmlLts(exportSbml(n))).toEqual(lts(n));
    expect(prismLts(exportPrism(n))).toEqual(lts(n));
    expect(lts(fromPlain(readApnn(exportApnn(n))))).toEqual(lts(n));
  });

  it("of 1 are places in MC-Kit, and larger ones are of no concern to a net that is 1-safe", () => {
    const n = net("pt", [["p", "1"], ["q", "", { capacity: 1 }], ["r", "", { capacity: 3 }]], [["t"], ["u"]], [["p", "t"], ["t", "q"], ["t", "p"], ["q", "u"], ["u", "r"]]);
    const file = readPep(exportMcKit(n));
    expect([...file.places.keys()]).toEqual(["p", "q", "r", "q_free"]);
    expect(file.transitions.get("t")!.ins.map((a) => a.place)).toEqual(["p", "q_free"]);
  });

  it("of the copies of a logical place are one: the smallest", () => {
    const n = net("pt", [["p", "", { capacity: 5, logical: true }]], [["t"]], [["t", "p"]]);
    n.places.push({ ...n.places[0], id: "copy", capacity: 2 });
    for (const [format, write, read] of ORDINARY) expect(lts(fromPlain(read(write(n)))).states.length, format).toBe(3);
    expect(exportApnn(n)).toContain("\\capacity{2}");
  });

  it("are not exceeded by the marking", () => {
    const n = net("pt", [["p", "3", { capacity: 2 }]], [["t"]], [["p", "t"]]);
    for (const [, write] of ORDINARY) expect(() => write(n)).toThrow('The marking of "p" (3) exceeds its capacity 2.');
  });
});

describe("arcs", () => {
  const contradiction = net("stochastic", [["p", "2"], ["q", "3"], ["r", ""]], [["t"], ["u"]], [["p", "t", "2", "equal"], ["p", "t", "3", "equal"], ["t", "r"], ["q", "u", "3", "equal"], ["q", "u", "2", "equal"], ["u", "r"]]);
  it("that ask for two numbers of tokens at once are never satisfied", () => {
    const want = lts(contradiction);
    expect(want.edges).toEqual([]);
    expect(lts(fromPlain(readTina(exportTina(contradiction))))).toEqual(want);
    expect(lts(fromPlain(readApnn(exportApnn(contradiction))))).toEqual(want);
    expect(prismLts(exportPrism(contradiction))).toEqual(want);
    expect(sbmlLts(exportSbml(contradiction))).toEqual(want);
  });

  it("of weight 0 have no effect, but an equal arc of weight 0 asks for an empty place", () => {
    const n = net("stochastic", [["p", "1"], ["q", ""], ["r", ""]], [["t"], ["u"]], [["p", "t", "0", "inhibitor"], ["p", "t", "0"], ["q", "t", "0", "read"], ["t", "r", "0"], ["p", "u", "0", "equal"], ["q", "u", "0", "equal"]]);
    const want = lts(n);
    expect(want.edges).toHaveLength(1);
    expect(lts(fromPlain(readTina(exportTina(n))))).toEqual(want);
    expect(lts(fromPlain(readApnn(exportApnn(n))))).toEqual(want);
    expect(prismLts(exportPrism(n))).toEqual(want);
    expect(sbmlLts(exportSbml(n))).toEqual(want);
    expect(exportApnn(n)).toContain("\\weight{0} \\type{equalarc}");
    expect(exportApnn(n).match(/\\arc/g)).toHaveLength(2);
  });
});

describe("the times of TINA", () => {
  const timed = (...intervals: [string, string][]) => net("timed", [["p", "1"]], intervals.map((interval, i): T => [`t${i}`, { interval }]), intervals.map((_, i): A => ["p", `t${i}`]), { late: "2.4" });
  const times = (n: Net) => [...exportTina(n).matchAll(/\[(\S+)/g)].map((m) => m[1]);

  it("are whole numbers", () => {
    expect(times(timed(["1", "3"], ["0", "inf"], ["2", "inf"]))).toEqual(["1,3]", "2,w["]);
    expect(times(timed(["0.5", "late"], ["1", "inf"]))).toEqual(["5,24]", "10,w["]);
    expect(times(timed(["0.25", "0.5"], ["0", "inf"], ["1", "1"]))).toEqual(["1,2]", "4,4]"]);
    expect(times(timed(["4", "8"]))).toEqual(["4,8]"]);
    expect(times(timed(["1/3 * 3", "2"]))).toEqual(["1,2]"]);
  });

  it("come with a word about the unit of time if it changed", () => {
    expect(warningsOf((w) => exportTina(timed(["0.5", "late"]), w))).toEqual(["TINA only knows whole numbers as times, so all times in the file were multiplied by 10."]);
    expect(warningsOf((w) => exportTina(timed(["1", "2"]), w))).toEqual([]);
  });

  it("are refused if no unit makes them whole", () => {
    expect(() => exportTina(timed(["1/3", "1"]))).toThrow(/more than six digits after the point/);
    expect(() => exportTina(timed(["-1", "1"]))).toThrow('The earliest firing time of "t0" is negative.');
    expect(() => exportTina(timed(["late", "2"]))).toThrow('The firing interval of "t0" ends before it starts.');
  });
});

describe("names", () => {
  it("are no words of LoLA's formulas, or of PROD and C", () => {
    const n = net("pt", [["AND", "1"], ["FIREABLE", ""], ["in", "1"], ["int", ""], ["while", ""]], [["EF"], ["if"]], [["AND", "EF"], ["EF", "FIREABLE"], ["in", "if"], ["if", "int"], ["if", "while"]]);
    const lola = readLola(exportLola(n));
    expect([...lola.places.keys(), ...lola.transitions.keys()]).toEqual(["AND_", "FIREABLE_", "in", "int_", "while", "EF_", "if"]);
    const prod = readProd(exportProd(n));
    expect([...prod.places.keys(), ...prod.transitions.keys()]).toEqual(["AND", "FIREABLE", "in_", "int_", "while_", "EF", "if_"]);
  });

  it("stay different when INA cuts them to 16 characters", () => {
    const names = ["a_very_long_place_name", "a_very_long_place_nice", "a_very_long_pl_2", "a_very_long_place"];
    const file = readIna(exportIna(net("pt", names.map((name): P => [name, "1"]), [], [])));
    expect(file.places.size).toBe(4);
    expect(Math.max(...[...file.places.keys()].map((name) => name.length))).toBeLessThanOrEqual(16);
  });

  it("of many nodes can be the same without taking long", { timeout: 5000 }, () => {
    const n = emptyNet("pt", "big");
    n.places = Array.from({ length: 20000 }, (_, i) => ({ id: `p${i}`, name: "a_very_long_place_name", x: 0, y: 0, marking: "" }));
    n.transitions = [{ id: "t", name: "t", x: 0, y: 0 }];
    // All arcs of one place are in one line of the file.
    n.arcs = Array.from({ length: 20000 }, (_, i) => ({ id: `a${i}`, source: "t", target: `p${i}`, inscription: "1", kind: "normal" }));
    expect(readIna(exportIna(n)).places.size).toBe(20000);
  });

  it("of many transitions do not slow any format down", { timeout: 60000 }, () => {
    const n = emptyNet("stochastic", "ring");
    const N = 10000;
    n.places = Array.from({ length: N }, (_, i) => ({ id: `p${i}`, name: `P${i}`, x: 0, y: 0, marking: "1", ...(i % 3 ? {} : { capacity: 3 }) }));
    n.transitions = Array.from({ length: N }, (_, i) => ({ id: `t${i}`, name: `T${i}`, x: 0, y: 0, rate: "MassAction(2)" }));
    n.arcs = n.places.flatMap((p, i) => [{ id: `a${i}`, source: p.id, target: `t${i}`, kind: "normal" as const, inscription: "1" }, { id: `b${i}`, source: `t${i}`, target: `p${(i + 1) % N}`, kind: "normal" as const, inscription: "1" }]);
    for (const write of [...ORDINARY.map((f) => f[1]), exportApnn, exportPrism, exportSbml, exportAndl]) {
      const start = performance.now();
      write(n);
      expect(performance.now() - start).toBeLessThan(2500);
    }
  });

  it("are used once in PRISM and SBML, also for the net, its functions and its observers", () => {
    const n = net("stochastic", [["n", "1"], ["Max", ""], ["f", "2"], ["compartment", ""]], [["o", { rate: "f(n)" }]], [["n", "o"], ["o", "Max"]], { "total": "3" });
    n.declarations.functions = [{ name: "f", params: ["x"], body: "2 * x" }];
    n.declarations.observers = [{ name: "o", kind: "place", expression: "n + f" }, { name: "total", kind: "place", expression: "total" }];
    const prism = readPrism(exportPrism(n));
    expect(prism.variables.map((v) => [v.name, v.greatest])).toEqual([["n", 3], ["Max", 3], ["f", 3], ["compartment", 3]]);
    expect(prism.formulas.get("o_2")!({ n: 1, Max: 0, f: 2, compartment: 0 })).toBe(3);
    expect(prism.formulas.get("total_2")!({ n: 1, Max: 0, f: 2, compartment: 0 })).toBe(3);
    const sbml = readSbml(exportSbml(n)); // checks that no id is used twice
    expect(sbml.definitions).toEqual(["f_2"]);
    expect(sbml.rules.get("o_2")!({ n: 1, Max: 0, f: 2, compartment_: 0 })).toBe(3);
    expect(sbml.reactions[0].law!({ n: 1, Max: 0, f: 2, compartment_: 0 })).toBe(2);
  });
});

describe("PEP", () => {
  it("has no negative positions", () => {
    const n = net("pt", [["p", "1", { x: -40, y: 10 }], ["q", "", { x: 60, y: 20 }]], [["t", { x: 5, y: -30 }]], [["p", "t"], ["t", "q"]]);
    expect(exportPep(n)).toContain('PL\n1"p"0@40M1m1k-1\n2"q"100@50k-1\nTR\n1"t"45@0\n');
  });
});

// ---- rates ------------------------------------------------------------------------------------------

/** The frequency of a transition of a stochastic net in its initial marking, and the values of its other observers. */
function atStart(n: Net, transitions: string[]): { hazards: number[]; observers: number[] } {
  const more = transitions.map((t, i) => ({ name: `hazard${i}`, kind: "transition" as const, expression: t }));
  const own = n.declarations.observers ?? [];
  const trace = simulate({ ...n, declarations: { ...n.declarations, observers: [...own, ...more] } }, { end: 1e-12, points: 2, seed: 1 });
  const values = trace.observers.map((o) => o.values[0]);
  return { hazards: values.slice(own.length), observers: values.slice(0, own.length) };
}

/** A random expression over the places p and q, the constants k, w and yes, and the function f. */
function expression(r: () => number, depth: number, trigonometry: boolean): string {
  const pick = <X>(xs: X[]) => xs[Math.floor(r() * xs.length)];
  if (depth === 0 || r() < 0.15) return pick(["p", "p", "q", "q", "k", "w", "yes", "2", "0.25", "7", "1e-7", "3e9"]);
  const e = () => expression(r, depth - 1, trigonometry);
  // PRISM's whole numbers have 32 bits, and so do the results of its floor.
  const small = () => `min(1000, max(0 - 1000, ${e()}))`;
  const c = (): string => pick([() => `${e()} > ${e()}`, () => `${e()} <= ${e()}`, () => `p = q`, () => `not (${e()} >= 3)`, () => `(p < 3 and q <> 2)`, () => `(${e()} > 1 or p >= w)`, () => "yes", () => e()])();
  return pick([
    () => `(${e()} + ${e()})`,
    () => `(${e()} - ${e()})`,
    () => `${e()} * ${e()}`,
    () => `(${e()}) * p * (q - 1)`,
    () => `(${e()}) / (1 + abs(${e()}))`,
    () => `-(${e()})`,
    () => `(${e()})^2`,
    () => `pow(p, ${pick(["3", "w", "0 - w", "0.5", "6"])})`,
    () => `2^(1 - p)`,
    () => `${small()} % (w + p)`,
    () => `(p * 3 + q) % w`,
    () => `(0 - p) % w`,
    () => `min(${e()}, ${e()})`,
    () => `max(${e()}, ${e()}, p)`,
    () => `abs(${e()})`,
    () => `sign(${e()})`,
    () => `sqrt(abs(${e()}))`,
    () => `exp(0 - abs(${e()}))`,
    () => `${pick(["log", "ln", "log10", "log2"])}(1 + abs(${e()}))`,
    () => `${pick(["floor", "ceil", "round"])}(${small()} / 3)`,
    () => `div(${small()}, w + 1)`,
    () => `(p * 3e9 + q) % (w * 2000)`,
    () => `sqr(${e()})`,
    () => `when(${c()}, ${e()})`,
    () => `(${c()}) * 2`,
    () => `binomial(${pick(["p", "p + q", "q - 1", "p / 2"])}, ${pick(["0", "1", "w", "3"])})`,
    () => `f(${e()}, ${e()})`,
    () => `tanh(${small()} / 9)`,
    ...(trigonometry ? [() => `${pick(["sin", "cos", "tan", "atan", "asin", "acos"])}(${small()} / 1000)`, () => `sinh(p / 9)`, () => `cosh(q / 9)`] : []),
  ])();
}

function close(found: number, want: number, what: string) {
  const scale = Math.max(1e-6, Math.abs(want));
  expect(Math.abs(found - want) / scale, `${what}: ${found} instead of ${want}`).toBeLessThan(1e-9);
}

describe("rates and observers mean the same in PRISM and SBML as in a simulation", () => {
  const RATE = ["MassAction(E)", "BioMassAction(abs(E))", "2 * MassAction(k) + E", "BioLevelInterpretation(k, 5)", "MichaelisMenten(k, w)", "MichaelisMenten(k, E)", "E", "E"];
  it.each(Array.from({ length: 40 }, (_, i) => i))("random expressions, part %i", (part) => {
    let compared = 0;
    for (let i = 0; i < 12; i++) {
      const r = rng(part * 1000 + i);
      const e = () => expression(r, 1 + Math.floor(r() * 3), false);
      const [w, v] = [1 + Math.floor(r() * 2), 1 + Math.floor(r() * 2)];
      const n = net(
        "stochastic",
        [["p", String(Math.floor(r() * 7))], ["q", String(Math.floor(r() * 7))], ["r", ""]],
        [["t", { rate: RATE[Math.floor(r() * RATE.length)].replace("E", e()) }]],
        [["p", "t", String(w)], ["q", "t", String(v), "read"], ...(r() < 0.3 ? [["p", "t", "2", "read"] as A] : []), ["t", "r"]],
        { k: "0.75", w: "3", yes: "true" },
      );
      n.declarations.functions = [{ name: "f", params: ["x", "y"], body: "when(x > y, x * k - y) + g(y)" }, { name: "g", params: ["p"], body: "p / (1 + abs(p))" }];
      n.declarations.observers = [{ name: "o", kind: "place", expression: e() }];
      let want: ReturnType<typeof atStart>;
      try {
        want = atStart(n, ["t"]);
      } catch {
        continue; // not a number, such as 0 to a negative power
      }
      if (![...want.hazards, ...want.observers].every((x) => Math.abs(x) < 1e300)) continue;
      const state = Object.fromEntries(n.places.map((p) => [p.name, Number(p.marking || 0)]));
      const what = `${n.transitions[0].rate} and ${n.declarations.observers[0].expression} at ${JSON.stringify(state)}`;
      const prism = readPrism(exportPrism(n));
      const [command] = prism.commands;
      close(command.guard(state) ? command.rate(state) : 0, want.hazards[0], `PRISM: ${what}`);
      close(prism.formulas.get("o")!(state), want.observers[0], `PRISM: ${what}`);
      const sbml = readSbml(exportSbml(n));
      close(sbml.reactions[0].law!(state), want.hazards[0], `SBML: ${what}`);
      close(sbml.rules.get("o")!(state), want.observers[0], `SBML: ${what}`);
      compared++;
    }
    expect(compared).toBeGreaterThan(4);
  });

  it.each(Array.from({ length: 10 }, (_, i) => i))("random expressions with the functions that only SBML has, part %i", (part) => {
    for (let i = 0; i < 12; i++) {
      const r = rng(part * 1000 + 500 + i);
      const n = net("stochastic", [["p", String(Math.floor(r() * 7))], ["q", String(Math.floor(r() * 7))]], [], [], { k: "0.75", w: "3", yes: "true" });
      n.declarations.functions = [{ name: "f", params: ["x", "y"], body: "x - 2 * y" }];
      n.declarations.observers = [{ name: "o", kind: "place", expression: expression(r, 3, true) }];
      let want: number;
      try {
        [want] = atStart(n, []).observers;
      } catch {
        continue;
      }
      if (!(Math.abs(want) < 1e300)) continue;
      close(readSbml(exportSbml(n)).rules.get("o")!({ p: Number(n.places[0].marking), q: Number(n.places[1].marking) }), want, n.declarations.observers[0].expression);
    }
  });

  it("in every marking that random nets reach", () => {
    const RATES = ["1", "MassAction(2)", "p1", "0.5 * p1 * p2", "p1 + 1", "p1 / (1 + p2)", "p2 - 1", "when(p1 > 1, 3)", "MichaelisMenten(2, 1)", "p1^2", "binomial(p1, 2)"];
    let compared = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const r = rng(seed);
      const n = limited(randomNet(seed, "stochastic", ["read", "inhibitor", "equal"]), seed);
      for (const t of n.transitions) t.rate = RATES[Math.floor(r() * RATES.length)];
      const [prism, sbml] = [readPrism(exportPrism(n)), readSbml(exportSbml(n))];
      for (const text of lts(n).states.slice(0, 12)) {
        const tokens = new Map([...text.matchAll(/(\w+)=(\d+)/g)].map((m) => [m[1], m[2]]));
        const at = { ...n, places: n.places.map((p) => ({ ...p, marking: tokens.get(p.name) ?? "" })) };
        const state = Object.fromEntries(at.places.map((p) => [p.name, Number(p.marking)]));
        atStart(at, n.transitions.map((t) => t.name)).hazards.forEach((want, i) => {
          const c = prism.commands[i];
          close(c.guard(state) ? c.rate(state) : 0, want, `PRISM, net ${seed}: ${c.label} (${n.transitions[i].rate}) at ${text}`);
          close(sbml.reactions[i].law!(state), want, `SBML, net ${seed}: ${c.label} (${n.transitions[i].rate}) at ${text}`);
          compared++;
        });
      }
    }
    expect(compared).toBeGreaterThan(500);
  });

  it("for the speeds of continuous transitions", () => {
    const RATES = ["1", "MassAction(2)", "p1", "p1 - p2", "MichaelisMenten(2, 1)", "BioLevelInterpretation(1, 2)", "p1 * p2 / 3"];
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed);
      const n = randomNet(seed, "continuous", ["read", "inhibitor", "equal"]);
      for (const t of n.transitions) t.rate = RATES[Math.floor(r() * RATES.length)];
      for (const p of n.places) p.marking = ["0.5", "1", "1.5", "2", "4"][Math.floor(r() * 5)];
      const trace = simulate(n, { end: 1e-9, points: 2, solver: "euler", step: 1e-9 });
      const state = Object.fromEntries(n.places.map((p) => [p.name, Number(p.marking)]));
      readSbml(exportSbml(n)).reactions.forEach(({ id, law }, i) => close(law!(state), trace.series.find((s) => s.name === id)!.values[0], `net ${seed}: ${id} (${n.transitions[i].rate})`));
    }
  });

  it("in a hybrid net, where only the discrete transitions need whole tokens", () => {
    const n = net(
      "hybrid",
      [["d", "1"], ["c", "0.5", { continuous: true }], ["e", "", { continuous: true }]],
      [["flow", { kind: "continuous", rate: "3" }], ["ping", { kind: "stochastic", rate: "c + 1" }], ["pong", { kind: "stochastic", rate: "MassAction(1)" }]],
      [["d", "flow", "1", "read"], ["c", "flow", "2"], ["flow", "e"], ["c", "ping"], ["ping", "d"], ["d", "pong", "2"]],
    );
    const model = readSbml(exportSbml(n));
    const laws = (state: Record<string, number>) => model.reactions.map((x) => x.law!(state) + 0);
    expect(laws({ d: 1, c: 0.5, e: 0 })).toEqual([3, 0, 0]);
    expect(laws({ d: 0, c: 0.5, e: 0 })).toEqual([0, 0, 0]);
    expect(laws({ d: 3, c: 1.5, e: 0 })).toEqual([3, 2.5, 3]);
    expect(laws({ d: 1, c: 0, e: 0 })).toEqual([0, 0, 0]);
    expect(warningsOf((warn) => exportSbml(n, { warn }))).toEqual(["SBML does not tell discrete places and transitions from continuous ones."]);
  });
});

describe("PRISM", () => {
  it("counts a place once in mass action when it is consumed and tested", () => {
    const n = net("stochastic", [["p", "4"]], [["t", { rate: "MassAction(1)" }]], [["p", "t"], ["p", "t", "2", "read"]]);
    const [t] = readPrism(exportPrism(n)).commands;
    expect([t.guard({ p: 4 }), t.rate({ p: 4 }), t.guard({ p: 1 })]).toEqual([true, 6, false]);
  });

  it("keeps constants that depend on others, if it can", () => {
    const n = net("stochastic", [["p", "N"]], [["t", { rate: "c" }]], [["p", "t"]], { N: "3", k: "0.5", a: "k * 2 + 1", b: "sin(k)", c: "N / 3", d: "N * N", yes: "N > 2", huge: "4e9", tiny: "1e-7" });
    const text = exportPrism(n);
    for (const line of ["int N = 3", "double k = 0.5", "int a = 2", `double b = ${Math.sin(0.5)}`, "int c = 1", "int d = N * N", "int yes = (N > 2 ? 1 : 0)", "double huge = 4000000000.0", "double tiny = 1e-7"]) expect(text).toContain(`const ${line};\n`);
    expect(readPrism(text).constants.get("huge")!.v).toBe(4e9);
  });

  it("works with real numbers where whole ones do not fit in 32 bits", () => {
    const n = net("stochastic", [["p", "2000", { capacity: 5000 }], ["q", "90000", { capacity: 100000 }]], [["t", { rate: "MassAction(1)" }], ["u", { rate: "p * q * q + p^4 + 2^(p - 2001)" }]], [["p", "t", "4"], ["q", "t", "2", "read"]]);
    const { commands } = readPrism(exportPrism(n));
    const state = { p: 2000, q: 90000 };
    close(commands[0].rate(state), ((2000 * 1999 * 1998 * 1997) / 24) * ((90000 * 89999) / 2), "t");
    close(commands[1].rate(state), 2000 * 90000 ** 2 + 2000 ** 4 + 0.5, "u");
  });

  it("never lets a transition empty a place and put more into it than fits", () => {
    const n = net("stochastic", [["p", "1", { capacity: 2 }]], [["t"], ["u"]], [["p", "t", "", "reset"], ["t", "p", "3"], ["p", "u", "", "reset"], ["p", "u"], ["u", "p", "2"]]);
    expect(prismLts(exportPrism(n))).toEqual(lts(n));
    n.places[0].capacity = undefined;
    expect(() => exportPrism(n, { bound: 2 })).toThrow(/"t" puts more tokens on "p" than its bound/);
  });

  it("keeps the marking of fixed places, whatever their capacity is", () => {
    const n = net("stochastic", [["p", "2", { fixed: true, capacity: 2 }], ["q", ""]], [["t", { rate: "MassAction(1)" }], ["u"]], [["p", "t"], ["t", "q"], ["t", "p", "2"], ["p", "u", "", "reset"]]);
    const { variables, commands } = readPrism(exportPrism(n));
    expect(variables).toEqual([{ name: "p", greatest: 2, init: 2 }, { name: "q", greatest: 100, init: 0 }]);
    expect(commands.map((c) => c.updates.map(([name]) => name))).toEqual([["q"], []]);
    expect(commands[0].guard({ p: 2, q: 0 })).toBe(true);
  });

  it("refuses a transition whose rate function gives it a fixed time", () => {
    for (const rate of ["TimedFiring(3)", "ImmediateFiring(1)", "FixedTimedFiring_Single(2)"]) {
      const n = net("stochastic", [["p", "1"]], [["t", { rate }]], [["p", "t"]]);
      expect(() => exportPrism(n)).toThrow(/only have exponentially timed transitions; "t" is/);
      expect(() => exportSbml(n)).toThrow(/SBML reactions have kinetic laws only/);
      expect(() => exportApnn(n)).toThrow(/APNN only has stochastic transitions/);
    }
  });

  it("says which function it does not have, and where", () => {
    const n = net("stochastic", [["p", "1"]], [["t", { rate: "sin(p)" }]], [["p", "t"]]);
    expect(() => exportPrism(n)).toThrow('PRISM has no function "sin", which the rate of "t" uses.');
    n.transitions[0].rate = "u + 1";
    n.transitions.push({ id: "u", name: "u", x: 0, y: 0 });
    for (const write of [exportPrism, exportSbml, exportApnn]) expect(() => write(n)).toThrow('The rate of "t" uses "u", which is neither a place nor a constant.');
    n.transitions[0].rate = "pow(p)";
    for (const write of [exportPrism, exportSbml]) expect(() => write(n)).toThrow('The rate of "t" calls pow without 2 numbers.');
  });

  it("does not write out expressions without end", () => {
    let e = "p + 0.5";
    for (let i = 0; i < 60; i++) e = `abs(${e} - ${i})`;
    const n = net("stochastic", [["p", "1"]], [["t", { rate: e }]], [["p", "t"]]);
    expect(() => exportPrism(n)).toThrow(/becomes too long when it is written out for PRISM/);
    expect(readSbml(exportSbml(n)).reactions[0].law!({ p: 1 })).toBeCloseTo(atStart(n, ["t"]).hazards[0]);
  });
});

describe("the greatest number of tokens in a PRISM file", () => {
  const greatest = (text: string) => Number(/^const int Max = (\d+);$/m.exec(text)![1]);

  it("is what the net can hold, if that is known, so no state is missing", () => {
    // 1 infected person among 150: a limit of 100 would refuse the net.
    const sir = net("stochastic", [["S", "150"], ["I", "1"], ["R", ""]], [["infect", { rate: "0.01 * S * I" }], ["recover"]], [["S", "infect"], ["I", "infect"], ["infect", "I", "2"], ["I", "recover"], ["recover", "R"]]);
    const said = warningsOf((warn) => expect(greatest(exportPrism(sir, { warn }))).toBe(151));
    expect(said).toEqual([]);
    // A pair of molecules counts twice, or falling apart would seem to make tokens out of nothing.
    const pairs = net("stochastic", [["A", "7"], ["B", "4"], ["AB", ""], ["ABB", ""]], [["bind"], ["part"], ["more"], ["less"]],
      [["A", "bind"], ["B", "bind"], ["bind", "AB"], ["AB", "part"], ["part", "A"], ["part", "B"], ["AB", "more"], ["B", "more"], ["more", "ABB"], ["ABB", "less"], ["less", "AB"], ["less", "B"]]);
    const text = exportPrism(pairs);
    expect(greatest(text)).toBe(11);
    expect(prismLts(text)).toEqual(lts(pairs));
  });

  it("is a guess with a remark, if the net can grow without end", () => {
    const born = (marking: string) => net("stochastic", [["p", marking]], [["t"]], [["p", "t"], ["t", "p", "2"]]);
    for (const [marking, limit] of [["1", 100], ["80", 160], ["5000", 10000]] as const) {
      const said = warningsOf((warn) => expect(greatest(exportPrism(born(marking), { warn }))).toBe(limit));
      expect(said).toEqual([`PRISM needs a limit for every place. Those without a capacity hold at most ${limit} tokens in the file, a constant that can be changed there (Max).`]);
    }
  });

  it("is never 0, which would leave PRISM an empty range", () => {
    expect(greatest(exportPrism(net("stochastic", [["p", ""]], [["t"]], [["p", "t"]])))).toBe(1);
  });
});

describe("SBML", () => {
  const continuous = (rate: string, arcs: A[] = [["p", "t"], ["t", "q"]], marking = "1") => net("continuous", [["p", marking], ["q", ""]], [["t", { rate }], ["u", { rate: "0" }]], [...arcs, ["u", "p"]], { k: "2" });
  const law = (n: Net) => /<kineticLaw>([\s\S]*?)<\/kineticLaw>/.exec(exportSbml(n))![1];

  it("says when a law is 0 only if that does not follow from the rate", () => {
    for (const rate of ["MassAction(k)", "k * p", "k * p / (1 + p)", "MichaelisMenten(k, 1)", "min(p, 3)", "exp(p) * p^2"]) {
      const text = law(continuous(rate));
      if (rate !== "min(p, 3)") expect(text, rate).not.toContain("piecewise");
      expect(text, rate).not.toContain("<gt/>");
    }
    for (const rate of ["k", "k + p", "p / (p + q)", "exp(p)"]) expect(law(continuous(rate)), rate).toContain("<gt/>");
    // Nothing takes the last token of an enzyme that is only read.
    expect(law(continuous("MassAction(k)", [["p", "t", "1", "read"], ["t", "q"]]))).not.toContain("piecewise");
    expect(law(continuous("MassAction(k)", [["p", "t", "1", "read"], ["t", "q"], ["p", "u", "2"]]))).toContain("<geq/>");
  });

  it("lists every species that a law uses", () => {
    const n = net("stochastic", [["p", "1"], ["q", "2"], ["r", "3"], ["s", ""]], [["t", { rate: "q * f(1)" }], ["u"]], [["p", "t"], ["r", "t", "4", "inhibitor"], ["t", "s"], ["u", "r"]]);
    n.declarations.functions = [{ name: "f", params: ["x"], body: "x + s" }];
    const [t] = readSbml(exportSbml(n)).reactions; // the reader checks the law, too
    expect(t.modifiers.sort()).toEqual(["q", "r"]);
    expect(t.law!({ p: 1, q: 2, r: 3, s: 4 })).toBe(10);
    expect(t.law!({ p: 1, q: 2, r: 4, s: 4 })).toBe(0);
  });

  it("defines functions before they are used, and writes out those that it cannot define", () => {
    const n = continuous("outer(p) + place(1) + yes(p)");
    n.declarations.functions = [
      { name: "outer", params: ["x"], body: "inner(x, 2) * when(x > 0, 1 / x)" },
      { name: "place", params: ["x"], body: "x * p" },
      { name: "inner", params: ["a", "b"], body: "a ^ b + abs(a)" },
      { name: "abs", params: ["a"], body: "a * 10" },
      { name: "unused", params: ["a"], body: "nothing(a)" },
      { name: "yes", params: ["a"], body: "a >= 1" },
    ];
    const { definitions, reactions } = readSbml(exportSbml(n)); // the reader refuses a function that is defined later
    expect(definitions).toEqual(["abs", "inner", "outer", "yes"]);
    expect(reactions[0].law!({ p: 4, q: 0 })).toBe((16 + 40) / 4 + 4 + 1);
    n.declarations.functions.push({ name: "loop", params: ["a"], body: "loop(a)" });
    expect(readSbml(exportSbml(n)).definitions).toHaveLength(4);
    n.transitions[0].rate = "loop(p)";
    expect(() => exportSbml(n)).toThrow(/recursion/);
  });

  it("says that tokens are items and amounts plain numbers, or 100 tokens would be 100 moles", () => {
    for (const netClass of ["stochastic", "hybrid", "continuous"] as const) for (const version of [3, 4] as const) {
      const n = { ...continuous("k * p"), netClass };
      n.declarations.observers = [{ name: "o", kind: "place", expression: "p + q" }];
      const text = exportSbml(n, { version });
      const units = [...text.matchAll(/<unitDefinition id="(\w+)">\s*<listOfUnits>\s*<unit kind="(\w+)"\/>/g)].map((m) => [m[1], m[2]]);
      const plain = netClass === "continuous" ? "dimensionless" : undefined;
      expect(units).toEqual([["substance", plain ?? "item"], ["time", "dimensionless"], ["volume", "dimensionless"]]);
      expect(text.indexOf("<listOfUnitDefinitions>")).toBeLessThan(text.indexOf("<listOfCompartments>"));
      expect(text.match(/<parameter [^>]*>/g)!.map((p) => /units="(\w+)"/.exec(p)?.[1])).toEqual([plain, plain]);
    }
  });

  it("writes numbers without exponents, which MathML does not know in a decimal number", () => {
    const text = exportSbml(continuous("1.5e-7 * p + 2e21"));
    expect(text).toContain("<cn>0.00000015</cn>");
    expect(text).toContain("<cn>2000000000000000000000</cn>");
  });

  it("says what a net without rates loses", () => {
    const n = net("xpt", [["p", "1", { capacity: 2 }], ["q", ""]], [["t"]], [["p", "t", "1", "read"], ["t", "q"]]);
    expect(warningsOf((warn) => exportSbml(n, { warn }))).toEqual([
      "SBML has no capacities, so the file only holds the net without them.",
      "SBML has no read arcs. Their places are modifiers in the file, which does not say how many tokens have to be there.",
    ]);
  });
});

describe("APNN", () => {
  it("has the names of the file in rates, and constants as numbers", () => {
    const n = net("stochastic", [["min", "1"], ["a b", ""]], [["t", { rate: "k_2 * min * twice(half)" }]], [["min", "t"], ["t", "a b"]], { half: "1 / 2", "k_2": "yes + 1", yes: "true" });
    n.declarations.functions = [{ name: "twice", params: ["x"], body: "2 * x" }];
    const text = exportApnn(n);
    expect(text).toContain("\\name{min_}");
    expect(text).toContain("\\function{k_2 * min_ * (2 * half)}");
    expect(text).toContain("\\const{\\type{double}\\name{half}\\value{0.5}}\n\\const{\\type{integer}\\name{k_2}\\value{2}}");
  });
});

describe("warnings", () => {
  it("name the times, rates and sounds that a format leaves out", () => {
    const writers = { LoLA: exportLola, INA: exportIna, PROD: exportProd, Maria: exportMaria, PEP: exportPep, "MC-Kit": exportMcKit, APNN: exportApnn, TINA: exportTina, ANDL: exportAndl };
    const timed = net("timed", [["p", "1"]], [["t", { interval: ["1", "2"] }]], [["p", "t"]]);
    const stochastic = net("stochastic", [["p", "1"]], [["t", { rate: "2" }]], [["p", "t"]]);
    const music = net("music", [["p", "1"]], [["t", { sound: { note: "C4", duration: 1, instrument: "piano" } }]], [["p", "t"]]);
    const plain = net("pt", [["p", "1"]], [["t"]], [["p", "t"]]);
    for (const [format, write] of Object.entries(writers)) {
      expect(warningsOf((w) => write(timed, w)), format).toEqual(format === "TINA" ? [] : [`${format} has no firing intervals, so the file only holds the net without them.`]);
      expect(warningsOf((w) => write(stochastic, w)), format).toEqual(format === "APNN" || format === "ANDL" ? [] : [`${format} has no rates, so the file only holds the net without them.`]);
      expect(warningsOf((w) => write(music, w)), format).toEqual([`${format} has no sounds, so the file only holds the net without them.`]);
      expect(warningsOf((w) => write(plain, w)), format).toEqual([]);
    }
    expect(warningsOf((w) => exportPnml(music, w))).toEqual(["Sounds are not known to other tools."]);
  });
});

describe("CSV", () => {
  it("has no cell that a spreadsheet would run as a formula", () => {
    const evil = '=HYPERLINK("http://example.org";"click")';
    const n = net("stochastic", [[evil, "1"], ["@p", "-1"], ["ok", "3"]], [["+t", { rate: "-1+1" }], ["u", { rate: "-0.5" }]], [["ok", "u"]], { k: "=1+1", minus: "-3e-7" });
    const lines = exportCsvDeclarations(n).split("\n");
    expect(lines).toEqual([
      "Place;Marking", `"'${evil.replace(/"/g, '""')}";1`, "'@p;-1", "ok;3", "",
      "Transition;Main", "'+t;'-1+1", "u;-0.5", "",
      "Constant Class;Main", "k;'=1+1", "minus;-3e-7", "", "",
    ]);
    const safe = net("stochastic", [[evil, "1"], ["a,b", "2"]], [], []);
    const trace = simulate(safe, { end: 1, points: 2 });
    expect(traceToCsv(trace).split("\n")[0]).toBe(`Time,"'${evil.replace(/"/g, '""')}","a,b"`);
    expect(traceToCsv(trace, { decimalComma: true, separator: "," }).split("\n")[1]).toBe("0,1,2");
  });
});

it("the nets of these tests have no errors of their own", () => {
  for (const seed of SEEDS) {
    const cn = compile(limited(randomNet(seed, "xpt", ["read", "inhibitor", "equal"]), seed));
    expect(cn.problems.filter((p) => p.severity === "error")).toEqual([]);
    expect(initialMarking(cn).length).toBeGreaterThan(0);
  }
  expect(new ExportError("x").name).toBe("ExportError");
});
