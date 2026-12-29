// Edge cases of the analyses: huge numbers, weights of zero, several arcs between the same nodes,
// marking-dependent weights, large nets and long paths. Reductions are compared with the full state
// space.

import { describe, expect, it } from "vitest";
import { compile, emptyNet, type Arc, type Net, type NetClass } from "@pns/core";
import {
  analyseNet,
  checkCtl,
  checkReachability,
  colourBlindProjection,
  criterionFromCtl,
  evolutionImpact,
  findPaths,
  formatCtl,
  interleavingSystem,
  minimalInvariants,
  parseCtl,
  placeRef,
  sliceNet,
  sliceToNet,
  stepStats,
  stepSystem,
  stubbornSystem,
  toPTNet,
  type NetSlice,
  type SlicingAlgorithm,
  type TransitionSystem,
} from "@pns/analysis";

type ArcSpec = [source: string, target: string, inscription?: string | number, kind?: Arc["kind"]];

interface Extra {
  netClass?: NetClass;
  capacity?: Record<string, number>;
  modulus?: number;
  declarations?: Partial<Net["declarations"]>;
  colourSets?: Record<string, string>;
}

function net(places: Record<string, number | string>, transitions: string[], arcs: ArcSpec[], extra: Extra = {}): Net {
  const n = emptyNet(extra.netClass ?? "xpt", "edge case");
  n.places = Object.entries(places).map(([name, m]) => ({
    id: `id_${name}`,
    name,
    x: 0,
    y: 0,
    marking: String(m),
    ...(extra.capacity?.[name] !== undefined ? { capacity: extra.capacity[name] } : {}),
    ...(extra.colourSets?.[name] ? { colourSet: extra.colourSets[name] } : {}),
  }));
  n.transitions = transitions.map((name) => ({ id: `id_${name}`, name, x: 0, y: 0 }));
  n.arcs = arcs.map(([s, t, w, kind], i) => ({ id: `a${i}`, source: `id_${s}`, target: `id_${t}`, inscription: String(w ?? 1), kind: kind ?? "normal" }));
  n.declarations = { ...n.declarations, ...extra.declarations };
  if (extra.modulus) n.modulus = extra.modulus;
  return n;
}

/** Every reachable marking as text, sorted. */
const markings = (ts: TransitionSystem) => ts.markings.map((M) => Array.from(M).join(",")).sort();
const deadMarkings = (ts: TransitionSystem) => ts.markings.filter((_, s) => ts.edgeStart[s] === ts.edgeStart[s + 1]).map((M) => Array.from(M).join(",")).sort();
const status = (n: Net, formula: string) => checkCtl(interleavingSystem(toPTNet(n)), formula).status;
const onSlice = (slice: NetSlice, formula: string) => checkCtl(interleavingSystem(slice.pt), formula).status;

describe("token counts beyond 32 bits", () => {
  it("refuses markings and weights that the state space cannot hold", () => {
    expect(toPTNet(net({ p: 3_000_000_000 }, ["t"], [["p", "t"]])).errors).toEqual([expect.stringMatching(/Place p holds 3000000000 tokens; the analysis counts up to 2,147,483,647/)]);
    expect(toPTNet(net({ p: 1 }, ["t"], [["t", "p", 3_000_000_000]])).errors).toEqual([expect.stringMatching(/Arc t → p has the weight 3000000000/)]);
    expect(toPTNet(net({ p: 1 }, ["t"], [["p", "t", 3_000_000_000, "read"]])).errors).toEqual([expect.stringMatching(/Arc p → t has the weight 3000000000/)]);
    // Two arcs that are fine on their own but not together.
    expect(toPTNet(net({ p: 1 }, ["t"], [["p", "t", 2_000_000_000], ["p", "t", 2_000_000_000]])).errors).toHaveLength(1);
    expect(toPTNet(net({ p: 2_147_483_647 }, ["t"], [["p", "t", 2_147_483_647]])).errors).toEqual([]);
  });

  it("a firing that overflows leaves the state open instead of a negative marking", () => {
    for (const n of [
      net({ p: 1 }, ["t"], [["p", "t"], ["t", "p", 2_000_000_000]]),
      net({ p: 1 }, ["t"], [["p", "t"], ["t", "p", 2_000_000_000]], { capacity: { p: 2_147_483_647 } }),
      net({ p: 1 }, ["t"], [["p", "t", "1 + 0 * p"], ["t", "p", "2000000000 * p"]]),
    ]) {
      const ts = interleavingSystem(toPTNet(n));
      expect(ts.markings.every((M) => Array.from(M).every((v) => v >= 0))).toBe(true);
      expect(ts.complete).toBe(false);
      expect(ts.notes.join(" ")).toMatch(/more than the analysis can count/);
      expect(checkCtl(ts, "EF(deadlock)").status).toBe("unknown");
    }
  });

  it("invariants with coefficients too large for exact numbers are not reported", () => {
    // y = (b, a) would need b·u = a·v; the two products differ by 2, but round to the same number.
    const a = 2_147_483_647;
    expect(() => minimalInvariants([[a, a - 1], [-(a - 2), -(a - 3)]], 2)).toThrow(/too large/);
  });
});

