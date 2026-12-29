// General properties of composite APNs (Konios 2015, Sec. 4.3-4.4), checked over composite step nets
// generated at random from a root net by forward (Def. 8) and backward (Def. 12) compositions.
import { describe, expect, it } from "vitest";
import { Net, markingKey } from "@pns/core";
import { Colour, basicStepNet, oneStepNet, rootNet } from "../src/blocks";
import { backwardCompose, forwardCompose, isCompositeStepNet, isForwardCompositeStepNet } from "../src/compose";
import { fig410, fig411, fig412, fig49 } from "../src/model-figures";
import { analyseApn, controlPlacesOf } from "../src/model-structure";
import {
  interleavingGraphAsync,
  isKBounded,
  isLive,
  isLiveMarking,
  liveTransitions,
  isOrdinary,
  isPure,
  isReversible,
  isStructurallyBounded,
  placeBounds,
  reachabilityGraph,
} from "../src/model-properties";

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

interface Gen {
  net: Net;
  forwardOnly: boolean;
  selfLoop: boolean;
}

/** A random composite step net: a root net and `steps` compositions, each forward or backward. */
function randomComposite(seed: number, steps: number, opts: { forwardOnly?: boolean; selfLoops?: boolean } = {}): Gen {
  const r = rng(seed);
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const users = (): Colour[] => pick([["b"], ["w"], ["b", "w"]]);
  let net = rootNet({ place: "r", control: "ctrl_r", users: ["b", "w"], blocked: r() < 0.2 ? ["b"] : [] });
  let forwardOnly = true;
  let selfLoop = false;
  for (let i = 1; i <= steps; i++) {
    const decisions = Array.from({ length: 1 + Math.floor(r() * 2) }, () => ({ users: users() }));
    const G = analyseApn(net).gluing;
    const s = analyseApn(net);
    const pairs = G.flatMap((a) => G.map((b) => [a, b] as const)).filter(([a, b]) => (opts.selfLoops || a !== b) && !s.steps.some((x) => x.start === a && x.finish === b));
    if (!opts.forwardOnly && G.length > 1 && pairs.length && r() < 0.45) {
      const [g1, g2] = pick(pairs);
      net = backwardCompose(net, g1, g2, oneStepNet({ start: `s${i}`, finish: `f${i}`, step: `t${i}`, decisions }));
      forwardOnly = false;
      selfLoop ||= g1 === g2;
    } else {
      net = forwardCompose(net, pick(G), basicStepNet({ start: `s${i}`, finish: `q${i}`, step: `t${i}`, decisions }));
    }
  }
  return { net, forwardOnly, selfLoop };
}

const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);

describe("Sec. 4.3: composition produces composite step nets", () => {
  it("Def. 9: forward compositions of a root net give forward composite step nets", () => {
    for (const seed of SEEDS) {
      const { net } = randomComposite(seed, 4, { forwardOnly: true });
      expect(isForwardCompositeStepNet(net), `seed ${seed}`).toMatchObject({ ok: true });
    }
  });

  it("Def. 13: forward and backward compositions give composite step nets, whatever the order (the inhibitor arcs do not depend on it)", () => {
    for (const seed of SEEDS) {
      const { net } = randomComposite(seed, 5, { selfLoops: true });
      expect(isCompositeStepNet(net), `seed ${seed}`).toMatchObject({ ok: true });
    }
  });

  it("Sec. 4.3.1.1: in a forward composite step net every gluing place has exactly one control place", () => {
    for (const seed of SEEDS) {
      const { net } = randomComposite(seed, 4, { forwardOnly: true });
      const s = analyseApn(net);
      for (const g of s.gluing) expect(controlPlacesOf(net, g, s).length, `seed ${seed}`).toBe(1);
    }
  });

  it("Sec. 4.3.1.1: so each forward composition adds a single colour-sensitive inhibitor arc", () => {
    for (const seed of SEEDS.slice(0, 10)) {
      const { net } = randomComposite(seed, 3, { forwardOnly: true });
      const before = net.arcs.filter((a) => a.kind === "inhibitor").length;
      const g = analyseApn(net).gluing[0];
      const after = forwardCompose(net, g, basicStepNet({ start: "x", finish: "y", step: "tx" }));
      expect(after.arcs.filter((a) => a.kind === "inhibitor").length).toBe(before + 1);
    }
  });

  it("Def. 12: backward composition keeps the gluing places, G' = G", () => {
    const n = forwardCompose(rootNet({ place: "r", users: ["b"] }), "r", basicStepNet({ start: "s", finish: "q", step: "t" }));
    const m = backwardCompose(n, "q", "r", oneStepNet({ start: "a", finish: "c", step: "back" }));
    expect(analyseApn(m).gluing.sort()).toEqual(analyseApn(n).gluing.sort());
  });
});

