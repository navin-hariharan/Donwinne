// Numerical edge cases of hybrid simulation, each checked against a closed-form answer:
// discrete events triggered by continuous thresholds, pulses on continuous flows, non-negativity,
// extreme magnitudes, zero rates and delays, conservation under stochastic events, stiffness and
// output grids that do not line up with events.
import { describe, expect, it } from "vitest";
import { Net } from "@pns/core";
import { simulate } from "@pns/sim";
import { mk, series } from "./helpers";

const SOLVERS = ["rk45", "rosenbrock", "rk4", "euler"] as const;
const last = (xs: number[]) => xs[xs.length - 1];

/**
 * Measures when the immediate (or deterministic) transition `t` fires: from then on the continuous
 * transition `run` (enabled by the token t puts in D) fills E at rate 1, so E(end) = end − t_fire.
 */
function withClock(net: Net): Net {
  net.places.push({ id: "D", name: "D", x: 0, y: 0, marking: "" }, { id: "E", name: "E", x: 0, y: 0, marking: "", continuous: true });
  net.transitions.push({ id: "run", name: "run", x: 0, y: 0, kind: "continuous", rate: "1" });
  net.arcs.push(
    { id: "c1", source: "t", target: "D", kind: "normal", inscription: "1" },
    { id: "c2", source: "D", target: "run", kind: "read", inscription: "1" },
    { id: "c3", source: "run", target: "E", kind: "normal", inscription: "1" },
  );
  return net;
}

/** C grows at rate 1 from 0; t needs C ≥ thr (read arc) and the single token in S. */
const rising = (thr: string, kind: "immediate" | "deterministic" = "immediate", delay = "1") =>
  withClock(
    mk(
      "hybrid",
      [["C", "0", { continuous: true }], ["S", "1"]],
      [["grow", { kind: "continuous", rate: "1" }], ["t", { kind, rate: kind === "immediate" ? "1" : delay }]],
      [["grow", "C"], ["C", "t", thr, "read"], ["S", "t"]],
    ),
  );

/** C decays from 10 with rate 1; t fires as soon as C < 5 (inhibitor arc of weight 5): at ln 2. */
const falling = () =>
  withClock(
    mk(
      "hybrid",
      [["C", "10", { continuous: true }], ["S", "1"], ["W", "", { continuous: true }]],
      [["drain", { kind: "continuous", rate: "MassAction(1)" }], ["t", { kind: "immediate", rate: "1" }]],
      [["C", "drain"], ["drain", "W"], ["C", "t", "5", "inhibitor"], ["S", "t"]],
    ),
  );

describe("discrete events triggered by continuous thresholds fire on time", () => {
  for (const solver of SOLVERS)
    for (const points of [2, 11, 101])
      it(`a rising threshold at C = 5.5 (${solver}, ${points} output points)`, () => {
        const trace = simulate(rising("5.5"), { end: 10, points, solver });
        expect(Math.abs(10 - last(series(trace, "E").values) - 5.5)).toBeLessThan(1e-6);
        expect(last(series(trace, "D").values)).toBe(1);
      });

  for (const solver of ["rk45", "rosenbrock"] as const)
    for (const points of [2, 11, 101])
      it(`a falling threshold at C = 5 under exponential decay, t* = ln 2 (${solver}, ${points} output points)`, () => {
        const trace = simulate(falling(), { end: 10, points, solver });
        expect(Math.abs(10 - last(series(trace, "E").values) - Math.LN2)).toBeLessThan(solver === "rk45" ? 1e-6 : 1e-5);
      });

  it("a deterministic transition starts its clock at the crossing: fires at 5.5 + 2", () => {
    const trace = simulate(rising("5.5", "deterministic", "2"), { end: 10, points: 3 });
    expect(Math.abs(10 - last(series(trace, "E").values) - 7.5)).toBeLessThan(1e-6);
  });

  it("the token is moved once, and the output before the crossing shows no firing", () => {
    const trace = simulate(rising("5.5"), { end: 10, points: 21 });
    const D = series(trace, "D").values;
    const S = series(trace, "S").values;
    trace.times.forEach((t, i) => {
      if (Math.abs(t - 5.5) > 1e-9) expect(D[i]).toBe(t > 5.5 ? 1 : 0);
      expect(S[i] + D[i]).toBe(1);
    });
  });
});

