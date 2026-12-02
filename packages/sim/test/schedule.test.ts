// Scheduled transitions: malformed schedules are rejected before a run (statically by compile and
// at run time by the simulator), and well formed ones fire at exactly the listed times.
import { describe, expect, it } from "vitest";
import { MAX_SCHEDULED_FIRINGS, compile, firstFiringIndex, scheduleProblem } from "@pns/core";
import { buildModel, parameterize, simulate } from "@pns/sim";
import { mk, series } from "./helpers";

/** A net with one scheduled transition `s` that adds a token to R each time it fires. */
const tick = (rate: string, kind?: "scheduled", constants: [string, string][] = []) =>
  mk("stochastic", [["R", ""]], [["s", { rate, ...(kind ? { kind } : {}) }]], [["s", "R"]], constants);

const scheduleErrors = (rate: string, kind?: "scheduled", constants: [string, string][] = []) =>
  compile(tick(rate, kind, constants))
    .problems.filter((p) => /^Schedule of s/.test(p.message))
    .map((p) => `${p.severity}: ${p.message}`);

describe("scheduleProblem", () => {
  it.each([
    [[1], null],
    [[0, 1, 10], null],
    [[0, 1], null],
    [[2, 0.5, 2], null],
    [[-5, 1, 10], null],
  ])("accepts %j", (v, msg) => {
    expect(scheduleProblem(v as number[], 20)).toBe(msg);
  });

  it.each([
    [[], /1 value .* or 2-3 values/],
    [[1, 2, 3, 4], /not 4/],
    [[NaN], /time must be a finite number, not NaN/],
    [[Infinity, 1, 2], /begin must be a finite number/],
    [[0, NaN, 2], /repetition must be a finite number/],
    [[0, 1, -Infinity], /end must be a finite number/],
    [[0, 0, 10], /repetition must be positive, not 0/],
    [[0, -1, 10], /repetition must be positive, not -1/],
    [[5, 1, 2], /end \(2\) lies before the begin \(5\)/],
    [[0, 1e-9, 100], /fires more than 10,000,000 times/],
  ])("rejects %j", (v, msg) => {
    expect(scheduleProblem(v as number[], 20)).toMatch(msg);
  });

  it("uses the simulation end for a two-value schedule and skips that check without one", () => {
    expect(scheduleProblem([30, 1], 20)).toMatch(/end \(20\) lies before the begin \(30\)/);
    expect(scheduleProblem([30, 1])).toBeNull();
  });

  it("counts only firings from time 0 against the firing limit", () => {
    // 1e9 firings before time 0 are skipped; only 10 happen.
    expect(scheduleProblem([-1e9, 1, 10])).toBeNull();
    expect(scheduleProblem([0, 1, MAX_SCHEDULED_FIRINGS])).toBeNull();
    expect(scheduleProblem([0, 1, MAX_SCHEDULED_FIRINGS + 1])).toMatch(/fires more than/);
  });
});

describe("firstFiringIndex", () => {
  it("skips firings before the start without looping over them", () => {
    expect(firstFiringIndex({ begin: 2, rep: 1, end: 5 }, 0)).toBe(0);
    expect(firstFiringIndex({ begin: -3, rep: 1, end: 5 }, 0)).toBe(3);
    expect(firstFiringIndex({ begin: -2.5, rep: 1, end: 5 }, 0)).toBe(3);
    expect(firstFiringIndex({ begin: -1, rep: 0, end: -1 }, 0)).toBe(1);
    const t0 = performance.now();
    expect(firstFiringIndex({ begin: -1e15, rep: 1e-3, end: 1 }, 0)).toBe(1e18);
    expect(performance.now() - t0).toBeLessThan(50);
  });

  it("is exact at the boundary despite rounding", () => {
    for (const rep of [0.1, 0.3, 1 / 3, 0.7, 1e-3]) {
      for (const n of [1, 7, 10, 1000]) {
        const s = { begin: -n * rep, rep, end: 10 };
        const k = firstFiringIndex(s, 0);
        expect(s.begin + k * rep).toBeGreaterThanOrEqual(0);
        if (k > 0) expect(s.begin + (k - 1) * rep).toBeLessThan(0);
      }
    }
  });
});

