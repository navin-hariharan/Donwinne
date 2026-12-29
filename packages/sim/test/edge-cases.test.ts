// Cases that once gave a wrong result, a wrong error or no answer at all.
import { describe, expect, it } from "vitest";
import { Declarations, Net, compile, enabledBindings, fire, initialMarking, showValue } from "@pns/core";
import { buildModel, simulate, unfold } from "@pns/sim";
import { A, P, T, mk, series } from "./helpers";

const last = (xs: number[]) => xs[xs.length - 1];

function coloured(netClass: Net["netClass"], places: P[], transitions: T[], arcs: A[], declarations: Partial<Declarations>): Net {
  const net = mk(netClass, places, transitions, arcs);
  net.declarations = { ...net.declarations, ...declarations };
  return net;
}

/** The value of a rate in the initial marking of a net. */
function rateOf(net: Net, transition = "t"): number {
  const trace = simulate(net, { end: 1, points: 2, solver: "euler", step: 1 });
  return series(trace, transition).values[0];
}

describe("constants", () => {
  it("may be declared in any order", () => {
    const net = mk("continuous", [["A", "a"], ["B", ""]], [["t", { rate: "c" }]], [["A", "t"], ["t", "B"]], [["a", "b * 2"], ["b", "3"], ["c", "b / d"], ["d", "f(2)"]]);
    net.declarations.functions = [{ name: "f", params: ["x"], body: "x * b" }];
    expect(series(simulate(net, { end: 1, points: 2 }), "A").values[0]).toBe(6);
    expect(rateOf(net)).toBe(0.5);
  });

  it("may use the start and the end of the simulation, in any order", () => {
    const net = mk("continuous", [["A", "9"], ["B", ""]], [["t", { rate: "half" }]], [["A", "t"], ["t", "B"]], [["half", "whole / 2"], ["whole", "_SimEnd"]]);
    expect(series(simulate(net, { end: 4, points: 2 }), "t").values[0]).toBe(2);
  });
});

describe("a name of a place and of a constant", () => {
  it("means the constant in rates, as it does in markings and weights", () => {
    expect(rateOf(mk("continuous", [["k", "7"], ["B", ""]], [["t", { rate: "k" }]], [["k", "t"], ["t", "B"]], [["k", "3"]]))).toBe(3);
  });
});

describe("a place with a capacity", () => {
  it("that a transition empties and takes from holds in the end what the transition gives, whichever arc was drawn first", () => {
    for (const input of [[["p", "t", "", "reset"], ["p", "t"]], [["p", "t"], ["p", "t", "", "reset"]]] as A[][]) {
      const fires = (given: string) => {
        const net = mk("stochastic", [["p", "1", { capacity: 2 }]], [["t", { rate: "100" }]], [...input, ["t", "p", given]]);
        return series(simulate(net, { end: 1, points: 2, seed: 1 }), "p").values[1];
      };
      expect(fires("3")).toBe(1); // three tokens do not fit, so it never fires
      expect(fires("2")).toBe(2);
    }
  });
});

describe("mass action", () => {
  const rate = (arcs: A[], fn = "MassAction(1)", netClass: Net["netClass"] = "continuous") =>
    rateOf(mk(netClass, [["A", "4"], ["B", ""]], [["t", { rate: fn }]], [...arcs, ["t", "B"]]));

  it("counts a place once, with the larger weight, when it is consumed and tested", () => {
    expect(rate([["A", "t"]])).toBe(4);
    expect(rate([["A", "t"], ["A", "t", "1", "read"]])).toBe(4);
    expect(rate([["A", "t"], ["A", "t", "2", "read"]])).toBe(16);
    expect(rate([["A", "t", "3"], ["A", "t", "2", "read"]])).toBe(64);
    expect(rate([["A", "t"], ["A", "t"]])).toBe(16); // two arcs take two tokens
    expect(rate([["A", "t", "1", "read"], ["A", "t", "2", "read"]])).toBe(16);
  });

  it("does the same for concentration levels, and for stochastic transitions", () => {
    expect(rate([["A", "t"], ["A", "t", "1", "read"]], "BioLevelInterpretation(1, 2)")).toBe(4);
    const net = mk("stochastic", [["A", "4"], ["B", ""]], [["t", { rate: "MassAction(1)" }]], [["A", "t"], ["A", "t", "2", "read"], ["t", "B"]]);
    net.declarations.observers = [{ name: "hazard", kind: "transition", expression: "t" }];
    expect(simulate(net, { end: 1, points: 2 }).observers![0].values[0]).toBe(6); // 4 over 2
  });

  it("MichaelisMenten still finds the consumed place", () => {
    expect(rate([["A", "t", "1", "read"], ["A", "t"]], "MichaelisMenten(10, 4)")).toBe(5);
  });
});

