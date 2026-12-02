// Large state spaces: exploration, model checking and partial-order reduction on net families with
// closed-form state counts, at sizes of 10^4 to 10^5 states. The counts check correctness at scale;
// the time budgets are generous (about 10x what a laptop needs) so that only a real regression,
// such as an accidental quadratic step, fails them. Timings to compare are in bench/statespace.bench.ts.
import { describe, expect, it } from "vitest";
import { checkCtl, explore, interleavingSystem, stubbornSystem, toPTNet } from "@pns/analysis";
import { binomial, lucas, oneShots, philosophers, ring, toggles } from "./families";

const timed = <T,>(f: () => T): [T, number] => {
  const t0 = performance.now();
  const r = f();
  return [r, performance.now() - t0];
};

describe("closed-form state counts at scale", () => {
  it("2^16 = 65,536 states of 16 independent toggles, all reversible, none dead", () => {
    const [ss, ms] = timed(() => explore(toPTNet(toggles(16)), 1_000_000));
    expect(ss.truncated).toBe(false);
    expect(ss.markings.length).toBe(65_536);
    expect(ss.from.length).toBe(16 * 65_536); // every state has 16 successors
    expect(ss.dead).toEqual([]);
    expect(ms).toBeLessThan(20_000);
  });

  it("C(21, 10) = 352,716 states of 10 tokens on a ring of 12 places", () => {
    const [ss, ms] = timed(() => explore(toPTNet(ring(12, 10)), 1_000_000));
    expect(ss.truncated).toBe(false);
    expect(ss.markings.length).toBe(binomial(21, 10));
    // Every marking has one successor per marked place; tokens are conserved.
    for (let i = 0; i < ss.markings.length; i += 997) expect(ss.markings[i].reduce((a, b) => a + b, 0)).toBe(10);
    expect(ms).toBeLessThan(60_000);
  });

  it.each([10, 16, 20])("Lucas L_%i states for dining philosophers", (n) => {
    const ss = explore(toPTNet(philosophers(n)), 1_000_000);
    expect(ss.truncated).toBe(false);
    expect(ss.markings.length).toBe(lucas(n));
    expect(ss.dead).toEqual([]);
  });

  it("stops exactly at the state limit and says so", () => {
    const ss = explore(toPTNet(toggles(20)), 50_000);
    expect(ss.truncated).toBe(true);
    expect(ss.markings.length).toBe(50_000);
  });
});

describe("model checking on large transition systems", () => {
  it("AG EF (all off) holds on 2^14 toggle states; EF (all on) has a witness of length 14", () => {
    const n = 14;
    const ts = interleavingSystem(toPTNet(toggles(n)), { maxStates: 1_000_000 });
    expect(ts.complete).toBe(true);
    expect(ts.markings.length).toBe(2 ** n);
    const allOff = Array.from({ length: n }, (_, i) => `off${i} = 1`).join(" & ");
    const allOn = Array.from({ length: n }, (_, i) => `on${i} = 1`).join(" & ");
    const [r, ms] = timed(() => checkCtl(ts, `AG(EF(${allOff}))`));
    expect(r.status).toBe("true");
    expect(ms).toBeLessThan(30_000);
    const w = checkCtl(ts, `EF(${allOn})`);
    expect(w.status).toBe("true");
    expect(w.trace!.steps.length).toBe(n); // a shortest witness switches each toggle on once
  });

  it("no deadlock among L_20 = 15,127 philosopher states; mutual exclusion of neighbours", () => {
    const ts = interleavingSystem(toPTNet(philosophers(20)), { maxStates: 1_000_000 });
    expect(ts.markings.length).toBe(lucas(20));
    expect(checkCtl(ts, "AG(!deadlock)").status).toBe("true");
    expect(checkCtl(ts, "AG(!(eat0 = 1 & eat1 = 1))").status).toBe("true");
    expect(checkCtl(ts, "EF(eat0 = 1 & eat2 = 1)").status).toBe("true");
  });
});

describe("stubborn sets keep deadlocks while shrinking the graph", () => {
  it("18 independent one-shots: 2^18 = 262,144 full states, 19 reduced states, the same single deadlock", () => {
    const pt = toPTNet(oneShots(18));
    const [full, msFull] = timed(() => explore(pt, 1_000_000));
    expect(full.markings.length).toBe(2 ** 18);
    expect(full.dead.length).toBe(1);
    const [red, msRed] = timed(() => stubbornSystem(pt));
    expect(red.complete).toBe(true);
    expect(red.markings.length).toBe(19);
    const deadReduced = red.markings.filter((_, s) => red.edgeStart[s] === red.edgeStart[s + 1]);
    expect(deadReduced.length).toBe(1);
    expect(Array.from(deadReduced[0])).toEqual(Array.from(full.markings[full.dead[0]]));
    expect(msRed).toBeLessThan(msFull + 1000);
  });

  it("philosophers: the reduced graph is smaller and still has no deadlock", () => {
    const pt = toPTNet(philosophers(16));
    const red = stubbornSystem(pt);
    expect(red.complete).toBe(true);
    expect(red.markings.length).toBeLessThan(lucas(16));
    expect(red.markings.filter((_, s) => red.edgeStart[s] === red.edgeStart[s + 1])).toEqual([]);
  });
});