describe("large nets", () => {
  it("a net whose matrices would not fit in memory gives a message", () => {
    const k = 2_300;
    const names = Array.from({ length: k }, (_, i) => i);
    const big = net(
      Object.fromEntries(names.map((i) => [`p${i}`, i ? 0 : 1])),
      names.map((i) => `t${i}`),
      names.flatMap((i): ArcSpec[] => [[`p${i}`, `t${i}`], [`t${i}`, `p${(i + 1) % k}`]]),
    );
    const t0 = performance.now();
    const r = analyseNet(big);
    expect(performance.now() - t0).toBeLessThan(5_000);
    expect(r.errors).toEqual([expect.stringMatching(/too large for this analysis: its incidence matrix would have 2,300 rows/)]);
    expect(r.net).toMatchObject({ places: k, transitions: k, arcs: 2 * k });
    // Questions that need no matrix still get an answer.
    expect(checkReachability(big, { p5: 1 }).reachable).toBe("yes");
  }, 20_000);

  it("all paths to a target thousands of firings away", () => {
    const k = 12_000;
    const ts = interleavingSystem(toPTNet(net({ p: k, q: 0 }, ["t"], [["p", "t"], ["t", "q"]])));
    const r = findPaths(ts, { target: `q == ${k}`, mode: "all" });
    expect(r.paths.map((p) => p.length)).toEqual([k]);
  }, 20_000);
});

describe("structure", () => {
  it("does not call a transition always enabled when an inhibitor arc or a capacity can stop it", () => {
    const reason = (n: Net) => analyseNet(n).structure.inputTransitions.reason;
    expect(reason(net({ p: 1 }, ["t"], [["t", "p"]]))).toBe("t has no input places and can always fire.");
    expect(reason(net({ p: 1, q: 1 }, ["t"], [["t", "p"], ["q", "t", 1, "inhibitor"]]))).toBe("t has no input places.");
    expect(reason(net({ p: 1 }, ["t"], [["t", "p"]], { capacity: { p: 1 } }))).toBe("t has no input places.");
  });

  it("an acyclic net with a source transition can fire for ever", () => {
    const reason = (n: Net) => analyseNet(n).structure.directedCircuits.reason;
    expect(reason(net({ p: 1, q: 0 }, ["t"], [["p", "t"], ["t", "q"]]))).toMatch(/every transition can fire only finitely often/);
    expect(reason(net({ p: 0 }, ["t", "u"], [["t", "p"], ["p", "u"]]))).toBe("The net is acyclic: no directed path returns to its start.");
  });
});

