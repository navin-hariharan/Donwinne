import { describe, expect, it } from "vitest";
import { Net, compile, emptyNet, enabledBindings, fire, markingKey } from "@pns/core";
import { edgesFrom, exploreStates, wayTo } from "../src/reachability";

/** Rings of places with one token each. A ring of length n without its last arc ends after n - 1 steps. */
function rings(lengths: number[], open = false): Net {
  const net = emptyNet("pt", "rings");
  lengths.forEach((n, r) => {
    for (let i = 0; i < n; i++) {
      net.places.push({ id: `p${r}_${i}`, name: `p${r}_${i}`, x: 0, y: 0, marking: i ? "" : "1" });
      if (open && i === n - 1) break;
      net.transitions.push({ id: `t${r}_${i}`, name: `t${r}_${i}`, x: 0, y: 0 });
      net.arcs.push({ id: `a${r}_${i}`, source: `p${r}_${i}`, target: `t${r}_${i}`, kind: "normal", inscription: "" });
      net.arcs.push({ id: `b${r}_${i}`, source: `t${r}_${i}`, target: `p${r}_${(i + 1) % n}`, kind: "normal", inscription: "" });
    }
  });
  return net;
}

describe("exploring the reachability graph", () => {
  it("finds every state once, and the ways to them", async () => {
    const cn = compile(rings([3, 4], true));
    const rg = await exploreStates(cn, 1000);
    expect(rg).toMatchObject({ complete: true, bound: 1 });
    expect(rg.error).toBeUndefined();
    expect(rg.states).toHaveLength(12);
    expect(rg.edges).toHaveLength(2 * 4 + 3 * 3);
    expect(new Set(rg.states.map(markingKey)).size).toBe(12);
    expect(rg.states.flatMap((_, i) => edgesFrom(rg, i))).toEqual(rg.edges);
    expect(rg.dead).toEqual(new Set([11]));
    rg.states.forEach((state, i) => {
      let M = rg.states[0];
      for (const step of wayTo(rg, i)) {
        const t = cn.transitions.find((x) => x.id === step.t)!;
        M = fire(cn, t.index, enabledBindings(cn, t.index, M).bindings[0], M);
      }
      expect(markingKey(M)).toBe(markingKey(state));
    });
  });

  it("does not call a state dead because the limit was reached", async () => {
    const rg = await exploreStates(compile(rings([10], true)), 4);
    expect(rg.states).toHaveLength(4);
    expect(rg.complete).toBe(false);
    expect(rg.dead.size).toBe(0);
    expect((await exploreStates(compile(rings([4], true)), 4)).complete).toBe(true);
  });

  it("lets the page work meanwhile, and can be stopped", async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    const rg = await exploreStates(compile(rings([40, 40, 40, 40])), 1_000_000, stop.signal);
    expect(rg.complete).toBe(false);
    expect(rg.states.length).toBeLessThan(500_000);
    expect(rg.error).toBeUndefined();
    const unexplored = rg.states.length - 1;
    expect(edgesFrom(rg, unexplored)).toEqual([]);
    expect(rg.dead.has(unexplored)).toBe(false);
  });

  it("says which transition has a mistake", async () => {
    const net = rings([2]);
    net.netClass = "xpt";
    net.arcs[0].inscription = "1 / p0_1";
    const rg = await exploreStates(compile(net), 100);
    expect(rg.error).toMatch(/^t0_0: /);
    expect(rg.complete).toBe(false);
  });
});