describe("weights and rates that depend on the marking through a function", () => {
  it("are worked out again when the place changes", () => {
    // The hazard is 1 while A holds tokens. "stop" empties A at time 1, so t fires no more.
    const net = mk(
      "stochastic",
      [["A", "1"], ["B", ""], ["C", ""]],
      [["t", { rate: "speed()" }], ["stop", { kind: "scheduled", rate: "1" }]],
      [["t", "B"], ["A", "stop"], ["stop", "C"]],
    );
    net.declarations.functions = [{ name: "speed", params: [], body: "50 * A" }];
    const B = series(simulate(net, { end: 10, points: 11, seed: 7 }), "B").values;
    expect(B[1]).toBeGreaterThan(20);
    expect(last(B)).toBe(B[1]);
  });

  it("an inhibitor arc whose weight becomes 0 blocks", () => {
    const blocked = (used: string, weight: string) => {
      const net = mk("stochastic", [["wait", ""], ["cap", "2"], ["used", used], ["out", ""]], [["t", { rate: "1000" }]], [["wait", "t", weight, "inhibitor"], ["t", "out"]]);
      net.declarations.functions = [{ name: "free", params: [], body: "cap - used" }];
      return last(series(simulate(net, { end: 1, points: 2, seed: 1 }), "out").values) === 0;
    };
    expect(blocked("1", "free()")).toBe(false);
    expect(blocked("2", "free()")).toBe(true);
    expect(blocked("2", "cap - used")).toBe(true);
    expect(blocked("2", "0")).toBe(false);
  });
});

describe("the order of events in a hybrid net", () => {
  // C grows at rate 1. At C = 1 the immediate transition "close" takes the token of Open, which
  // "leak" needs. The hazard of leak is 0 before C = 1 and huge after it, so leak must never fire.
  const net = (solver: "rk45" | "rk4") => {
    const n = mk(
      "hybrid",
      [["C", "0", { continuous: true }], ["Open", "1"], ["Closed", ""], ["Lost", ""]],
      [["grow", { kind: "continuous", rate: "1" }], ["close", { kind: "immediate", rate: "1" }], ["leak", { kind: "stochastic", rate: "1000 * max(0, C - 1)" }]],
      [["grow", "C"], ["C", "close", "1", "read"], ["Open", "close"], ["close", "Closed"], ["Open", "leak"], ["leak", "Lost"]],
    );
    return simulate(n, { end: 10, points: 2, runs: 50, seed: 3, solver, step: solver === "rk4" ? 0.7 : undefined });
  };

  it("a threshold comes before a stochastic event later in the same step", () => {
    for (const solver of ["rk45", "rk4"] as const) {
      const trace = net(solver);
      expect(last(series(trace, "Lost").values)).toBe(0);
      expect(last(series(trace, "Closed").values)).toBe(1);
    }
  });

  it("a place that runs empty comes before a stochastic event later in the same step", () => {
    // A holds 1 and drains at rate 1; "late" fires about at time 5. Nothing may be made after A is empty.
    const n = mk(
      "hybrid",
      [["A", "1", { continuous: true }], ["B", "", { continuous: true }], ["D", ""]],
      [["drain", { kind: "continuous", rate: "1" }], ["late", { kind: "stochastic", rate: "0.2" }]],
      [["A", "drain"], ["drain", "B"], ["late", "D"]],
    );
    for (const solver of ["rk45", "rk4", "euler"] as const) {
      const trace = simulate(n, { end: 30, points: 31, runs: 20, seed: 5, solver, step: 3 });
      const [a, b] = [series(trace, "A").values, series(trace, "B").values];
      for (let i = 0; i < a.length; i++) expect(a[i] + b[i]).toBeCloseTo(1, 9);
    }
  });
});