describe("conservation", () => {
  it("looks at every firing, not only at the first two thousand kinds of change", () => {
    // `all` moves the k tokens counted so far at once, a different change for every k; only with
    // all of them moved, at the very end, can `leak` lose one.
    const k = 2_200;
    const n = net(
      { a: k, b: 0, c: 0, run: 1, done: 0 },
      ["step", "all", "leak"],
      [["a", "step"], ["step", "b"], ["run", "step", 1, "read"], ["b", "all", "b"], ["all", "c", "b"], ["run", "all"], ["all", "done"], ["done", "leak", 1, "read"], ["c", "leak", k, "read"], ["c", "leak"]],
    );
    const { dynamics } = analyseNet(n, { maxStates: 20_000 });
    expect(dynamics.strictlyConservative).toBe("no");
    expect(dynamics.conservative).toBe("no");
  }, 30_000);

  it("finds the weights of a net that is conservative, but not with weight 1 everywhere", () => {
    const r = analyseNet(net({ p: 2, q: 0, r: 0 }, ["join", "split", "change"], [["p", "join", 2], ["join", "q"], ["q", "split"], ["split", "p", 2], ["q", "change"], ["change", "r", 4]]));
    expect(r.dynamics.strictlyConservative).toBe("no");
    expect(r.dynamics.conservative).toBe("yes");
    expect(r.dynamics.conservationWeights).toEqual({ id_p: 2, id_q: 4, id_r: 1 });
  });
});

describe("weights that depend on the marking", () => {
  it("a function that names a place makes the weight marking-dependent", () => {
    const n = net({ p: 3, q: 0 }, ["t"], [["p", "t", "half()"], ["t", "q"]], { declarations: { functions: [{ name: "half", params: [], body: "(p + p % 2) / 2" }] } });
    const pt = toPTNet(n);
    expect(pt.errors).toEqual([]);
    expect(markings(interleavingSystem(pt))[0]).toMatch(/^0,/);
  });

  it("an inhibitor arc whose weight becomes 0 blocks", () => {
    const n = net({ limit: 1, p: 0, q: 0 }, ["lower", "t"], [["limit", "lower"], ["p", "t", "limit", "inhibitor"], ["t", "q"]], { capacity: { q: 2 } });
    // Once `lower` has fired, p would need fewer than 0 tokens.
    expect(status(n, "AG(limit > 0 | !fireable(t))")).toBe("true");
    expect(status(n, "EF(q == 2)")).toBe("true");
  });

  it("a place that only a weight reads stays in the slice", () => {
    const n = net({ size: 2, p: 5, other: 1 }, ["t", "u"], [["p", "t", "size"], ["other", "u"]]);
    for (const algorithm of ["abstract", "abstractParallel", "ctlStarX", "safety", "basic", "forward"] as SlicingAlgorithm[]) {
      const slice = sliceNet(toPTNet(n), { places: ["p"] }, { algorithm, removeDead: true });
      expect([algorithm, onSlice(slice, "EF(p == 1)")]).toEqual([algorithm, "true"]);
      expect(compile(sliceToNet(slice)).problems.filter((x) => x.severity === "error")).toEqual([]);
      if (algorithm !== "forward") expect(slice.pt.places.map((x) => x.name)).toEqual(["size", "p"]);
    }
  });

  it("a transition whose weight can become 0 is not dropped as dead", () => {
    const n = net({ need: 1, p: 0, q: 0 }, ["lower", "t"], [["need", "lower"], ["p", "t", "need"], ["t", "q"]], { capacity: { q: 1 } });
    expect(status(n, "EF(q == 1)")).toBe("true");
    for (const algorithm of ["abstract", "llorens", "concerned", "forward"] as SlicingAlgorithm[])
      expect([algorithm, onSlice(sliceNet(toPTNet(n), { places: ["q"] }, { algorithm, removeDead: true }), "EF(q == 1)")]).toEqual([algorithm, "true"]);
  });
});

