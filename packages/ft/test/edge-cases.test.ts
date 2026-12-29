// Fault trees that used to freeze, or to give a wrong answer without a word.

import { describe, expect, it } from "vitest";
import { FTNode, Net, compile, enabledBindings, fire, initialMarking } from "@pns/core";
import { simulate } from "@pns/sim";
import {
  FTError,
  compileFaultTree,
  exportDnf,
  faultTreeToPetriNet,
  importanceMeasures,
  minimalCutSets,
  simulateFaultTree,
  topEventAnalysis,
  topEventProbability,
  validateFaultTree,
} from "@pns/ft";
import { NodeSpec, p, rate, tree } from "./helpers";

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const errors = (net: Parameters<typeof validateFaultTree>[0]) => validateFaultTree(net).filter((x) => x.severity === "error").map((x) => x.message);

/** n pairs in series, each of two parallel events: 2^n minimal cut sets of the dual kind, one event per pair. */
const pairs = (n: number) =>
  tree(
    [["T", "top"], ["G", "and"], ...range(n).flatMap((i): NodeSpec[] => [[`O${i}`, "or"], [`A${i}`, "basic", p(0.1)], [`B${i}`, "basic", p(0.2)]])],
    [["G", "T"], ...range(n).flatMap((i): [string, string][] => [[`O${i}`, "G"], [`A${i}`, `O${i}`], [`B${i}`, `O${i}`]])],
  );

describe("large fault trees", () => {
  it("analyses a tree with more cut sets than can be listed", () => {
    const n = 40; // 2^40 minimal cut sets
    const r = topEventAnalysis(pairs(n));
    expect(r.probability / (1 - 0.9 * 0.8) ** n).toBeCloseTo(1, 9);
    expect(r.cutSetCount).toBe(2 ** n);
    // The sum over the cut sets needs no list of them: every pair adds 0.1 + 0.2.
    expect(r.rareEvent / 0.3 ** n).toBeCloseTo(1, 9);
    expect(r.minimalCutSets).toHaveLength(10_000);
    expect(r.minimalCutSets.every((s) => s.length === n)).toBe(true);
    // The upper bound does need them one by one.
    expect(r.minCutUpperBound).toBeNull();
  });

  it("gives the same numbers as the list of cut sets where there are few", () => {
    const net = pairs(8);
    const r = topEventAnalysis(net);
    const prob = (s: string[]) => s.reduce((a, id) => a * (id.startsWith("A") ? 0.1 : 0.2), 1);
    const sets = minimalCutSets(net);
    expect(sets).toHaveLength(256);
    expect(r.cutSetCount).toBe(256);
    expect(r.minimalCutSets).toEqual(sets);
    expect(r.rareEvent).toBeCloseTo(sets.reduce((a, s) => a + prob(s), 0), 15);
    expect(r.minCutUpperBound).toBeCloseTo(1 - sets.reduce((a, s) => a * (1 - prob(s)), 1), 14);
  });

  it("keeps the upper bound above very small probabilities", () => {
    const q = 1e-14;
    const net = tree([["T", "top"], ["G", "or"], ["A", "basic", p(q)], ["B", "basic", p(q)]], [["G", "T"], ["A", "G"], ["B", "G"]]);
    const r = topEventAnalysis(net);
    expect(r.probability / (2 * q)).toBeCloseTo(1, 9);
    expect(r.minCutUpperBound! / (2 * q)).toBeCloseTo(1, 9);
  });

  it("writes a DNF only when the cut sets fit into a file", () => {
    expect(exportDnf(pairs(3)).split(" | ")).toHaveLength(8);
    expect(() => exportDnf(pairs(40))).toThrow(/1,099,511,627,776 minimal cut sets/);
  });

  it("says when the decision diagram gets too large", () => {
    // a1·b1 + a2·b2 + … with all a's before all b's needs 2^n nodes.
    const n = 24;
    const net = tree(
      [
        ["T", "top"],
        ["G", "or"],
        ["First", "and"],
        ...range(n).map((i): NodeSpec => [`a${i}`, "basic", p(0.1)]),
        ...range(n).map((i): NodeSpec => [`P${i}`, "and"]),
        ...range(n).map((i): NodeSpec => [`b${i}`, "basic", p(0.1)]),
      ],
      [["First", "G"], ["G", "T"], ...range(n).flatMap((i): [string, string][] => [[`a${i}`, "First"], [`P${i}`, "G"], [`a${i}`, `P${i}`], [`b${i}`, `P${i}`]])],
    );
    expect(() => compileFaultTree(net)).toThrow(expect.objectContaining({ name: "FTError", message: expect.stringMatching(/too large/) }));
  }, 60_000);

  it("copes with thousands of basic events", () => {
    const n = 3000;
    const net = tree([["T", "top"], ["G", "or"], ...range(n).map((i): NodeSpec => [`E${i}`, "basic", p(1e-5)])], [["G", "T"], ...range(n).map((i): [string, string] => [`E${i}`, "G"])]);
    const started = Date.now();
    const r = topEventAnalysis(net);
    expect(r.probability).toBeCloseTo(1 - (1 - 1e-5) ** n, 12);
    expect(r.cutSetCount).toBe(n);
    expect(Date.now() - started).toBeLessThan(5000);
  }, 60_000);
});

