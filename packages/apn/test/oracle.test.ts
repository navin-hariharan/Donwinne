// Independent mathematical cross-check of the APN (Konios Sec. 3.3) and T-APN (Sec. 5.2) step
// semantics. The oracle below is written straight from the definitions, over plain maps from
// structured places (p, g) to token counts, and shares no code with the package: it enumerates
// every subset of structured transitions by brute force, checks
//   1. Pre(U) ≤ M,
//   2. M + Post(U) ≤ K (strict) or M − Pre(U) + Post(U) ≤ K (weak, the footnote rule for self-loops),
//   3. APN: no (t, c) ∈ U has a colour-sensitive inhibitor place holding c;
//      T-APN: the arcs over the complementary colour set carry f(c), and Gd((t, c)) holds,
// fires M' = M − Pre(U) + Post(U), and builds CRG(N) breadth first. Random APNs and T-APNs are
// then compared with the package's enabledSteps, isStepEnabled, fireStep, conflicts and
// concurrentReachabilityGraph: same enabled steps, same maximal steps, same successor markings,
// same reachable markings and the same labelled edges.
import { describe, expect, it } from "vitest";
import { ColourSetDecl, Marking, Net } from "@pns/core";
import {
  asAmbient,
  ambientErrors,
  ambientInitialMarking,
  concurrentReachabilityGraph,
  conflicts,
  enabledSteps,
  fireStep,
  isStepEnabled,
  markingFrom,
  type CapacityRule,
  type Step,
} from "../src/index";

// ---- a small seeded generator ------------------------------------------------------------------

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

// ---- the abstract model the oracle works on ----------------------------------------------------

interface AbsPlace {
  name: string;
  /** Colours the place may hold: identity colours, or (T-APN special places) complementary colours. */
  colours: string[];
  special: boolean;
  capacity: number;
  initial: Record<string, number>;
}

interface AbsTransition {
  name: string;
  pre: string[];
  post: string[];
  inhibitors: string[]; // APN only
  modes: string[]; // C(t) after the guard
}

interface AbsNet {
  kind: "apn" | "tapn";
  colours: string[];
  /** T-APN: f(c), the complementary colour of c. */
  f: Record<string, string>;
  places: AbsPlace[];
  transitions: AbsTransition[];
}

const COLOURS = ["b", "w", "r"];
const COMPLEMENTS = ["g", "l", "k"];

function randomAbsNet(seed: number, kind: "apn" | "tapn"): AbsNet {
  const r = rng(seed * 7919 + (kind === "tapn" ? 17 : 3));
  const nColours = r() < 0.7 ? 2 : 3;
  const colours = COLOURS.slice(0, nColours);
  const f = Object.fromEntries(colours.map((c, i) => [c, COMPLEMENTS[i]]));
  const subset = <T,>(xs: T[], p: number) => xs.filter(() => r() < p);
  const nPlaces = 3 + Math.floor(r() * 3);
  const places: AbsPlace[] = [];
  for (let i = 0; i < nPlaces; i++) {
    const special = kind === "tapn" && r() < 0.3;
    const base = special ? colours.map((c) => f[c]) : colours;
    let cs = subset(base, 0.75);
    if (!cs.length) cs = [base[Math.floor(r() * base.length)]];
    const capacity = special ? 1 : r() < 0.6 ? 1 : 2;
    const initial: Record<string, number> = {};
    for (const c of cs) {
      const n = Math.floor(r() * (capacity + 1) * 0.8);
      if (n) initial[c] = n;
    }
    places.push({ name: `p${i + 1}`, colours: cs, special, capacity, initial });
  }
  const nTrans = 2 + Math.floor(r() * 3);
  const transitions: AbsTransition[] = [];
  const names = places.map((p) => p.name);
  for (let i = 0; i < nTrans; i++) {
    let pre = subset(names, 0.35);
    let post = subset(names, 0.35);
    if (pre.length > 2) pre = pre.slice(0, 2);
    if (post.length > 2) post = post.slice(0, 2);
    if (!pre.length && !post.length) (r() < 0.5 ? pre : post).push(names[Math.floor(r() * names.length)]);
    const inhibitors = kind === "apn" && r() < 0.4 ? subset(names.filter((p) => !pre.includes(p) && !post.includes(p)), 0.4).slice(0, 1) : [];
    let modes = subset(colours, 0.8);
    if (!modes.length) modes = [colours[0]];
    transitions.push({ name: `t${i + 1}`, pre, post, inhibitors, modes });
  }
  return { kind, colours, f, places, transitions };
}