describe("Sec. 4.4.2: structural properties", () => {
  it("Lemma 2: a composite APN made by forward or backward compositions is pure (Def. 18)", () => {
    for (const seed of SEEDS) {
      const { net } = randomComposite(seed, 5);
      expect(isPure(net), `seed ${seed}`).toMatchObject({ ok: true });
    }
    for (const n of [fig49(), fig410(), fig411(), fig412()]) expect(isPure(n).ok).toBe(true);
  });

  it("Lemma 2 needs g1 ≠ g2: Def. 12 allows g1 = g2, and that step is a self-loop, so the net is not pure", () => {
    const n = forwardCompose(rootNet({ place: "r", users: ["b"] }), "r", basicStepNet({ start: "s", finish: "q", step: "t" }));
    const m = backwardCompose(n, "q", "q", oneStepNet({ start: "a", finish: "c", step: "stay" }));
    expect(isCompositeStepNet(m).ok).toBe(true);
    expect(isPure(m)).toMatchObject({ ok: false, reason: expect.stringMatching(/q is both a pre-place and a post-place of stay/) });
  });

  it("Lemma 3: a composite APN made by forward or backward compositions is ordinary (Def. 19)", () => {
    for (const seed of SEEDS) {
      const { net } = randomComposite(seed, 5, { selfLoops: true });
      expect(isOrdinary(net), `seed ${seed}`).toMatchObject({ ok: true });
    }
  });

  it("Def. 19: an arc of weight 2 makes a net not ordinary", () => {
    const n = fig49();
    n.arcs[0] = { ...n.arcs[0], inscription: "2`x" };
    expect(isOrdinary(n).ok).toBe(false);
  });
});