/** A translated net played by hand: after every step the immediate transitions run, those with a small weight last. */
function play(pn: Net) {
  const cn = compile(pn);
  expect(cn.problems.filter((x) => x.severity === "error")).toEqual([]);
  let M = initialMarking(cn);
  const small = pn.transitions.map((t) => Number(t.rate) < 0.001);
  const step = (i: number) => {
    const { bindings } = enabledBindings(cn, i, M);
    if (bindings.length) M = fire(cn, i, bindings[0], M);
    return bindings.length > 0;
  };
  const immediate = pn.transitions.map((_, i) => i).filter((i) => pn.transitions[i].kind === "immediate");
  const settle = () => {
    for (let n = 0; n < 10_000; n++) if (!immediate.some((i) => !small[i] && step(i)) && !immediate.some((i) => small[i] && step(i))) return;
    throw new Error("the immediate transitions do not come to rest");
  };
  settle();
  const index = (name: string) => pn.transitions.findIndex((t) => t.name === name);
  return {
    has: (name: string) => index(name) >= 0,
    can: (name: string) => enabledBindings(cn, index(name), M).bindings.length > 0,
    fire(name: string) {
      expect(step(index(name)), name).toBe(true);
      settle();
    },
    failed: (name: string) => M[cn.places.find((x) => x.name === `${name}_failed`)!.slot].size === 1,
  };
}

/** The rules of the gates as the documentation states them, step by step. */
function byTheRules(net: Net) {
  const { nodes, edges } = net.faultTree!;
  const inputs = (id: string) => nodes.filter((n) => edges.some((e) => e.source === n.id && e.target === id)).map((n) => n.id);
  const broken = new Map<string, number>(); // basic event -> step of its failure
  const since = new Map<string, number>(); // node as others see it -> step of its failure
  const inUse = new Map(nodes.filter((n) => n.type === "spare").map((n) => [n.id, inputs(n.id)[0]]));
  const triggers = (id: string) => nodes.filter((n) => n.type === "fdep" && inputs(n.id).indexOf(id) > 0).map((n) => inputs(n.id)[0]);
  let now = 0;
  const look = () => {
    const seen = new Map<string, boolean>();
    const failed = (id: string): boolean => {
      if (seen.has(id)) return seen.get(id)!;
      const n = nodes.find((x) => x.id === id)!;
      const ins = n.type === "basic" ? [] : inputs(id);
      const bad = ins.filter(failed);
      let v = { and: bad.length === ins.length, spare: bad.length === ins.length, or: bad.length > 0, top: bad.length > 0, xor: bad.length === 1, not: !bad.length, kofn: bad.length >= (n.k ?? 1) }[n.type as string] ?? false;
      if (n.type === "pand") v = bad.length === ins.length && ins.every((x, i) => !i || since.get(ins[i - 1])! <= since.get(x)!);
      if (n.type === "basic") v = broken.has(id) || triggers(id).some(failed);
      if (!v) since.delete(id);
      else if (!since.has(id)) since.set(id, now);
      seen.set(id, v);
      return v;
    };
    for (const n of nodes) if (n.type !== "fdep") failed(n.id);
    for (const [gate, unit] of inUse) if (failed(unit)) inUse.set(gate, inputs(gate).find((u) => !failed(u)) ?? unit);
    return failed;
  };
  let failed = look();
  return {
    failed: (id: string) => failed(id),
    can: (id: string, fails: boolean) => {
      if (!fails) return broken.has(id) && !!nodes.find((n) => n.id === id)!.repairRate;
      const gate = [...inUse.keys()].find((g) => inputs(g).includes(id));
      return !broken.has(id) && (!gate || inUse.get(gate) === id);
    },
    step(id: string, fails: boolean) {
      now++;
      if (fails) broken.set(id, now);
      else broken.delete(id);
      failed = look();
    },
  };
}