describe("discrete pulses on continuous flows match the piecewise closed form", () => {
  // C decays with rate k = 0.7; a scheduled transition adds 10 to C at t = 1, 2, 3.
  const pulses = mk(
    "hybrid",
    [["C", "5", { continuous: true }], ["W", "", { continuous: true }]],
    [["pulse", { kind: "scheduled", rate: "1, 1, 3" }], ["drain", { kind: "continuous", rate: "MassAction(0.7)" }]],
    [["pulse", "C", "10"], ["C", "drain"], ["drain", "W"]],
  );
  const exact = (t: number) => {
    let c = 5 * Math.exp(-0.7 * t);
    for (const s of [1, 2, 3]) if (t >= s) c += 10 * Math.exp(-0.7 * (t - s));
    return c;
  };
  for (const solver of ["rk45", "rosenbrock", "rk4"] as const)
    it(`C(t) at every output point (${solver})`, () => {
      const trace = simulate(pulses, { end: 6, points: 25, solver, step: solver === "rk4" ? 0.005 : undefined });
      const C = series(trace, "C").values;
      const W = series(trace, "W").values;
      trace.times.forEach((t, i) => {
        expect(Math.abs(C[i] - exact(t)) / exact(t)).toBeLessThan(solver === "rosenbrock" ? 1e-4 : 1e-6);
        // Mass balance: what entered (5 + 10 per pulse so far) is in C or W.
        expect(C[i] + W[i]).toBeCloseTo(5 + 10 * [1, 2, 3].filter((s) => t >= s).length, 6);
      });
    });

  it("a discrete transition takes continuous mass only when enough is there", () => {
    // C' = 1 from 0. A scheduled transition with an input arc of weight 3 from C at t = 2 (C = 2,
    // not enabled, skipped) and at t = 4 (C = 4, takes 3). Then C(10) = 10 − 3.
    const net = mk(
      "hybrid",
      [["C", "0", { continuous: true }], ["T", ""]],
      [["grow", { kind: "continuous", rate: "1" }], ["take", { kind: "scheduled", rate: "2, 2, 4" }]],
      [["grow", "C"], ["C", "take", "3"], ["take", "T"]],
    );
    const trace = simulate(net, { end: 10, points: 11 });
    const C = series(trace, "C").values;
    expect(C[3]).toBeCloseTo(3, 9);
    expect(C[4]).toBeCloseTo(1, 9);
    expect(C[10]).toBeCloseTo(7, 9);
    expect(series(trace, "T").values).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1]);
  });
});

describe("non-negativity and conservation", () => {
  for (const solver of SOLVERS)
    it(`a constant flow empties a small place without going negative (${solver})`, () => {
      const net = mk(
        "continuous",
        [["A", "0.3"], ["B", ""]],
        [["t", { rate: "2" }]],
        [["A", "t"], ["t", "B"]],
      );
      const trace = simulate(net, { end: 1, points: 11, solver, step: solver === "euler" ? 0.25 : undefined });
      const A = series(trace, "A").values;
      const B = series(trace, "B").values;
      for (let i = 0; i < A.length; i++) {
        expect(A[i]).toBeGreaterThanOrEqual(0);
        expect(A[i] + B[i]).toBeCloseTo(0.3, 9);
      }
      expect(last(A)).toBe(0);
    });

  it("stochastic events and continuous flows together conserve the total exactly", () => {
    // A → B continuously; a stochastic transition moves one unit back from B to A.
    const net = mk(
      "hybrid",
      [["A", "20", { continuous: true }], ["B", "0", { continuous: true }]],
      [["flow", { kind: "continuous", rate: "MassAction(0.5)" }], ["back", { kind: "stochastic", rate: "B" }]],
      [["A", "flow"], ["flow", "B"], ["B", "back"], ["back", "A"]],
    );
    const trace = simulate(net, { end: 20, points: 41, runs: 20, seed: 3, keepRuns: true });
    for (const run of trace.runs!) {
      const A = run.series.find((s) => s.name === "A")!.values;
      const B = run.series.find((s) => s.name === "B")!.values;
      for (let i = 0; i < A.length; i++) {
        expect(A[i] + B[i]).toBeCloseTo(20, 9);
        expect(A[i]).toBeGreaterThanOrEqual(0);
        expect(B[i]).toBeGreaterThanOrEqual(0);
      }
    }
    expect(trace.stats.events).toBeGreaterThan(100);
  });
});