describe("Sec. 4.4.1: behavioural properties", () => {
  it("Lemma 1: an APN net is live iff all its reachable markings are live (Defs 14-15)", () => {
    for (const seed of SEEDS.slice(0, 16)) {
      const { net } = randomComposite(seed, 3);
      const g = reachabilityGraph(net);
      expect(g.complete).toBe(true);
      const allLive = g.markings.every((_, i) => isLiveMarking(net, i, g).ok);
      expect(isLive(net, g).ok, `seed ${seed}`).toBe(allLive);
    }
    const bidirectional = fig410();
    const g = reachabilityGraph(bidirectional);
    expect(isLive(bidirectional, g).ok).toBe(true);
    expect(g.markings.every((_, i) => isLiveMarking(bidirectional, i, g).ok)).toBe(true);
  });

  it("Def. 14: Fig. 4.9 is not live (the users stop in p6 or p13), Fig. 4.10 is", () => {
    expect(isLive(fig49())).toMatchObject({ ok: false, reason: expect.stringMatching(/t1/) });
    expect(isLive(fig410()).ok).toBe(true);
  });

  it("Defs 16-17 and Sec. 3.2: with capacity 1 per colour, composite APNs are 1-bounded and structurally bounded", () => {
    for (const seed of SEEDS.slice(0, 16)) {
      const { net } = randomComposite(seed, 3);
      const g = reachabilityGraph(net);
      expect(isKBounded(net, 1, g), `seed ${seed}`).toMatchObject({ ok: true });
      expect(isStructurallyBounded(net).ok).toBe(true);
    }
  });

  it("Def. 17: an APN whose places carry no explicit capacity is still structurally bounded, K being 1 per colour (regression)", () => {
    const { net } = randomComposite(3, 3);
    const bare = { ...net, places: net.places.map(({ capacity: _c, ...p }) => p) };
    expect(isStructurallyBounded(bare)).toMatchObject({ ok: true });
    expect(isStructurallyBounded(bare).reason).toMatch(/Structurally 1-bounded/);
    // A P/T net without capacities stays undecided.
    expect(isStructurallyBounded({ ...bare, netClass: "pt" }).ok).toBe(false);
  });

  it("Def. 16: the bound is per structured place (p, c); a place may hold one token of each colour", () => {
    const b = placeBounds(fig49());
    const p1 = fig49().places.find((p) => p.name === "p1")!.id;
    expect(b.get(p1)).toEqual({ perColour: 1, total: 2, complete: true, provenPerColour: 1, provenTotal: 2 });
  });

  it("Defs 10, 14, 17: a partly explored state space leaves liveness and reversibility undecided", () => {
    const net = fig410();
    const g = reachabilityGraph(net, { limit: 2 });
    expect(g.complete).toBe(false);
    expect(g.open?.length).toBeGreaterThan(0);
    expect(isLive(net, g)).toMatchObject({ ok: false, unknown: true });
    expect(isReversible(net, g)).toMatchObject({ ok: false, unknown: true });
    // Every transition is unknown, never "not live", on a graph with no proven bottom component.
    expect([...liveTransitions(net, g).values()].every((v) => v === null)).toBe(true);
    // The live marking check: transitions not seen in the explored part are unknown, not missing.
    const unseen = isLiveMarking(net, 0, g);
    expect(unseen).toMatchObject({ ok: false, unknown: true });
    expect(unseen.reason).toMatch(/Not decided/);
    // Exceeding k in the explored part decides it.
    expect(isKBounded(net, 0, g).unknown).toBeUndefined();
  });

  it("Defs 16-17: bounds on a partial graph are observed, and proven only by capacities", () => {
    const net = fig410();
    const g = reachabilityGraph(net, { limit: 2 });
    const b = [...placeBounds(net, g).values()];
    expect(b.every((x) => !x.complete && x.provenTotal === null)).toBe(true);
    // Ambient places have capacity 1 per colour unless given, so the per-colour bound is proven.
    expect(b.every((x) => x.provenPerColour === 1 && x.perColour <= 1)).toBe(true);
    expect(isKBounded(net, 5, g)).toMatchObject({ ok: true, reason: expect.stringMatching(/capacity/) });
    // Without capacities nothing above the observed maximum is proven (uncoloured P/T view of the same check).
    const pt = { ...net, places: net.places.map((p) => ({ ...p, capacity: 3 })) };
    const g2 = reachabilityGraph(pt, { limit: 2 });
    expect([...placeBounds(pt, g2).values()].every((x) => x.provenPerColour === 3)).toBe(true);
  });

  it("Defs 14-15: a proven dead end decides 'not live' even on a partial graph", () => {
    // Fig. 4.9 stops in p6 or p13: with a limit that still contains such a dead end, the
    // transitions that never fire there are proven not live.
    const net = fig49();
    const full = reachabilityGraph(net);
    const dead = full.markings.findIndex((_, i) => !full.edges.some((e) => e.from === i));
    expect(dead).toBeGreaterThan(0);
    const g = reachabilityGraph(net, { limit: dead + 1 });
    expect(g.complete).toBe(false);
    expect(g.open ?? []).not.toContain(dead);
    expect(isLive(net, g)).toMatchObject({ ok: false });
    expect(isLive(net, g).unknown).toBeUndefined();
    expect(isLiveMarking(net, dead, g)).toMatchObject({ ok: false });
    expect(isLiveMarking(net, dead, g).unknown).toBeUndefined();
    expect(isLiveMarking(net, dead, full).ok).toBe(false);
  });

  it("Def. 10 and Sec. 4.3.2.2.1: the bidirectional step lets users undo the last action, so it is cyclic/reversible", () => {
    expect(isReversible(fig410())).toMatchObject({ ok: true });
  });

  it("Def. 10: forward composite nets are not cyclic/reversible (Sec. 4.3.2: forward composition never returns to a place)", () => {
    expect(isReversible(fig49()).ok).toBe(false);
    for (const seed of SEEDS.slice(0, 10)) {
      const { net } = randomComposite(seed, 2, { forwardOnly: true });
      const blocked = net.places.find((p) => p.name === "ctrl_r")!.marking === "b";
      if (!blocked) expect(isReversible(net).ok, `seed ${seed}`).toBe(false);
    }
  });

  it("gives the same interleaving graph with pauses, and the part found so far when it is stopped", async () => {
    const { net } = randomComposite(9, 5);
    const whole = reachabilityGraph(net, { semantics: "interleaving" });
    expect(await interleavingGraphAsync(net)).toEqual(whole);
    // Stopped before it starts, only the initial marking is known, and its successors are open.
    const stop = new AbortController();
    stop.abort();
    const part = await interleavingGraphAsync(net, { signal: stop.signal });
    expect(part.markings.map(markingKey)).toEqual([markingKey(whole.markings[0])]);
    expect(part).toMatchObject({ complete: false, open: [0] });
  });

  it("with capacity 1, interleaving firing reaches the same markings as the step semantics (model-properties)", () => {
    for (const seed of SEEDS.slice(0, 16)) {
      const { net } = randomComposite(seed, 3);
      const a = new Set(reachabilityGraph(net).markings.map(markingKey));
      const b = new Set(reachabilityGraph(net, { semantics: "interleaving" }).markings.map(markingKey));
      expect([...a].sort(), `seed ${seed}`).toEqual([...b].sort());
    }
  });
});