describe("an empty place passes on what flows into it", () => {
  const SOLVERS = ["rk45", "rosenbrock", "rk4", "euler"] as const;
  const run = (places: P[], transitions: T[], arcs: A[], end: number, solver: (typeof SOLVERS)[number]) => {
    const start = performance.now();
    const trace = simulate(mk("continuous", places, transitions, arcs), { end, points: end + 1, solver });
    expect(performance.now() - start, solver).toBeLessThan(1000);
    return (name: string) => series(trace, name).values;
  };

  it("emptied faster than it is filled", () => {
    for (const solver of SOLVERS) {
      const v = run([["A", ""], ["B", ""]], [["fill", { rate: "1" }], ["drain", { rate: "2" }]], [["fill", "A"], ["A", "drain"], ["drain", "B"]], 10, solver);
      expect(v("A")).toEqual(new Array(11).fill(0));
      v("B").forEach((b, t) => expect(b).toBeCloseTo(t, 9));
      expect(v("drain")).toEqual(new Array(11).fill(1));
    }
  });

  it("after it has run empty", () => {
    // A holds 2 and loses 2 per time unit until time 1; from then on the drain only passes on what comes in.
    for (const solver of SOLVERS) {
      const v = run([["A", "2"], ["B", ""]], [["fill", { rate: "1" }], ["drain", { rate: "3" }]], [["fill", "A"], ["A", "drain"], ["drain", "B"]], 4, solver);
      [2, 0, 0, 0, 0].forEach((a, t) => expect(v("A")[t]).toBeCloseTo(a, 6));
      [0, 3, 4, 5, 6].forEach((b, t) => expect(v("B")[t]).toBeCloseTo(b, 6));
    }
  });

  it("shared by several transitions, through several places and with arc weights", () => {
    const shared = run(
      [["A", ""], ["B", ""], ["C", ""]],
      [["fill", { rate: "3" }], ["b", { rate: "2" }], ["c", { rate: "4" }]],
      [["fill", "A"], ["A", "b"], ["A", "c"], ["b", "B"], ["c", "C"]],
      2,
      "rk45",
    );
    expect(shared("b")[2]).toBeCloseTo(1, 12);
    expect(shared("c")[2]).toBeCloseTo(2, 12);
    const chain = run(
      [["A", ""], ["B", ""], ["C", ""]],
      [["fill", { rate: "1" }], ["x", { rate: "50" }], ["y", { rate: "7" }]],
      [["fill", "A", "2"], ["A", "x"], ["x", "B", "3"], ["B", "y", "2"], ["y", "C"]],
      2,
      "rk45",
    );
    expect(chain("x")[1]).toBeCloseTo(2, 12);
    expect(chain("y")[1]).toBeCloseTo(3, 12);
    expect(chain("C")[2]).toBeCloseTo(6, 9);
  });

  it("nothing runs round a circle of empty places, but what is put into it does", () => {
    const circle: A[] = [["A", "x"], ["x", "B"], ["B", "y"], ["y", "A"]];
    const still = run([["A", ""], ["B", ""]], [["x", { rate: "1" }], ["y", { rate: "1" }]], circle, 3, "rk45");
    expect(still("x")).toEqual([0, 0, 0, 0]);
    const fed = run([["A", ""], ["B", ""]], [["x", { rate: "10" }], ["y", { rate: "10" }], ["fill", { rate: "1" }]], [...circle, ["fill", "A"]], 3, "rk45");
    expect(fed("A")[3] + fed("B")[3]).toBeCloseTo(3, 9);
    // 1 comes in, and half of what goes through A leaves by "out".
    const open = run(
      [["A", ""], ["B", ""], ["C", ""]],
      [["x", { rate: "10" }], ["y", { rate: "10" }], ["fill", { rate: "1" }], ["out", { rate: "10" }]],
      [...circle, ["fill", "A"], ["A", "out"], ["out", "C"]],
      3,
      "rk45",
    );
    expect(open("C")[3]).toBeCloseTo(3, 9);
    expect(open("x")[1]).toBeCloseTo(1, 9);
  });

  it("a transition with a weight of 0 does not need the place", () => {
    const v = run([["A", ""], ["B", ""]], [["t", { rate: "1" }]], [["A", "t", "0"], ["t", "B"]], 2, "rk45");
    expect(v("B")[2]).toBeCloseTo(2, 9);
  });
});