describe("static schedule checks (compile)", () => {
  it("accepts well formed schedules in all three notations", () => {
    expect(scheduleErrors("FixedTimedFiring_Single(2)")).toEqual([]);
    expect(scheduleErrors("FixedTimedFiring_Periodic(0, 1, 10)")).toEqual([]);
    expect(scheduleErrors("1, 2, 10", "scheduled")).toEqual([]);
    expect(scheduleErrors("3", "scheduled")).toEqual([]);
    expect(scheduleErrors("FixedTimedFiring_Periodic(_SimStart, 1, _SimEnd)")).toEqual([]); // checked at run time
  });

  it.each([
    ["FixedTimedFiring_Single(1, 2)", undefined, /takes one time, not 2 values/],
    ["FixedTimedFiring_Periodic(1)", undefined, /takes begin, repetition and end, not 1 value$/],
    ["FixedTimedFiring_Periodic(1, 2, 3, 4)", undefined, /not 4 values/],
    ["1, 2, 3, 4", "scheduled", /takes a time or "begin, repetition, end", not 4 values/],
    ["FixedTimedFiring_Periodic(0, 0, 10)", undefined, /repetition must be positive/],
    ["FixedTimedFiring_Periodic(0, -2, 10)", undefined, /repetition must be positive/],
    ["FixedTimedFiring_Periodic(10, 1, 5)", undefined, /lies before the begin/],
    ["FixedTimedFiring_Periodic(0, 1e-12, 1)", undefined, /fires more than/],
    ["FixedTimedFiring_Single(1e999)", undefined, /must be a finite number, not Infinity/],
    ["5, 0, 9", "scheduled", /repetition must be positive/],
  ] as const)("reports %s as an error", (rate, kind, msg) => {
    const errs = scheduleErrors(rate, kind);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/^error: /);
    expect(errs[0]).toMatch(msg);
  });

  it("evaluates constants in the schedule", () => {
    expect(scheduleErrors("FixedTimedFiring_Periodic(b, r, e)", undefined, [["b", "0"], ["r", "2"], ["e", "10"]])).toEqual([]);
    expect(scheduleErrors("FixedTimedFiring_Periodic(b, r, e)", undefined, [["b", "0"], ["r", "0 - 2"], ["e", "10"]])[0]).toMatch(/repetition must be positive, not -2/);
  });

  it("warns about a schedule that lies entirely before time 0", () => {
    expect(scheduleErrors("FixedTimedFiring_Single(0 - 1)")).toEqual(["warning: Schedule of s: every firing time lies before the simulation starts at 0, so it never fires"]);
  });

  it("leaves rates of other transitions alone", () => {
    expect(scheduleErrors("TimedFiring(2)", "scheduled")).toEqual([]);
    expect(scheduleErrors("MassAction(1)")).toEqual([]);
  });
});

describe("run-time schedule checks (simulator)", () => {
  const sim = (rate: string, kind?: "scheduled", end = 10) => () => simulate(tick(rate, kind), { end, points: 11, seed: 1 });

  it.each([
    ["FixedTimedFiring_Periodic(0, 0, 10)", undefined, /Schedule of s: the repetition must be positive, not 0/],
    ["FixedTimedFiring_Periodic(0, -1, 10)", undefined, /repetition must be positive/],
    ["FixedTimedFiring_Periodic(8, 1, 2)", undefined, /lies before the begin/],
    ["FixedTimedFiring_Periodic(0, 1, 2, 3)", undefined, /takes begin, repetition and end, not 4 values/],
    ["FixedTimedFiring_Single(1, 2)", undefined, /takes one time, not 2 values/],
    ["1, 2, 3, 4", "scheduled", /not 4 values/],
    ["FixedTimedFiring_Periodic(_SimEnd + 1, 1)", undefined, /lies before the begin/],
    ["FixedTimedFiring_Periodic(0, _SimEnd / 1e8, _SimEnd)", undefined, /fires more than/],
  ] as const)("refuses %s", (rate, kind, msg) => {
    expect(sim(rate, kind)).toThrow(msg);
  });

  it("names the transition in the error", () => {
    try {
      sim("FixedTimedFiring_Periodic(0, 0, 10)")();
      expect.unreachable();
    } catch (e) {
      expect((e as Error & { elementId?: string }).elementId).toBe("s");
    }
  });

  it("checks fuzzy schedules for every sampled parameter value", () => {
    // The repetition is a fuzzy number whose support includes 0: some samples are malformed.
    const net = tick("FixedTimedFiring_Periodic(0, r, 10)", undefined, [["r", "TFN(0, 1, 2)"]]);
    net.netClass = "fuzzyStochastic" as typeof net.netClass;
    expect(() => simulate(net, { end: 10, points: 11, seed: 1 })).toThrow(/repetition must be positive/);
  });
});

describe("well formed schedules fire at exactly the listed times", () => {
  const R = (rate: string, end = 10, kind?: "scheduled") => series(simulate(tick(rate, kind), { end, points: end + 1, seed: 1 }), "R").values;

  it("a single time", () => {
    expect(R("FixedTimedFiring_Single(3)")).toEqual([0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it("begin, repetition and end are all inclusive", () => {
    expect(R("FixedTimedFiring_Periodic(2, 2, 8)")).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4]);
  });

  it("the end defaults to the end of the simulation", () => {
    expect(R("FixedTimedFiring_Periodic(7, 1)")).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4]);
  });

  it("begin = end with a positive repetition fires once", () => {
    expect(R("FixedTimedFiring_Periodic(5, 1, 5)")).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
  });

  it("a negative begin skips the firings before time 0 and keeps the phase", () => {
    // Times ..., -1.5, -0.5, 0.5, 1.5, ...: the first firing is at 0.5.
    expect(R("FixedTimedFiring_Periodic(-100.5, 1, 4)", 4)).toEqual([0, 1, 2, 3, 4]);
  });

  it("a schedule entirely before time 0 never fires", () => {
    expect(R("FixedTimedFiring_Single(0 - 1)", 3)).toEqual([0, 0, 0, 0]);
  });

  it("a far-away begin with a tiny repetition starts instantly (no loop over skipped firings)", () => {
    const t0 = performance.now();
    expect(R("FixedTimedFiring_Periodic(0 - 1e12, 0.25, 2)", 2)).toEqual([1, 5, 9]);
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  it("the parameterized model holds the checked schedule", () => {
    const model = buildModel(tick("1, 3, 7", "scheduled"));
    parameterize(model, { start: 0, end: 10 });
    expect(model.transitions[0].sched).toEqual({ begin: 1, rep: 3, end: 7 });
  });
});