describe("slices keep the verdicts of formulas with fireable", () => {
  const agrees = (n: Net, formula: string, algorithms: SlicingAlgorithm[]) => {
    const { places, transitions } = criterionFromCtl(formula);
    const full = status(n, formula);
    for (const algorithm of algorithms) expect([formula, algorithm, onSlice(sliceNet(toPTNet(n), { places, transitions }, { algorithm }), formula)]).toEqual([formula, algorithm, full]);
    return full;
  };

  it("safety slicing follows every change of the places the transition needs", () => {
    // `take` only removes tokens, but it decides whether t is enabled.
    const n = net({ p: 1, x: 1 }, ["t", "take"], [["p", "t", 1, "read"], ["p", "take"], ["take", "x"]]);
    expect(agrees(n, "AG(fireable(t))", ["safety", "ctlStarX", "abstract"])).toBe("false");
  });

  it("abstract slicing does not merge a place that decides whether the transition is enabled", () => {
    const n = net({ p: 1, q: 0 }, ["move", "t"], [["p", "move"], ["move", "q"], ["q", "t", 1, "read"]]);
    expect(agrees(n, "fireable(t)", ["abstract", "abstractParallel"])).toBe("false");
    expect(agrees(n, "EF(fireable(t))", ["abstract", "abstractParallel"])).toBe("true");
  });

  it("agrees with the full net on random nets", () => {
    let seed = 20260101;
    const rand = (k: number) => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % k;
    let checked = 0;
    for (let round = 0; round < 150; round++) {
      const P = ["p0", "p1", "p2", "p3", "p4"];
      const T = ["t0", "t1", "t2", "t3", "t4"];
      const arcs: ArcSpec[] = [];
      for (const t of T) {
        const from = P[rand(5)];
        arcs.push([from, t, 1, rand(4) === 0 ? "read" : "normal"]);
        if (rand(3) === 0) arcs.push([P[rand(5)], t, 1 + rand(2), (["inhibitor", "read", "normal"] as const)[rand(3)]]);
        if (rand(4)) arcs.push([t, P[rand(5)]]);
      }
      const n = net(Object.fromEntries(P.map((p) => [p, rand(3)])), T, arcs, { capacity: { p4: 3 } });
      const ts = interleavingSystem(toPTNet(n), { maxStates: 400 });
      if (!ts.complete) continue;
      checked++;
      const t = T[rand(5)];
      for (const f of [`AG(fireable(${t}))`, `EF(fireable(${t}))`, `EF(!fireable(${t}))`, `fireable(${t})`]) agrees(n, f, ["safety", "ctlStarX", "abstract", "abstractParallel", "basic", "apnSlicing"]);
      agrees(n, `AG(EF(fireable(${t})))`, ["ctlStarX", "abstract", "basic"]);
    }
    expect(checked).toBeGreaterThan(50);
  }, 30_000);
});

describe("versions of a net", () => {
  const version = (weight: string, size: number, extra: Extra = {}) =>
    toPTNet(net({ p: 5, q: 0 }, ["t"], [["p", "t", weight], ["t", "q"]], { ...extra, declarations: { constants: [{ name: "size", value: String(size) }], functions: [{ name: "f", params: ["x"], body: `x * ${size}` }] } }));
  const verdict = (a: ReturnType<typeof version>, b: ReturnType<typeof version>) => {
    const r = evolutionImpact(a, b, { places: ["q"] }, { algorithm: "ctlStarX" });
    return [r.verdict, ...r.relevant.map((c) => c.text)];
  };

  it("a different marking-dependent weight needs a new check", () => {
    expect(verdict(version("p % 2 + 1", 1), version("p % 3 + 1", 1))).toEqual(["recheck", "Arc p → t: weight p % 2 + 1 → p % 3 + 1"]);
    expect(verdict(version("p % size + 1", 2), version("p % size + 1", 3))).toEqual(["recheck", "Arc p → t: a constant or function in its weight p % size + 1 changed"]);
    expect(verdict(version("f(p)", 1), version("f(p)", 2))[0]).toBe("recheck");
    expect(verdict(version("p % 2 + 1", 1), version("p%2+1", 9))).toEqual(["preserved"]);
  });

  it("a different modulus needs a new check", () => {
    const modulo = (modulus: number) => version("1", 1, { netClass: "modulo", modulus });
    expect(verdict(modulo(6), modulo(6))).toEqual(["preserved"]);
    expect(verdict(modulo(6), modulo(7))).toEqual(["recheck", "Tokens counted modulo: 6 → 7"]);
  });

  it("every copy of a logical place gets the marking of the slice", () => {
    const n = net({ p: 1, q: 0, r: 0 }, ["move", "t"], [["p", "move"], ["move", "q"], ["q", "t"], ["t", "r"]]);
    n.places[1].logical = true;
    n.places.push({ ...n.places[1], id: "copy" });
    const out = sliceToNet(sliceNet(toPTNet(n), { places: ["r"] }));
    expect(out.places.filter((p) => p.name === "q").map((p) => p.marking)).toEqual(["1", "1"]);
  });
});