/** The same net as a Donwinne Net: enum colour sets, variable x (and x_bar), guards for C(t). */
function toNet(a: AbsNet): Net {
  const sets: ColourSetDecl[] = [{ name: "Dot", type: "dot" }, { name: "Cl", type: "enum", values: a.colours }];
  const vars = [{ name: "x", colourSet: "Cl" }];
  if (a.kind === "tapn") {
    sets.push({ name: "Cl_bar", type: "enum", values: a.colours.map((c) => a.f[c]), complementOf: "Cl" });
    vars.push({ name: "x_bar", colourSet: "Cl_bar" });
  }
  const setOf = new Map<string, string>();
  for (const p of a.places) {
    const key = p.colours.join("_");
    if (!setOf.has(key)) {
      const name = `CS_${key}`;
      // A place-specific set is a subset of Cl (or of Cl_bar), so it does not declare new colours.
      sets.push({ name, type: "subset", components: [p.special ? "Cl_bar" : "Cl"], predicate: p.colours.map((c) => `x = ${c}`).join(" or ") });
      setOf.set(key, name);
    }
  }
  const special = new Set(a.places.filter((p) => p.special).map((p) => p.name));
  const arcs: Net["arcs"] = [];
  for (const t of a.transitions) {
    const insc = (p: string) => (special.has(p) ? "x_bar" : "x");
    for (const p of t.pre) arcs.push({ id: `a${arcs.length}`, source: p, target: t.name, kind: "normal", inscription: insc(p) });
    for (const p of t.post) arcs.push({ id: `a${arcs.length}`, source: t.name, target: p, kind: "normal", inscription: insc(p) });
    for (const p of t.inhibitors) arcs.push({ id: `a${arcs.length}`, source: p, target: t.name, kind: "inhibitor", inscription: "x" });
  }
  const marking = (p: AbsPlace) =>
    Object.entries(p.initial)
      .map(([c, n]) => (n === 1 ? c : `${n}\`${c}`))
      .join(" ++ ");
  return {
    format: "pns/1",
    name: "oracle",
    netClass: a.kind,
    places: a.places.map((p) => ({ id: p.name, name: p.name, x: 0, y: 0, marking: marking(p), colourSet: setOf.get(p.colours.join("_")), capacity: p.capacity })),
    transitions: a.transitions.map((t) => ({
      id: t.name,
      name: t.name,
      x: 0,
      y: 0,
      ...(t.modes.length < a.colours.length ? { guard: t.modes.map((c) => `x = ${c}`).join(" or ") } : {}),
    })),
    arcs,
    declarations: { colourSets: sets, variables: vars, constants: [] },
  };
}

// ---- the oracle -----------------------------------------------------------------------------------

type OMarking = Map<string, number>; // "p|g" -> count, zero entries absent
type OStep = [t: string, c: string][]; // a set or (for isStepEnabled) a multiset of structured transitions

const sp = (p: string, g: string) => `${p}|${g}`;
const get = (M: OMarking, k: string) => M.get(k) ?? 0;
const okey = (M: OMarking) =>
  [...M.entries()]
    .filter(([, n]) => n)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, n]) => `${k}=${n}`)
    .join(",");
const stepKey = (U: OStep) =>
  U.map(([t, c]) => `${t}:${c}`)
    .sort()
    .join("|");