describe("a trial step that is too long", () => {
  /** The largest difference between a run with the usual settings and one with narrow tolerances. */
  const error = (net: ReturnType<typeof mk>, options: Partial<Parameters<typeof simulate>[1]> = {}) => {
    const usual = simulate(net, { end: 10, points: 5, ...options });
    const exact = simulate(net, { end: 10, points: 5, rtol: 1e-10, atol: 1e-12, step: 1e-4 });
    return Math.max(...usual.series.flatMap((s) => Array.from(s.values, (v, i) => Math.abs(v - series(exact, s.name).values[i]))));
  };

  it("is shortened when the rate overflows in it", () => {
    // Four reactions of a high order. The first step of 0.25 is far too long for them.
    const net = mk(
      "continuous",
      [["p1", "1"], ["p2", "5"], ["p3", "8"], ["p4", ""]],
      [["t1", { rate: "MassAction(0.3)" }], ["t2", { rate: "MassAction(0.25)" }], ["t3", { rate: "MassAction(0.25)" }], ["t4", { rate: "MassAction(0.3)" }]],
      [["p3", "t1"], ["p4", "t1", "2"], ["t1", "p2", "3"], ["p1", "t2", "3"], ["t2", "p3", "3"], ["p3", "t3", "3"], ["t3", "p4"], ["t3", "p1", "2"], ["p2", "t4"], ["p1", "t4", "2"], ["t4", "p4", "3"]],
    );
    expect(error(net)).toBeLessThan(1e-4);
    expect(error(net, { solver: "rosenbrock" })).toBeLessThan(1e-3);
  });

  it("is shortened when the rate has no value in it", () => {
    // The step tries less than nothing in b, where the root has no value.
    const net = mk("continuous", [["a", "9"], ["b", "3"]], [["t", { rate: "MassAction(sqrt(1 + 2 * b))" }]], [["a", "t"], ["b", "t"], ["t", "a"]]);
    expect(error(net)).toBeLessThan(1e-4);
  });

  it("does not hide a rate that has no value at the amounts of the net", () => {
    const net = (rate: string) => mk("continuous", [["a", "3"]], [["t", { rate }]], [["a", "t"]]);
    expect(() => simulate(net("sqrt(a - 5)"), { end: 1, points: 2 })).toThrow("Rate of t is not a number");
    expect(() => simulate(net("a / 0"), { end: 1, points: 2 })).toThrow(/Rate of t/);
  });
});

describe("capacities in continuous nets", () => {
  it("are not enforced, and the user is told", () => {
    const net = mk("continuous", [["A", "9"], ["B", "", { capacity: 2 }]], [["t", { rate: "1" }]], [["A", "t"], ["t", "B"]]);
    expect(buildModel(net).warnings).toEqual(["Continuous transitions do not stop at the capacity of a place (B)"]);
  });
});