describe("the Petri net of a fault tree", () => {
  it("follows the rules of all gates through failures and repairs", () => {
    let seed = 11;
    const pick = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
    let steps = 0;
    let tops = 0;
    for (let round = 0; round < 80; round++) {
      const events = range(4 + pick(4)).map((i) => `E${i}`);
      const nodes: NodeSpec[] = events.map((id) => [id, "basic", rate(0.01, pick(4) ? 0.1 : undefined)]);
      const edges: [string, string][] = [];
      const free = [...events];
      const sources = [...events];
      for (let g = 0; g < 2 + pick(4); g++) {
        const id = `G${g}`;
        const type = (["and", "or", "xor", "not", "kofn", "pand", "pand", "spare"] as const)[pick(8)];
        const from = type === "spare" ? free.splice(0, 2 + pick(2)) : range(type === "not" ? 1 : 2 + pick(3)).map(() => sources[pick(sources.length)]);
        const inputs = [...new Set(from)];
        if (type === "spare" && inputs.length < 2) continue;
        nodes.push([id, type, type === "kofn" ? { k: 1 + pick(inputs.length) } : {}]);
        for (const i of inputs) edges.push([i, id]);
        sources.push(id);
      }
      if (pick(2)) {
        nodes.unshift(["Trig", "basic", rate(0.01, 0.1)]);
        nodes.push(["F", "fdep"]);
        edges.push(["Trig", "F"], [events[0], "F"], [events[1], "F"]);
      }
      // Every gate counts: the ones that feed no other gate meet in the last one.
      const loose = sources.filter((id) => id.startsWith("G") && !edges.some(([from]) => from === id));
      nodes.push(["Last", (["and", "or", "xor", "kofn", "pand"] as const)[pick(5)], { k: loose.length }], ["T", "top"]);
      for (const id of loose) edges.push([id, "Last"]);
      edges.push(["Last", "T"]);
      const net = tree(nodes, edges, "extendedFaultTree");
      const game = play(faultTreeToPetriNet(net));
      const rules = byTheRules(net);
      const moves = nodes.filter(([, type]) => type === "basic").flatMap(([id]) => [true, false].map((fails) => ({ id, fails, name: `${id}_${fails ? "fail" : "repair"}` })));
      const inNet = moves.filter((m) => game.has(m.name)); // events without influence on the top event are left out
      for (let n = 0; n < 25; n++) {
        const possible = inNet.filter((m) => rules.can(m.id, m.fails));
        expect(inNet.filter((m) => game.can(m.name)), `round ${round}, step ${n}`).toEqual(possible);
        if (!possible.length) break;
        const m = possible[pick(possible.length)];
        rules.step(m.id, m.fails);
        game.fire(m.name);
        steps++;
        tops += rules.failed("T") ? 1 : 0;
        expect(game.failed("T"), `round ${round}, step ${n}: ${m.name}`).toBe(rules.failed("T"));
      }
    }
    expect(steps).toBeGreaterThan(1000);
    expect(tops).toBeGreaterThan(100);
  }, 60_000);

  it("checks the order of a priority AND again after a repair", () => {
    const net = tree(
      [["T", "top"], ["P", "pand"], ["A", "basic", rate(0.01, 0.1)], ["B", "basic", rate(0.01, 0.1)]],
      [["P", "T"], ["A", "P"], ["B", "P"]],
      "extendedFaultTree",
    );
    const game = play(faultTreeToPetriNet(net));
    for (const step of ["B_fail", "A_fail"]) game.fire(step);
    expect(game.failed("T")).toBe(false);
    // B works again and fails after A.
    for (const step of ["B_repair", "B_fail"]) game.fire(step);
    expect(game.failed("T")).toBe(true);
  });
});

describe("k-of-n gates as a Petri net", () => {
  const kOfN = (k: number, n: number, extra: (i: number) => Partial<FTNode>) =>
    tree([["T", "top"], ["G", "kofn", { k }], ...range(n).map((i): NodeSpec => [`E${i}`, "basic", extra(i)])], [["G", "T"], ...range(n).map((i): [string, string] => [`E${i}`, "G"])], "extendedFaultTree");

  it("stay small for many inputs", () => {
    // One transition for each choice of 12 out of 24 would be 2.7 million of them.
    const pn = faultTreeToPetriNet(kOfN(12, 24, () => rate(0.01)));
    expect(pn.transitions.length).toBeLessThan(200);
    expect(compile(pn).problems.filter((x) => x.severity === "error")).toEqual([]);
  });

  it("fail and recover at the right number of failed inputs, however they are written", () => {
    const net = kOfN(4, 9, (i) => rate(0.01 + i / 1000, 0.05));
    const exact = topEventProbability(net, { time: 40 });
    const trace = simulate(faultTreeToPetriNet(net), { end: 40, points: 2, runs: 4000, seed: 7 });
    const failed = trace.series.find((s) => s.name === "T_failed")!.values[1];
    expect(Math.abs(failed - exact)).toBeLessThan(4 * Math.sqrt((exact * (1 - exact)) / 4000));
  }, 60_000);
});