describe("magnitudes, zero rates and zero delays", () => {
  for (const a0 of [1e-9, 1e-3, 1e3, 1e9])
    it(`exponential decay keeps its relative accuracy at A0 = ${a0}`, () => {
      const net = mk("continuous", [["A", String(a0)], ["B", ""]], [["t", { rate: "MassAction(0.5)" }]], [["A", "t"], ["t", "B"]]);
      const trace = simulate(net, { end: 10, points: 11, atol: 1e-8 * a0, rtol: 1e-8 });
      const A = series(trace, "A").values;
      trace.times.forEach((t, i) => expect(Math.abs(A[i] / (a0 * Math.exp(-0.5 * t)) - 1)).toBeLessThan(1e-6));
    });

  it("a zero rate leaves the state alone; a zero mass-action constant too", () => {
    const net = mk(
      "hybrid",
      [["A", "4", { continuous: true }], ["B", "", { continuous: true }], ["P", "3"]],
      [["c", { kind: "continuous", rate: "0" }], ["m", { kind: "continuous", rate: "MassAction(0)" }], ["s", { kind: "stochastic", rate: "MassAction(0)" }]],
      [["A", "c"], ["c", "B"], ["A", "m"], ["m", "B"], ["P", "s"]],
    );
    const trace = simulate(net, { end: 5, points: 6, seed: 1 });
    expect(series(trace, "A").values.every((v) => v === 4)).toBe(true);
    expect(series(trace, "B").values.every((v) => v === 0)).toBe(true);
    expect(series(trace, "P").values.every((v) => v === 3)).toBe(true);
    expect(trace.stats.events).toBe(0);
  });

  it("a deterministic transition with delay 0 fires at time 0, once per token", () => {
    const net = mk("stochastic", [["P", "3"], ["Q", ""]], [["d", { rate: "TimedFiring(0)" }]], [["P", "d"], ["d", "Q"]]);
    const trace = simulate(net, { end: 2, points: 3, seed: 1 });
    expect(series(trace, "Q").values).toEqual([3, 3, 3]);
  });

  it("rejects a negative delay instead of firing in the past", () => {
    const net = mk("stochastic", [["P", "1"], ["Q", ""]], [["d", { kind: "deterministic", rate: "0 - 1" }]], [["P", "d"], ["d", "Q"]]);
    expect(() => simulate(net, { end: 2, points: 3, seed: 1 })).toThrow(/Delay of d must not be negative/);
  });
});

describe("stiffness and output grids", () => {
  it("a very fast decay (k = 1e5) is solved by Rosenbrock and stays non-negative", () => {
    const net = mk("continuous", [["A", "1"], ["B", ""]], [["t", { rate: "MassAction(100000)" }]], [["A", "t"], ["t", "B"]]);
    const trace = simulate(net, { end: 1, points: 11, solver: "rosenbrock" });
    const A = series(trace, "A").values;
    expect(A[0]).toBe(1);
    for (const v of A.slice(1)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1e-6);
    }
    expect(last(series(trace, "B").values)).toBeCloseTo(1, 6);
  });

  it("a fast reversible reaction next to a slow one keeps its equilibrium ratio (Rosenbrock)", () => {
    // A ⇌ B with kf = 1e4, kb = 2e4 (B/A = 1/2), and a slow drain of B with rate 0.1.
    const net = mk(
      "continuous",
      [["A", "3"], ["B", ""], ["Z", ""]],
      [["f", { rate: "MassAction(10000)" }], ["b", { rate: "MassAction(20000)" }], ["d", { rate: "MassAction(0.1)" }]],
      [["A", "f"], ["f", "B"], ["B", "b"], ["b", "A"], ["B", "d"], ["d", "Z"]],
    );
    const trace = simulate(net, { end: 5, points: 6, solver: "rosenbrock" });
    const A = series(trace, "A").values;
    const B = series(trace, "B").values;
    const Z = series(trace, "Z").values;
    for (let i = 1; i < A.length; i++) {
      expect(B[i] / A[i]).toBeCloseTo(0.5, 3);
      expect(A[i] + B[i] + Z[i]).toBeCloseTo(3, 6);
    }
    // Quasi-steady state: the total A + B drains at rate 0.1 · (1/3), so A + B = 3 e^{−t/30}.
    trace.times.forEach((t, i) => expect(Math.abs(A[i] + B[i] - 3 * Math.exp(-t / 30))).toBeLessThan(1e-3));
  });

  it("output points that start late and do not line up with events", () => {
    const net = mk(
      "hybrid",
      [["C", "0", { continuous: true }]],
      [["pulse", { kind: "scheduled", rate: "0.35, 0.35, 10" }]],
      [["pulse", "C", "1"]],
    );
    const trace = simulate(net, { start: 1.1, end: 3.3, points: 12, seed: 1 });
    expect(trace.times[0]).toBeCloseTo(1.1, 12);
    expect(last(trace.times)).toBe(3.3);
    const C = series(trace, "C").values;
    // Firings at 0.35 k for k ≥ 1: floor(t / 0.35) of them by time t.
    trace.times.forEach((t, i) => expect(C[i]).toBe(Math.floor(t / 0.35 + 1e-9)));
  });

  it("two output points are enough: start and end", () => {
    const net = mk("continuous", [["A", "100"], ["B", ""]], [["t", { rate: "MassAction(0.5)" }]], [["A", "t"], ["t", "B"]]);
    const trace = simulate(net, { end: 10, points: 2 });
    expect(trace.times).toEqual([0, 10]);
    expect(Math.abs(series(trace, "A").values[1] - 100 * Math.exp(-5))).toBeLessThan(1e-4);
  });
});