describe("names in an unfolded net", () => {
  const names = (net: Net) => unfold(net).net.places.map((p) => p.name);

  it("are different for different places", () => {
    const net = coloured(
      "colouredContinuous",
      [["p", "all(P)", { colourSet: "P" }], ["p_a", "2", { colourSet: "B" }], ["p_c_c", "", { colourSet: "Dot" }]],
      [["t", { rate: "p" }]],
      [["p", "t", "(x,y)"], ["t", "p_a", "b"]],
      {
        colourSets: [
          { name: "Dot", type: "dot" },
          { name: "A", type: "enum", values: ["a_b", "a", "c"] },
          { name: "B", type: "enum", values: ["b", "b_b", "c"] },
          { name: "P", type: "product", components: ["A", "B"] },
        ],
        variables: [{ name: "x", colourSet: "A" }, { name: "y", colourSet: "B" }],
      },
    );
    net.places[1].marking = "2`b";
    expect(new Set(names(net)).size).toBe(9 + 3 + 1);
    // The dot place keeps its name.
    expect(names(net)).toContain("p_c_c");
    const { net: u, mapping } = unfold(net);
    // Each transition's rate is the place it takes from: the instance of its own colour.
    const byId = new Map(u.places.map((p) => [p.id, p.name]));
    for (const t of u.transitions) expect(t.rate).toBe(byId.get(u.arcs.find((a) => a.target === t.id)!.source));
    expect(new Set(mapping.transitions.map((t) => t.name)).size).toBe(9);
    // One token of each colour leaves at rate 1 per token: exp(-1) are left at time 1.
    const trace = simulate(net, { end: 1, points: 2 });
    for (const s of trace.series.filter((x) => x.name.startsWith("p_c_") && x.name !== "p_c_c")) expect(last(s.values)).toBeCloseTo(Math.exp(-1), 6);
  });

  it("do not hide a constant", () => {
    const net = coloured("colouredContinuous", [["p", "4`r", { colourSet: "C" }]], [["t", { rate: "p_r * p" }]], [["p", "t", "r"]], {
      colourSets: [{ name: "C", type: "enum", values: ["r"] }],
      constants: [{ name: "p_r", value: "0.5" }],
    });
    expect(unfold(net).net.places[0].name).toBe("p_r_2");
    expect(rateOf(net)).toBe(2);
  });

  it("stay the same in all copies of a logical place", () => {
    const net = coloured(
      "coloured",
      [["p", "all(C)", { colourSet: "C" }], ["p", "", { colourSet: "C" }]],
      [["t"]],
      [],
      { colourSets: [{ name: "C", type: "enum", values: ["r", "g"] }], variables: [] },
    );
    net.places.forEach((p, i) => Object.assign(p, { id: `p${i}`, logical: true }));
    expect(names(net)).toEqual(["p_r", "p_g", "p_r", "p_g"]);
  });

  it("may be the ones every JavaScript object has", () => {
    const net = coloured("colouredContinuous", [["constructor", "3`r", { colourSet: "C" }]], [["t", { rate: "constructor" }]], [["constructor", "t", "x"]], {
      colourSets: [{ name: "C", type: "enum", values: ["r"] }],
      variables: [{ name: "x", colourSet: "C" }],
    });
    expect(unfold(net).net.transitions[0].rate).toBe("constructor_r");
  });
});