class Oracle {
  readonly place: Map<string, AbsPlace>;
  readonly st: [string, string][];
  constructor(readonly a: AbsNet) {
    this.place = new Map(a.places.map((p) => [p.name, p]));
    this.st = a.transitions.flatMap((t) => t.modes.map((c): [string, string] => [t.name, c]));
  }
  /** The colour an arc between t and p carries in mode c: c, or f(c) at a complementary place. */
  colour(p: string, c: string) {
    return this.place.get(p)!.special ? this.a.f[c] : c;
  }
  K(p: string, g: string) {
    const pl = this.place.get(p)!;
    return pl.colours.includes(g) ? pl.capacity : 0;
  }
  initial(): OMarking {
    const M: OMarking = new Map();
    for (const p of this.a.places) for (const [c, n] of Object.entries(p.initial)) M.set(sp(p.name, c), n);
    return M;
  }
  tr(name: string) {
    return this.a.transitions.find((t) => t.name === name)!;
  }
  pre(U: OStep) {
    const m: OMarking = new Map();
    for (const [t, c] of U) for (const p of this.tr(t).pre) m.set(sp(p, this.colour(p, c)), get(m, sp(p, this.colour(p, c))) + 1);
    return m;
  }
  post(U: OStep) {
    const m: OMarking = new Map();
    for (const [t, c] of U) for (const p of this.tr(t).post) m.set(sp(p, this.colour(p, c)), get(m, sp(p, this.colour(p, c))) + 1);
    return m;
  }
  /** Some (t, c) consumes and produces the same structured place. */
  selfLoop() {
    return this.st.some(([t, c]) => {
      const T = this.tr(t);
      return T.pre.some((p) => T.post.includes(p) && this.colour(p, c) === this.colour(p, c));
    });
  }
  enabled(M: OMarking, U: OStep, rule: "strict" | "weak"): boolean {
    if (!U.length) return false;
    for (const [t, c] of U) if (!this.tr(t).modes.includes(c)) return false;
    const pre = this.pre(U);
    const post = this.post(U);
    for (const [k, n] of pre) if (n > get(M, k)) return false; // 1.
    for (const [k, n] of post) {
      const [p, g] = k.split("|");
      const base = get(M, k) - (rule === "weak" ? get(pre, k) : 0);
      if (base + n > this.K(p, g)) return false; // 2.
    }
    for (const [t, c] of U) for (const p of this.tr(t).inhibitors) if (get(M, sp(p, c)) > 0) return false; // 3. (APN)
    return true;
  }
  fire(M: OMarking, U: OStep): OMarking {
    const next = new Map(M);
    for (const [k, n] of this.pre(U)) next.set(k, get(next, k) - n);
    for (const [k, n] of this.post(U)) next.set(k, get(next, k) + n);
    for (const [k, n] of [...next]) if (!n) next.delete(k);
    return next;
  }
  /** All enabled steps (non-empty subsets of the structured transitions), by brute force. */
  steps(M: OMarking, rule: "strict" | "weak"): OStep[] {
    const out: OStep[] = [];
    const n = this.st.length;
    for (let mask = 1; mask < 1 << n; mask++) {
      const U = this.st.filter((_, i) => mask & (1 << i));
      if (this.enabled(M, U, rule)) out.push(U);
    }
    return out;
  }
  maximal(steps: OStep[]): OStep[] {
    const keys = steps.map((U) => new Set(U.map(([t, c]) => `${t}:${c}`)));
    return steps.filter((U, i) => !keys.some((k, j) => j !== i && k.size > U.length && [...keys[i]].every((x) => k.has(x))));
  }
  crg(rule: "strict" | "weak", maximalOnly = false) {
    const M0 = this.initial();
    const states = new Map<string, OMarking>([[okey(M0), M0]]);
    const edges = new Set<string>();
    const queue = [M0];
    while (queue.length) {
      const M = queue.shift()!;
      let steps = this.steps(M, rule);
      if (maximalOnly) steps = this.maximal(steps);
      for (const U of steps) {
        const M2 = this.fire(M, U);
        const k2 = okey(M2);
        if (!states.has(k2)) {
          states.set(k2, M2);
          queue.push(M2);
        }
        edges.add(`${okey(M)} -${stepKey(U)}-> ${k2}`);
      }
    }
    return { states, edges };
  }
}