describe("inputs that fail at the same moment", () => {
  // One trigger fails A and B together; that counts as in order.
  const net = tree(
    [["T", "top"], ["P", "pand"], ["A", "basic", rate(0.002)], ["B", "basic", rate(0.002)], ["F", "fdep"], ["Trig", "basic", { ...rate(0.02), x: -10 }]],
    [["P", "T"], ["A", "P"], ["B", "P"], ["Trig", "F"], ["A", "F"], ["B", "F"]],
    "extendedFaultTree",
  );

  it("give the same answer in the simulation and in the Petri net", () => {
    const direct = simulateFaultTree(net, { time: 60, runs: 40_000 }).probability[0];
    const trace = simulate(faultTreeToPetriNet(net), { end: 60, points: 2, runs: 4000, seed: 3 });
    const failed = trace.series.find((s) => s.name === "T_failed")!.values[1];
    expect(direct).toBeGreaterThan(0.6);
    expect(Math.abs(failed - direct)).toBeLessThan(0.035);
  }, 60_000);

  it("also when their probability decides them at the start", () => {
    const fixed = tree([["T", "top"], ["P", "pand"], ["A", "basic", p(0.7)], ["B", "basic", p(0.6)]], [["P", "T"], ["A", "P"], ["B", "P"]], "extendedFaultTree");
    const trace = simulate(faultTreeToPetriNet(fixed), { end: 1, points: 2, runs: 4000, seed: 5 });
    const failed = trace.series.find((s) => s.name === "T_failed")!.values[1];
    expect(Math.abs(failed - 0.42)).toBeLessThan(0.035);
  }, 60_000);
});

describe("spares", () => {
  it("cannot be shared by two gates", () => {
    const net = tree(
      [["T", "top"], ["O", "or"], ["S1", "spare"], ["S2", "spare"], ["A", "basic", rate(0.01)], ["B", "basic", rate(0.01)], ["Spare", "basic", rate(0.01)]],
      [["O", "T"], ["S1", "O"], ["S2", "O"], ["A", "S1"], ["Spare", "S1"], ["B", "S2"], ["Spare", "S2"]],
      "extendedFaultTree",
    );
    expect(errors(net)).toEqual(["Spare is an input of more than one SPARE gate (S1 and S2). Give each gate a spare of its own: sharing one is not supported"]);
    expect(() => topEventAnalysis(net, { time: 10 })).toThrow(FTError);
    // As an input of other gates as well, a spare is fine.
    net.faultTree!.edges = net.faultTree!.edges.map((e) => (e.source === "Spare" && e.target === "S2" ? { ...e, source: "B2" } : e));
    net.faultTree!.nodes.push({ id: "B2", name: "B2", type: "basic", x: 80, y: 0, failureRate: "0.01" });
    net.faultTree!.edges.push({ id: "more", source: "Spare", target: "O" });
    expect(errors(net)).toEqual([]);
  });
});

describe("negated events", () => {
  it("are left out of the DNF only with a word about it", () => {
    const xor = tree([["T", "top"], ["X", "xor"], ["A", "basic", p(0.1)], ["B", "basic", p(0.1)]], [["X", "T"], ["A", "X"], ["B", "X"]]);
    const notes: string[] = [];
    expect(exportDnf(xor, (n) => notes.push(n))).toBe("A | B");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/NOT or XOR/);
    const plain = tree([["T", "top"], ["X", "or"], ["A", "basic", p(0.1)], ["B", "basic", p(0.1)]], [["X", "T"], ["A", "X"], ["B", "X"]]);
    const none: string[] = [];
    exportDnf(plain, (n) => none.push(n));
    expect(none).toEqual([]);
  });

  it("do not change the importance measures", () => {
    const xor = tree([["T", "top"], ["X", "xor"], ["A", "basic", p(0.1)], ["B", "basic", p(0.3)]], [["X", "T"], ["A", "X"], ["B", "X"]]);
    // Q = a(1-b) + b(1-a), so dQ/da = 1 - 2b.
    expect(importanceMeasures(xor).find((m) => m.id === "A")!.birnbaum).toBeCloseTo(0.4, 12);
  });
});