describe("colours in the rates of a coloured net", () => {
  const decl: Partial<Declarations> = {
    colourSets: [
      { name: "C", type: "enum", values: ["r", "g", "b"] },
      { name: "S", type: "string", values: ["one", "two"] },
      { name: "N", type: "int", min: 1, max: 3 },
      { name: "P", type: "product", components: ["C", "N"] },
    ],
    variables: [{ name: "x", colourSet: "C" }, { name: "s", colourSet: "S" }, { name: "n", colourSet: "N" }, { name: "c", colourSet: "P" }],
    constants: [{ name: "k", value: "0.5" }, { name: "f", value: "TFN(1, 2, 3)" }],
    functions: [
      { name: "speed", params: ["y"], body: "when(y = r, 5) + when(y = g, k)" },
      { name: "plain", params: ["a", "b"], body: "a * b + k" },
      { name: "level", params: ["i"], body: "i * p" },
    ],
  };
  const rates = (rate: string, set = "C", inscription = "x") => {
    const net = coloured("colouredContinuous", [["p", "all(" + set + ")", { colourSet: set }]], [["t", { rate }]], [["p", "t", inscription]], decl);
    const u = unfold(net);
    const model = buildModel(u.net);
    expect(model.transitions).toHaveLength(u.net.transitions.length);
    // Every rate can be worked out.
    simulate(net, { end: 0.01, points: 2, solver: "euler", step: 0.01 });
    return u.net.transitions.map((t) => t.rate);
  };

  it("are worked out before the simulation", () => {
    expect(rates("when(x = r, 2 * k) + when(x <> r, k)")).toEqual(["(2 * k)", "k", "k"]);
    expect(rates("k * (succ(x) = r)")).toEqual(["(k * 0)", "(k * 0)", "(k * 1)"]);
    expect(rates("when(pred(x) = r or x = r, MassAction(k))")).toEqual(["MassAction(k)", "MassAction(k)", "0"]);
    expect(rates("when(elemOf(x, C) and not (x = g), k)")).toEqual(["k", "0", "k"]);
    expect(rates("k * component(c, 2)", "P", "c").slice(0, 4)).toEqual(["(k * 1)", "(k * 2)", "(k * 3)", "(k * 1)"]);
    expect(rates("MassAction(k * (n + 1))", "N", "n")).toEqual(["MassAction((k * 2))", "MassAction((k * 3))", "MassAction((k * 4))"]);
  });

  it("in functions are written out, other functions stay", () => {
    expect(rates("speed(x) * p")).toEqual(["(5 * p_r)", "(k * p_g)", "(0 * p_b)"]);
    expect(rates("plain(k, p)")).toEqual(["plain(k, p_r)", "plain(k, p_g)", "plain(k, p_b)"]);
    expect(rates("level(n)", "N", "n")).toEqual(["(1 * p_1)", "(2 * p_2)", "(3 * p_3)"]);
  });

  it("the names of a string colour set are known", () => {
    expect(rates("when(s = one, 3)", "S", "s")).toEqual(["3", "0"]);
    expect(rates("max(0, s = one)", "S", "s")).toEqual(["max(0, true)", "max(0, false)"]);
  });

  it("fuzzy numbers stay in the rate, for the simulator to take samples", () => {
    expect(rates("when(x = r, f) + when(n < f, k)", "C", "x").slice(0, 1)).toEqual(["(f + when((1 < f), k))"]);
  });
});