// ---- bridging the two representations (reading only) -----------------------------------------

function fromLib(net: Net, M: Marking): OMarking {
  const an = asAmbient(net);
  const out: OMarking = new Map();
  for (const p of an.cn.places) for (const [v, n] of M[p.slot].entries()) if (n) out.set(sp(p.name, String(v)), n);
  return out;
}

function toLib(net: Net, M: OMarking): Marking {
  const pairs: string[] = [];
  for (const [k, n] of M) {
    const [p, g] = k.split("|");
    for (let i = 0; i < n; i++) pairs.push(`(${p},${g})`);
  }
  return markingFrom(net, pairs);
}

const libStep = (U: OStep): Step => U.map(([t, c]) => ({ transition: t, colour: c }));
const libKey = (U: Step) =>
  U.map((s) => `${s.transition}:${String(s.colour)}`)
    .sort()
    .join("|");

// ---- the comparisons ---------------------------------------------------------------------------

const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);

describe.each(["apn", "tapn"] as const)("%s: the step semantics agree with a brute-force oracle", (kind) => {
  it.each(SEEDS)("seed %i: enabled steps, maximal steps and firing in every reachable marking", (seed) => {
    const a = randomAbsNet(seed, kind);
    const net = toNet(a);
    expect(ambientErrors(net)).toEqual([]);
    const o = new Oracle(a);
    expect(okey(fromLib(net, ambientInitialMarking(net)))).toBe(okey(o.initial()));
    for (const rule of ["strict", "weak"] as const) {
      for (const M of o.crg(rule).states.values()) {
        const LM = toLib(net, M);
        expect(okey(fromLib(net, LM))).toBe(okey(M));
        const want = o.steps(M, rule);
        const got = enabledSteps(net, LM, { capacityRule: rule });
        expect(got.truncated).toBe(false);
        expect(got.steps.map(libKey).sort()).toEqual(want.map(stepKey).sort());
        const gotMax = enabledSteps(net, LM, { capacityRule: rule, maximalOnly: true });
        expect(gotMax.steps.map(libKey).sort()).toEqual(o.maximal(want).map(stepKey).sort());
        // Singletons: the structured transitions enabled on their own.
        expect(got.enabled.map((s) => libKey([s])).sort()).toEqual(want.filter((U) => U.length === 1).map(stepKey).sort());
        for (const U of want) expect(okey(fromLib(net, fireStep(net, LM, libStep(U), { capacityRule: rule })))).toBe(okey(o.fire(M, U)));
      }
    }
  });

  it.each(SEEDS)("seed %i: CRG(N) has the oracle's markings and labelled edges", (seed) => {
    const a = randomAbsNet(seed, kind);
    const net = toNet(a);
    const o = new Oracle(a);
    const rules: [CapacityRule, "strict" | "weak"][] = [
      ["strict", "strict"],
      ["weak", "weak"],
      ["auto", o.selfLoop() ? "weak" : "strict"],
    ];
    for (const [libRule, rule] of rules) {
      for (const maximalOnly of [false, true]) {
        const want = o.crg(rule, maximalOnly);
        const g = concurrentReachabilityGraph(net, { capacityRule: libRule, maximalOnly, maxStates: 50_000, maxEdges: 500_000 });
        expect(g.complete).toBe(true);
        const keys = g.states.map((M) => okey(fromLib(net, M)));
        expect(new Set(keys).size).toBe(keys.length);
        expect([...keys].sort()).toEqual([...want.states.keys()].sort());
        const edges = g.edges.map((e) => `${keys[e.from]} -${libKey(e.step)}-> ${keys[e.to]}`);
        expect(new Set(edges).size).toBe(edges.length);
        expect(edges.sort()).toEqual([...want.edges].sort());
        // Dead markings: exactly those without an enabled step.
        const dead = g.deadlocks.map((i) => keys[i]).sort();
        expect(dead).toEqual([...want.states.entries()].filter(([, M]) => !o.steps(M, rule).length).map(([k]) => k).sort());
      }
    }
  });

  it.each(SEEDS)("seed %i: multiset steps and Def. 4 conflicts", (seed) => {
    const a = randomAbsNet(seed, kind);
    const net = toNet(a);
    const o = new Oracle(a);
    const r = rng(seed + 1000);
    const rule = "strict" as const;
    for (const M of [...o.crg(rule).states.values()].slice(0, 25)) {
      const LM = toLib(net, M);
      // Random multisets of structured transitions (a (t, c) may repeat: auto-concurrency).
      for (let i = 0; i < 20 && o.st.length; i++) {
        const U: OStep = Array.from({ length: 1 + Math.floor(r() * 3) }, () => o.st[Math.floor(r() * o.st.length)]);
        expect(isStepEnabled(net, LM, libStep(U), { capacityRule: rule }), `${stepKey(U)} at ${okey(M)}`).toBe(o.enabled(M, U, rule));
      }
      // Def. 4: (t, c) and (t', c') each enabled, but not together.
      const single = o.st.filter((x) => o.enabled(M, [x], rule));
      const want: string[] = [];
      for (let i = 0; i < single.length; i++)
        for (let j = i + 1; j < single.length; j++) if (!o.enabled(M, [single[i], single[j]], rule)) want.push(stepKey([single[i], single[j]]));
      const got = conflicts(net, LM, { capacityRule: rule }).map(([x, y]) => libKey([x, y]));
      expect(got.sort()).toEqual(want.sort());
    }
  });
});