describe("maximal steps", () => {
  it("several arcs between a place and a transition add up", () => {
    const ts = stepSystem(toPTNet(net({ p: 3, q: 0 }, ["t"], [["p", "t"], ["p", "t"], ["t", "q"]])));
    expect(markings(ts)).toEqual(["1,1", "3,0"]);
  });

  it("an input arc of weight 0 takes nothing, so the transition occurs once per step", () => {
    const ts = stepSystem(toPTNet(net({ p: 1, q: 0 }, ["t"], [["p", "t", 0], ["t", "q"]], { capacity: { q: 3 } })));
    expect(markings(ts)).toEqual(["1,0", "1,1", "1,2", "1,3"]);
  });

  it("stops at steps too large to list instead of running out of memory", () => {
    const ts = stepSystem(toPTNet(net({ p: 1 }, ["t"], [["p", "t"], ["t", "p", 2]])));
    expect(ts.complete).toBe(false);
    expect(Math.max(...ts.markings.map((M) => M[0]))).toBe(16_384);
    expect(stepStats(ts)!.stopped.size).toBe(1);
    expect(ts.notes.join(" ")).toMatch(/step of more than 10,000 transitions/);
  });

  it("a step of thousands of different transitions", () => {
    const k = 9_000;
    const names = Array.from({ length: k }, (_, i) => i);
    const ts = stepSystem(toPTNet(net({ q: 0, ...Object.fromEntries(names.map((i) => [`p${i}`, 1])) }, names.map((i) => `t${i}`), names.map((i): ArcSpec => [`p${i}`, `t${i}`]))));
    expect(ts.markings).toHaveLength(2);
    expect(ts.complete).toBe(true);
  }, 20_000);
});

describe("stubborn sets", () => {
  it("find why a transition is disabled when a read and a normal arc share a place", () => {
    // t is disabled because q is empty. A read arc of weight 2 and a normal arc of weight 1 on p
    // need 2 tokens, not 3, so p is not the reason. `fill` can enable t, which then competes with v.
    const n = net(
      { p: 2, q: 0, r: 1, c: 1, x: 0, y: 0 },
      ["t", "v", "fill"],
      [["p", "t", 2, "read"], ["p", "t", 1], ["q", "t"], ["c", "t"], ["t", "y"], ["r", "fill"], ["fill", "q"], ["c", "v"], ["v", "x"]],
    );
    const pt = toPTNet(n);
    expect(deadMarkings(stubbornSystem(pt))).toEqual(deadMarkings(interleavingSystem(pt)));
  });

  it("keep the deadlocks of random nets with several kinds of arc", () => {
    let seed = 7;
    const rand = (k: number) => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % k;
    let reduced = 0;
    for (let round = 0; round < 300; round++) {
      const P = Array.from({ length: 12 }, (_, i) => `p${i}`);
      const T = ["t0", "t1", "t2", "t3", "t4"];
      const arcs: ArcSpec[] = [];
      for (const t of T) {
        const from = P[rand(12)];
        arcs.push([from, t]);
        // Often a second arc from the same place, or a test on another one.
        if (rand(2)) arcs.push([rand(2) ? from : P[rand(12)], t, 1 + rand(2), (["read", "read", "inhibitor"] as const)[rand(3)]]);
        if (rand(2)) arcs.push([t, P[rand(12)]]);
      }
      const pt = toPTNet(net(Object.fromEntries(P.map((p) => [p, rand(3)])), T, arcs));
      const full = interleavingSystem(pt, { maxStates: 500 });
      if (!full.complete) continue;
      const small = stubbornSystem(pt);
      reduced += small.stats.reducedStates;
      expect(deadMarkings(small)).toEqual(deadMarkings(full));
    }
    expect(reduced).toBeGreaterThan(100);
  }, 30_000);
});