describe("large coloured nets", () => {
  const grid = (size: number, guard?: string): Net =>
    coloured("colouredContinuous", [["p", "(1,1)", { colourSet: "Grid" }]], [["t", { rate: "MassAction(1)", guard }]], [["p", "t", "(x,y)"], ["t", "p", "(a,b)"]], {
      colourSets: [{ name: "R", type: "int", min: 1, max: size }, { name: "Grid", type: "product", components: ["R", "R"] }],
      variables: ["x", "y", "a", "b"].map((name) => ({ name, colourSet: "R" })),
      functions: [{ name: "next", params: ["x", "y", "a", "b"], body: "a = x & (b = y - 1 | b = y + 1) | (a = x - 1 | a = x + 1) & b = y" }],
    });

  it("diffusion on 60 x 60 cells is unfolded in a few seconds", () => {
    const start = performance.now();
    const { net } = unfold(grid(60, "next(x, y, a, b)"));
    expect([net.places.length, net.transitions.length, net.arcs.length]).toEqual([3600, 4 * 60 * 59, 8 * 60 * 59]);
    expect(performance.now() - start).toBeLessThan(15_000);
  }, 30_000);

  it("a net that is too large is refused at once, and not built until the memory is full", () => {
    const start = performance.now();
    expect(() => unfold(grid(60))).toThrow("The unfolded net would be too large (more than 500000 places, transitions and arcs)");
    expect(() => unfold(grid(60, "x + y + a + b > 1000"))).toThrow("t has too many bindings (12960000) to try them all");
    expect(performance.now() - start).toBeLessThan(15_000);
    expect(() => unfold(grid(3), { maxSize: 80 })).toThrow(/too large \(more than 80 /);
  }, 30_000);
});

describe("colours that a place cannot hold", () => {
  it("leave out the bindings that would make them, as in Snoopy", () => {
    // p holds the black cells of a board only; new tokens are made for them alone.
    const net = coloured("colouredContinuous", [["p", "", { colourSet: "Black" }]], [["make", { rate: "1" }]], [["make", "p", "(x,y)"]], {
      colourSets: [
        { name: "R", type: "int", min: 1, max: 8 },
        { name: "Board", type: "product", components: ["R", "R"] },
        { name: "Black", type: "subset", components: ["Board"], predicate: "(component(x, 1) + component(x, 2)) % 2 = 0" },
      ],
      variables: [{ name: "x", colourSet: "R" }, { name: "y", colourSet: "R" }],
    });
    const { net: u } = unfold(net);
    expect([u.places.length, u.transitions.length, u.arcs.length]).toEqual([32, 32, 32]);
    expect(last(series(simulate(net, { end: 1, points: 2 }), "p").values)).toBeCloseTo(32, 9);
  });
});

describe("the unfolded net behaves like the coloured net", () => {
  /** The states reached and the steps between them, with markings written per place and colour. */
  const graph = (net: Net, names?: (id: string) => string) => {
    const cn = compile(net);
    const text = (M: ReturnType<typeof initialMarking>) =>
      cn.places
        .flatMap((p) => M[p.slot].entries().map(([c, n]) => `${names ? names(p.id) : `${p.name}[${showValue(c)}]`}=${n}`))
        .sort()
        .join(" ");
    const seen = new Set<string>();
    const steps = new Set<string>();
    const open = [initialMarking(cn)];
    while (open.length) {
      const M = open.pop()!;
      const from = text(M);
      if (seen.has(from)) continue;
      seen.add(from);
      expect(seen.size).toBeLessThan(5000);
      cn.transitions.forEach((_, i) => {
        const r = enabledBindings(cn, i, M);
        expect(r.error).toBeUndefined();
        for (const b of r.bindings) {
          const next = fire(cn, i, b, M);
          steps.add(`${from} -> ${text(next)}`);
          open.push(next);
        }
      });
    }
    return { states: [...seen].sort(), steps: [...steps].sort() };
  };

  it("where a place holds some of the colours only", () => {
    const net = coloured(
      "coloured",
      [["p", "all(C)", { colourSet: "C" }], ["q", "", { colourSet: "D" }]],
      [["t"], ["u"]],
      [["p", "t", "x"], ["t", "q", "x"], ["q", "u", "x"], ["u", "p", "succ(x, C)"], ["q", "t", "x", "inhibitor"]],
      {
        colourSets: [{ name: "C", type: "enum", values: ["r", "g", "b"] }, { name: "D", type: "subset", components: ["C"], predicate: "x <> b" }],
        variables: [{ name: "x", colourSet: "C" }],
      },
    );
    const { net: u, mapping } = unfold(net);
    const label = new Map(mapping.places.map((p) => [p.id, `${p.placeName}[${p.colourText}]`]));
    expect(graph(u, (id) => label.get(id)!)).toEqual(graph(net));
    expect(u.transitions.map((t) => t.name)).toEqual(["t_r", "t_g", "u_r", "u_g"]);
  });

  it("with every kind of arc", () => {
    const inscriptions = ["x", "2`x", "x ++ r", "", "all(C)", "0`x"];
    let nets = 0;
    for (const kind of ["read", "inhibitor", "equal", "reset"] as const)
      for (const inscription of inscriptions) {
        if (!inscription && kind !== "reset") continue;
        const net = coloured(
          "coloured",
          [["p", "2`r ++ 1`g", { colourSet: "C" }], ["q", "r ++ b", { colourSet: "C" }]],
          [["t", { guard: "x <> b" }], ["u"]],
          [["p", "t", "x"], ["q", "t", inscription, kind], ["t", "q", "x"], ["q", "u", "x"], ["u", "p", "x"]],
          { colourSets: [{ name: "C", type: "enum", values: ["r", "g", "b"] }], variables: [{ name: "x", colourSet: "C" }] },
        );
        const { net: u, mapping } = unfold(net);
        const label = new Map(mapping.places.map((p) => [p.id, `${p.placeName}[${p.colourText}]`]));
        expect(graph(u, (id) => label.get(id)!), `${kind} ${inscription}`).toEqual(graph(net));
        nets++;
      }
    expect(nets).toBe(21);
  });
});