describe("the oracle itself reproduces the thesis's hand-worked examples", () => {
  it("Fig. 3.1: t fires in mode b only (p5 holds w), CRG M0 --{(t,b)}--> M1", () => {
    const a: AbsNet = {
      kind: "apn",
      colours: ["b", "w"],
      f: {},
      places: [
        { name: "p1", colours: ["b", "w"], special: false, capacity: 1, initial: { b: 1, w: 1 } },
        { name: "p2", colours: ["b", "w"], special: false, capacity: 1, initial: { b: 1, w: 1 } },
        { name: "p3", colours: ["b", "w"], special: false, capacity: 1, initial: {} },
        { name: "p4", colours: ["b", "w"], special: false, capacity: 1, initial: {} },
        { name: "p5", colours: ["w"], special: false, capacity: 1, initial: { w: 1 } },
      ],
      transitions: [{ name: "t", pre: ["p1", "p2"], post: ["p3", "p4"], inhibitors: ["p5"], modes: ["b", "w"] }],
    };
    const o = new Oracle(a);
    const g = o.crg("strict");
    expect(g.states.size).toBe(2);
    expect([...g.edges]).toEqual(["p1|b=1,p1|w=1,p2|b=1,p2|w=1,p5|w=1 -t:b-> p1|w=1,p2|w=1,p3|b=1,p4|b=1,p5|w=1"]);
    // {(t,b),(t,b)} needs two black tokens in p1 and p2 (Sec. 3.3).
    expect(o.enabled(o.initial(), [["t", "b"], ["t", "b"]], "strict")).toBe(false);
  });

  it("Fig. 5.1: the grey complement in p5 lets t fire in mode b only", () => {
    const a: AbsNet = {
      kind: "tapn",
      colours: ["b", "w"],
      f: { b: "g", w: "l" },
      places: [
        { name: "p1", colours: ["b", "w"], special: false, capacity: 1, initial: { b: 1, w: 1 } },
        { name: "p2", colours: ["b", "w"], special: false, capacity: 1, initial: { b: 1, w: 1 } },
        { name: "p3", colours: ["b", "w"], special: false, capacity: 1, initial: {} },
        { name: "p4", colours: ["b", "w"], special: false, capacity: 1, initial: {} },
        { name: "p5", colours: ["g"], special: true, capacity: 1, initial: { g: 1 } },
      ],
      transitions: [{ name: "t", pre: ["p1", "p2", "p5"], post: ["p3", "p4"], inhibitors: [], modes: ["b", "w"] }],
    };
    const o = new Oracle(a);
    expect(o.steps(o.initial(), "strict").map(stepKey)).toEqual(["t:b"]);
  });
});