describe("formulas", () => {
  it("numbers do not belong into a sum of places", () => {
    expect(() => parseCtl("sum(p, 2) > 3")).toThrow(/sum adds up the tokens of places; put numbers on the other side/);
    expect(formatCtl(parseCtl("sum(p, sum(q, r)) > 3"))).toBe("sum(p, sum(q, r)) > 3");
  });

  it("deeply nested sums give a message", () => {
    expect(() => parseCtl(`${"sum(".repeat(20_000)}p${")".repeat(20_000)} > 0`)).toThrow(/nested too deeply/);
  });

  it("odd place names keep their colour, quotes and backslashes", () => {
    const n = net({ "waiting room": "2`a ++ 1`b", 'the "big" one': "1`b", "a\\b": "3`a" }, [], [], {
      netClass: "coloured",
      colourSets: { "waiting room": "C", 'the "big" one': "C", "a\\b": "C" },
      declarations: { colourSets: [{ name: "C", type: "enum", values: ["a", "b"] }] },
    });
    const ts = interleavingSystem(toPTNet(n));
    for (const [name, colour, count] of [["waiting room", "a", 2], ["waiting room", undefined, 3], ['the "big" one', "b", 1], ["a\\b", "a", 3]] as const) {
      const text = `${placeRef(name, colour)} == ${count}`;
      expect([text, checkCtl(ts, text).status]).toEqual([text, "true"]);
      expect(formatCtl(parseCtl(text))).toBe(text);
    }
  });
});

describe("colour-blind projection", () => {
  const coloured = (places: Record<string, string>, arcs: ArcSpec[]) =>
    net(places, ["t"], arcs, {
      netClass: "coloured",
      colourSets: Object.fromEntries(Object.keys(places).map((p) => [p, "C"])),
      declarations: { colourSets: [{ name: "C", type: "enum", values: ["a", "b"] }], variables: [{ name: "x", colourSet: "C" }] },
    });
  const arcs = (n: Net) => {
    const { net: out, notes } = colourBlindProjection(n);
    const name = (id: string) => [...out.places, ...out.transitions].find((x) => x.id === id)!.name;
    return [...out.arcs.map((a) => `${name(a.source)} ${name(a.target)} ${a.kind} ${a.inscription}`), ...notes];
  };

  it("a read arc counts the tokens of all its colours", () => {
    expect(arcs(coloured({ p: "1`a ++ 1`b" }, [["p", "t", "a ++ 2`b", "read"]]))).toEqual(["p t read 3"]);
    // Two read arcs may see the same token, one for each colour is needed.
    expect(arcs(coloured({ p: "1`a" }, [["p", "t", "a", "read"], ["p", "t", "a", "read"]]))).toEqual(["p t read 1"]);
  });

  it("an inhibitor arc keeps its weight", () => {
    expect(arcs(coloured({ p: "1`a" }, [["p", "t", "3`x", "inhibitor"]]))).toEqual(["p t inhibitor 3"]);
    expect(arcs(coloured({ p: "1`a" }, [["p", "t", "x", "inhibitor"]]))).toEqual(["p t inhibitor 1"]);
    expect(arcs(coloured({ p: "1`a", q: "" }, [["p", "t", "2`x ++ 1`a", "inhibitor"], ["t", "q", "x"]]))).toEqual([
      "p t inhibitor 1",
      "t q normal 1",
      "The inhibitor arc between p and t has different weights in different bindings; the smallest, 1, is used.",
    ]);
  });

  it("a reset arc of single colours has no reading, one of the whole place does", () => {
    expect(arcs(coloured({ p: "1`a" }, [["p", "t", "", "reset"]]))).toEqual(["p t reset 0"]);
    expect(() => arcs(coloured({ p: "1`a" }, [["p", "t", "a", "reset"]]))).toThrow(/empties single colours only/);
  });
});

describe("modulo nets", () => {
  it("count the initial marking modulo the modulus, as every other marking", () => {
    const n = net({ p: 5, q: 0 }, ["t"], [["t", "q"]], { netClass: "modulo", modulus: 2 });
    expect(markings(interleavingSystem(toPTNet(n)))).toEqual(["1,0", "1,1"]);
  });
});
