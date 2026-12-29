import { describe, expect, it } from "vitest";
import {
  Arc,
  ArcKind,
  ColourSetDecl,
  Declarations,
  Multiset,
  Net,
  NetClass,
  UserFunction,
  Value,
  colourSetDomain,
  compile,
  disabledReasons,
  emptyNet,
  enabledBindings,
  evaluate,
  fire,
  initialMarking,
  inlineFunctions,
  markingKey,
  parse,
  valueKey,
} from "@pns/core";

function net(
  netClass: NetClass,
  places: [string, string, Partial<Net["places"][number]>?][],
  transitions: [string, Partial<Net["transitions"][number]>?][],
  arcs: [string, string, string, ArcKind?][],
  declarations: Partial<Declarations> = {},
): Net {
  const n = emptyNet(netClass);
  n.places = places.map(([name, marking, extra], i) => ({ id: `p${i}`, name, x: 0, y: 0, marking, ...extra }));
  n.transitions = transitions.map(([name, extra], i) => ({ id: `t${i}`, name, x: 0, y: 0, ...extra }));
  const id = (name: string) => n.places.find((p) => p.name === name)?.id ?? n.transitions.find((t) => t.name === name)!.id;
  n.arcs = arcs.map(([source, target, inscription, kind], i): Arc => ({ id: `a${i}`, source: id(source), target: id(target), inscription, kind: kind ?? "normal" }));
  n.declarations = { ...n.declarations, ...declarations };
  return n;
}

const messages = (n: Net, severity?: "error" | "warning") =>
  compile(n)
    .problems.filter((p) => !severity || p.severity === severity)
    .map((p) => p.message);

const fn = (name: string, params: string[], body: string) => ({ name, params, body });
const functionMap = (list: ReturnType<typeof fn>[]): Map<string, UserFunction> =>
  new Map(list.map((f) => [f.name, { name: f.name, params: f.params, body: parse(f.body) }]));

const plain = { lookup: () => undefined };
const value = (src: string) => evaluate(parse(src), plain);

describe("names that JavaScript objects already have", () => {
  it.each(["constructor", "toString", "valueOf", "hasOwnProperty"])("%s can name a place and a constant", (name) => {
    expect(parse(name)).toEqual({ k: "id", name });
    const byPlace = net("xpt", [[name, "2"], ["q", ""]], [["t"]], [[name, "t", name], ["t", "q", "1"]]);
    expect(messages(byPlace)).toEqual([]);
    expect(enabledBindings(compile(byPlace), 0, initialMarking(compile(byPlace)))).toEqual({ bindings: [{}] });
    const byConstant = net("xpt", [["p", "2"]], [["t"]], [["p", "t", name]], { constants: [{ name, value: "2" }] });
    expect(messages(byConstant)).toEqual([]);
    expect(enabledBindings(compile(byConstant), 0, initialMarking(compile(byConstant))).bindings).toHaveLength(1);
  });
});

describe("user functions", () => {
  // g has a free x, the constant; f has a parameter of the same name.
  const nested = [fn("g", ["y"], "x + y"), fn("f", ["x"], "g(1) + x")];

  it("a free name in a body means the declared constant, not a parameter of the calling function", () => {
    const n = net("pt", [["p", "f(5)"]], [], [], { constants: [{ name: "x", value: "100" }], functions: nested });
    expect(messages(n)).toEqual([]);
    expect(initialMarking(compile(n))[0].size).toBe(106);
  });

  it("written out in full they keep the same value", () => {
    const e = inlineFunctions(parse("f(5) + f(x)"), functionMap(nested));
    expect(evaluate(e, { lookup: (name) => (name === "x" ? 100 : undefined) })).toBe(106 + 201);
  });

  it("an argument with the name of a parameter is not substituted twice", () => {
    const e = inlineFunctions(parse("d(y, x)"), functionMap([fn("d", ["x", "y"], "x - y")]));
    const at: Record<string, Value> = { x: 1, y: 10 };
    expect(evaluate(e, { lookup: (name) => at[name] })).toBe(9);
  });

  it("refuses functions that double the work at every level", () => {
    const functions = [fn("f0", [], "1"), ...Array.from({ length: 40 }, (_, i) => fn(`f${i + 1}`, [], `f${i}() + f${i}()`))];
    const n = net("pt", [["p", "f40()"]], [], [], { functions });
    const start = performance.now();
    expect(messages(n, "error")).toContainEqual(expect.stringMatching(/^Function f40: .*steps/));
    expect(performance.now() - start).toBeLessThan(1000);
    // Smaller ones still work.
    const small = net("pt", [["p", "f8()"]], [], [], { functions: functions.slice(0, 9) });
    expect(messages(small)).toEqual([]);
    expect(initialMarking(compile(small))[0].size).toBe(256);
  });

  it("refuses to write out a nest of calls that grows without end", () => {
    const square = functionMap([fn("sq", ["x"], "x * x")]);
    const deep = `${"sq(".repeat(60)}k${")".repeat(60)}`;
    expect(() => inlineFunctions(parse(deep), square)).toThrow(/too long/);
    expect(evaluate(inlineFunctions(parse("sq(sq(3))"), square), plain)).toBe(81);
    // Using the argument once does not grow, however deep the nest is.
    const same = functionMap([fn("same", ["x"], "x")]);
    expect(inlineFunctions(parse(`${"same(".repeat(60)}k${")".repeat(60)}`), same)).toEqual({ k: "id", name: "k" });
  });

  it("finds recursion and long chains of calls without running out of stack", () => {
    const chain = Array.from({ length: 20_000 }, (_, i) => fn(`c${i}`, [], i ? `c${i - 1}()` : "1"));
    expect(messages(net("pt", [], [], [], { functions: chain.slice(0, 60) }))).toEqual([]);
    const all = messages(net("pt", [], [], [], { functions: chain }), "error");
    expect(all[0]).toMatch(/^Function c64: .*nested/);
    const loop = messages(net("pt", [], [], [], { functions: [fn("a", [], "b()"), fn("b", [], "c() + d()"), fn("c", [], "a()"), fn("d", [], "b()"), fn("e", [], "a()")] }), "error");
    expect(loop.filter((m) => /calls itself/.test(m)).map((m) => m.split(" ")[1])).toEqual(["a", "b", "c", "d"]);
  });
});

describe("division by zero", () => {
  it.each(["1 / 0", "1 % 0", "div(1, 0)", "(1 % 0) = (5 % 0)"])("%s is an error", (src) => {
    expect(() => value(src)).toThrow("Division by zero");
  });
  it("other remainders and whole divisions are unchanged", () => {
    expect([value("7 % 3"), value("div(7, 2)"), value("div(-7, 2)")]).toEqual([1, 3, -3]);
  });
});

describe("colour sets", () => {
  const sets = (list: ColourSetDecl[]) => ({ colourSets: list });

  it("a product is measured before it is built", () => {
    const n = net("coloured", [["p", "", { colourSet: "P" }]], [], [], sets([{ name: "A", type: "int", min: 1, max: 100_000 }, { name: "P", type: "product", components: ["A", "A"] }]));
    const start = performance.now();
    expect(messages(n)).toContain("Colour set P is too large");
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("an integer range beyond the exact whole numbers is refused instead of counting forever", () => {
    expect(() => colourSetDomain({ name: "I", type: "int", min: 1e17, max: 1e17 + 64 }, new Map())).toThrow(/whole numbers/);
    expect(() => colourSetDomain({ name: "I", type: "int", min: 0.5, max: 3 }, new Map())).toThrow(/whole numbers/);
    expect(colourSetDomain({ name: "I", type: "int", min: -1, max: 1 }, new Map())).toEqual([-1, 0, 1]);
  });

  it("a union of large sets does not run out of stack", () => {
    const big = Array.from({ length: 60_000 }, (_, i) => i);
    expect(() => colourSetDomain({ name: "U", type: "union", components: ["A", "A"] }, new Map([["A", big]]))).toThrow("Colour set U is too large");
  });

  it("succ and pred of a set declared later say so", () => {
    const n = net("coloured", [], [], [], sets([
      { name: "I", type: "int", min: 1, max: 3 },
      { name: "S", type: "subset", components: ["I"], predicate: "succ(red) = green" },
      { name: "C", type: "enum", values: ["red", "green"] },
    ]));
    expect(messages(n, "error")).toEqual([expect.stringMatching(/predicate of colour set S: .*C.*before/)]);
  });
});

describe("names nobody declared", () => {
  const C: ColourSetDecl = { name: "C", type: "enum", values: ["red", "green"] };

  it("are errors in arc inscriptions and guards", () => {
    expect(messages(net("xpt", [["p", "2"]], [["t"]], [["p", "t", "nosuch"]]))).toEqual(["Arc p → t: unknown name nosuch"]);
    const n = net("coloured", [["p", "red", { colourSet: "C" }]], [["t", { guard: "nosuch = red" }]], [["p", "t", "blue"]], { colourSets: [C] });
    expect(messages(n, "error")).toEqual(["Arc p → t: unknown name blue", "Guard of t: unknown name nosuch"]);
  });

  it("are warnings in rates and in functions, which may never be used", () => {
    const n = net("stochastic", [["p", "2"]], [["t", { rate: "k * nosuch * p * f(1)" }]], [["p", "t", "1"]], {
      constants: [{ name: "k", value: "2" }],
      functions: [fn("f", ["x"], "x + p + other")],
    });
    expect(messages(n)).toEqual(["Rate of t: unknown name nosuch", "Function f: unknown name other"]);
    expect(messages(n, "error")).toEqual([]);
  });

  it("known names are left alone", () => {
    const plainNet = net("xpt", [["p", "2"], ["q", "1"]], [["t"]], [["p", "t", "q + k"], ["t", "q", "p"]], { constants: [{ name: "k", value: "1" }] });
    expect(messages(plainNet)).toEqual([]);
    const coloured = net(
      "coloured",
      [["p", "all(C)", { colourSet: "C" }], ["d", "dot", { colourSet: "Dot" }]],
      [["t", { guard: "x = red or succ(x) = red" }]],
      [["p", "t", "x"], ["d", "t", "dot"], ["t", "p", "x"]],
      { colourSets: [{ name: "Dot", type: "dot" }, C], variables: [{ name: "x", colourSet: "C" }] },
    );
    expect(messages(coloured)).toEqual([]);
    const scheduled = net("stochastic", [["p", ""]], [["t", { kind: "scheduled", rate: "_SimStart, 1, _SimEnd" }]], [["t", "p", "1"]]);
    expect(messages(scheduled)).toEqual([]);
  });
});

describe("logical places", () => {
  it("copies that disagree on the marking are reported", () => {
    const n = net("pt", [["p", "2", { logical: true }], ["p", "5", { logical: true }], ["q", "", { logical: true }], ["q", "0", { logical: true }]], [], []);
    expect(messages(n)).toEqual([expect.stringMatching(/^The copies of the logical place p hold different markings \(2 and 5\)/)]);
    expect(initialMarking(compile(n))[0].size).toBe(2);
  });
});

describe("bindings", () => {
  const C: ColourSetDecl = { name: "C", type: "enum", values: ["r", "g"] };

  it("a coefficient of zero asks for no token", () => {
    const n = net("coloured", [["p", "", { colourSet: "C" }], ["q", "", { colourSet: "C" }]], [["t"]], [["p", "t", "0`x"], ["t", "q", "x"]], {
      colourSets: [C],
      variables: [{ name: "x", colourSet: "C" }],
    });
    const cn = compile(n);
    expect(enabledBindings(cn, 0, initialMarking(cn)).bindings).toEqual([{ x: "r" }, { x: "g" }]);
  });

  it("a coefficient that is itself a variable may be zero", () => {
    const n = net("coloured", [["p", "", { colourSet: "C" }], ["q", "", { colourSet: "C" }]], [["t"]], [["p", "t", "k`x"], ["t", "q", "x"]], {
      colourSets: [C, { name: "N", type: "int", min: 0, max: 2 }],
      variables: [{ name: "x", colourSet: "C" }, { name: "k", colourSet: "N" }],
    });
    const cn = compile(n);
    expect(enabledBindings(cn, 0, initialMarking(cn)).bindings).toEqual([{ x: "r", k: 0 }, { x: "g", k: 0 }]);
  });

  it("explains a blocked transition without listing a million bindings", () => {
    const n = net("coloured", [["p", "", { colourSet: "Dot" }]], [["t", { guard: "x + y + z > 1000" }]], [["p", "t", "dot"]], {
      colourSets: [{ name: "Dot", type: "dot" }, { name: "A", type: "int", min: 1, max: 1000 }],
      variables: ["x", "y", "z"].map((name) => ({ name, colourSet: "A" })),
    });
    const cn = compile(n);
    const start = performance.now();
    expect(disabledReasons(cn, 0, initialMarking(cn))).toEqual([
      "it has 1000000000 bindings; none of those checked satisfies the guard and the arcs",
    ]);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("an expression that cannot be evaluated is the reason, not the bindings", () => {
    const n = net("coloured", [["p", "all(C)", { colourSet: "C" }]], [["t", { guard: "x + 1 = 2" }]], [["p", "t", "x"]], {
      colourSets: [C],
      variables: [{ name: "x", colourSet: "C" }],
    });
    const cn = compile(n);
    expect(disabledReasons(cn, 0, initialMarking(cn))).toEqual(["Expected a number but got r"]);
  });
});

describe("keys of markings and values", () => {
  it("different markings have different keys", () => {
    const states: [Value, number][][] = [[["a", 1], ["b", 1]], [["a++b", 1]], [[1, 1]], [["1", 1]], [[["a", "b"], 1]], [["(a,b)", 1]], [["dot", 3]], [["dot", 1]], [[3, 1]], []];
    const keys = states.map((s) => markingKey([new Multiset(s)]));
    expect(new Set(keys).size).toBe(states.length);
    expect(markingKey([new Multiset([["a|b", 1]])])).not.toBe(markingKey([new Multiset([["a", 1]]), new Multiset([["b", 1]])]));
  });

  it("equal markings have equal keys whatever the order of their tokens", () => {
    expect(markingKey([new Multiset([["b", 2], ["a", 1]])])).toBe(markingKey([new Multiset([["a", 1], ["b", 1], ["b", 1]])]));
  });

  it("values that are not numbers are told apart", () => {
    expect(new Set([valueKey(NaN), valueKey(Infinity), valueKey(-Infinity), valueKey("NaN"), valueKey(new Multiset([["a", 1]])), valueKey([new Multiset([["a", 1]])]), valueKey([new Multiset([["b", 1]])])]).size).toBe(7);
    expect(value("(1`(1,2) ++ 1`(3,4)) = (1`(3,4) ++ 1`(1,2))")).toBe(true);
  });
});

describe("colour functions", () => {
  const sets: ColourSetDecl[] = [
    { name: "Dot", type: "dot" },
    { name: "Row", type: "int", min: 1, max: 3 },
    { name: "Gene", type: "enum", values: ["a", "b", "c"] },
    { name: "Cell", type: "product", components: ["Row", "Gene"] },
    { name: "Odd", type: "subset", components: ["Cell"], predicate: "component(x, 1) % 2 = 1 and component(x, 2) <> b" },
  ];
  const variables = [{ name: "r", colourSet: "Row" }, { name: "g", colourSet: "Gene" }];
  /** The marking `text` of a place of colour set `set`, or the problem it has. */
  const marking = (text: string, set: string) => {
    const n = net("coloured", [["p", text, { colourSet: set }]], [], [], { colourSets: sets, variables });
    const bad = messages(n);
    return bad.length ? bad.join("; ") : initialMarking(compile(n))[0].toString();
  };

  it("the next and the previous colour wrap around inside a given colour set", () => {
    expect(marking("succ(3, Row) ++ succ(1, Row)", "Row")).toBe("1++2");
    expect(marking("pred(1, Row)", "Row")).toBe("3");
    expect(marking("succ((1, c), Cell)", "Cell")).toBe("(2,a)");
    expect(marking("succ(c) ++ pred(a, Gene)", "Gene")).toBe("a++c");
    expect(marking("succ(7, Row)", "Row")).toMatch(/7 is not in colour set Row/);
    expect(marking("succ(1, Nowhere)", "Row")).toMatch(/Nowhere/);
  });

  it("without a colour set the next whole number is one more", () => {
    expect(marking("succ(2)", "Row")).toBe("3");
    expect(marking("succ(3)", "Row")).toMatch(/4 is not in colour set Row/);
  });

  it("component picks one part of a product colour", () => {
    expect(marking("component((2, c), 1)", "Row")).toBe("2");
    expect(marking("component((2, c), 2)", "Gene")).toBe("c");
    expect(marking("component((2, c), 3)", "Gene")).toMatch(/\(2,c\) has no component 3/);
    expect(marking("component(2, 1)", "Row")).toMatch(/2 is not a value of a product colour set/);
    expect(marking("all(Odd)", "Cell")).toBe("(1,a)++(1,c)++(3,a)++(3,c)");
  });

  it("elemOf tells whether a value belongs to a colour set", () => {
    const n = net("coloured", [["p", "all(Cell)", { colourSet: "Cell" }]], [["t", { guard: "elemOf((r, g), Odd)" }]], [["p", "t", "(r, g)"]], { colourSets: sets, variables });
    expect(messages(n)).toEqual([]);
    const cn = compile(n);
    expect(enabledBindings(cn, 0, initialMarking(cn)).bindings).toHaveLength(4);
  });

  it("when gives its value only if the condition holds", () => {
    expect(marking("when(1 = 1, a) ++ when(1 = 2, b) ++ when(true, 2`c)", "Gene")).toBe("a++2`c");
    // In a sum nothing counts as zero, and a value that is not wanted is not worked out.
    expect(value("when(false, 1 / 0) + when(true, 3)")).toBe(3);
    expect(value("when(false, 5) > 0")).toBe(false);
    expect(() => value("when(true, 1 / 0)")).toThrow(/Division by zero/);
    expect(() => value("when(true)")).toThrow(/a condition and a value/);
    const n = net("coloured", [["p", "all(Row)", { colourSet: "Row" }], ["q", "", { colourSet: "Row" }]], [["t"]], [["p", "t", "r"], ["t", "q", "when(r < 3, r + 1)"]], { colourSets: sets, variables });
    expect(messages(n)).toEqual([]);
    const cn = compile(n);
    const after = enabledBindings(cn, 0, initialMarking(cn)).bindings.map((b) => fire(cn, 0, b, initialMarking(cn))[1].toString());
    expect(after.sort()).toEqual(["", "2", "3"]);
  });
});

describe("the order of an enumeration", () => {
  const level: ColourSetDecl = { name: "Level", type: "enum", values: ["low", "medium", "high"] };
  const declarations = { colourSets: [level], variables: [{ name: "x", colourSet: "Level" }, { name: "y", colourSet: "Level" }] };
  const found = (guard: string, extra: Partial<Declarations> = {}) => {
    const cn = compile(net("coloured", [["p", "all(Level)", { colourSet: "Level" }]], [["t", { guard }]], [["p", "t", "x"]], { ...declarations, ...extra }));
    return enabledBindings(cn, 0, initialMarking(cn)).bindings.map((b) => b.x);
  };

  it("is that of its declaration, as for succ and pred", () => {
    expect(found("x < high")).toEqual(["low", "medium"]);
    expect(found("x >= medium")).toEqual(["medium", "high"]);
    expect(found("x > low & x <= medium")).toEqual(["medium"]);
  });

  it("counts in functions and in the condition of a subset too", () => {
    expect(found("above(x, low)", { functions: [fn("above", ["a", "b"], "a > b")] })).toEqual(["medium", "high"]);
    const subset: ColourSetDecl = { name: "Raised", type: "subset", components: ["Level"], predicate: "x > low" };
    expect(found("elemOf(x, Raised)", { colourSets: [level, subset] })).toEqual(["medium", "high"]);
  });
});

describe("a place with the name of a colour set", () => {
  it("does not hide the set from all, succ and elemOf", () => {
    const declarations = { colourSets: [{ name: "Cell", type: "int", min: 1, max: 3 } as ColourSetDecl], variables: [{ name: "x", colourSet: "Cell" }] };
    const n = net("coloured", [["Cell", "all(Cell)", { colourSet: "Cell" }], ["q", "", { colourSet: "Cell" }]], [["t"], ["u", { guard: "elemOf(x, Cell)" }]], [["Cell", "t", "all(Cell)"], ["t", "q", "all(Cell)"], ["Cell", "u", "x"], ["u", "q", "succ(x, Cell)"]], declarations);
    const cn = compile(n);
    const M = initialMarking(cn);
    expect(enabledBindings(cn, 0, M)).toEqual({ bindings: [{}] });
    expect(enabledBindings(cn, 1, M)).toEqual({ bindings: [{ x: 1 }, { x: 2 }, { x: 3 }] });
    expect(fire(cn, 1, { x: 3 }, M)[1].toString()).toBe("1");
  });
});

describe("amounts in coloured nets", () => {
  const colourSets: ColourSetDecl[] = [{ name: "Dot", type: "dot" }, { name: "C", type: "enum", values: ["red", "blue"] }];
  it("a continuous place holds real amounts of a colour", () => {
    const n = net("colouredContinuous", [["p", "0.5`red ++ 1.25`blue", { colourSet: "C" }], ["d", "2.5", { colourSet: "Dot" }]], [["t"]], [["p", "t", "k`red"], ["d", "t", "0.1"]], {
      colourSets,
      constants: [{ name: "k", value: "0.001" }],
    });
    expect(messages(n)).toEqual([]);
    const M = initialMarking(compile(n));
    expect(M[0].count("red")).toBe(0.5);
    expect(M[0].count("blue")).toBe(1.25);
    expect(M[1].size).toBe(2.5);
  });

  it("a discrete place holds whole tokens only", () => {
    const bad = net("coloured", [["p", "0.5`red", { colourSet: "C" }], ["d", "1.5", { colourSet: "Dot" }]], [["t"]], [["p", "t", "0.5`red"]], { colourSets });
    expect(messages(bad)).toEqual([expect.stringMatching(/^Marking of p: .*0\.5`red.*whole/), expect.stringMatching(/^Marking of d: .*whole/)]);
    const cn = compile(net("coloured", [["p", "all(C)", { colourSet: "C" }]], [["t"]], [["p", "t", "0.5`red"]], { colourSets }));
    expect(enabledBindings(cn, 0, initialMarking(cn)).error).toMatch(/whole/);
    expect(() => value("(0 - 1)`2")).toThrow(/zero or more/);
  });
});

describe("equal and reset arcs count colour by colour, as inhibitor arcs do", () => {
  const D: Partial<Declarations> = { colourSets: [{ name: "C", type: "enum", values: ["r", "g", "b"] }], variables: [{ name: "x", colourSet: "C" }] };
  const C = { colourSet: "C" };
  const run = (n: Net, t = 0) => {
    const cn = compile(n);
    const M = initialMarking(cn);
    return enabledBindings(cn, t, M).bindings.map((b) => ({ b, after: fire(cn, t, b, M).map((m) => m.entries().map(([c, k]) => `${k}${c}`).sort().join(" ")) }));
  };

  it("an equal arc compares the colours it names and leaves the others alone", () => {
    const n = net("coloured", [["p", "2`r ++ 1`g", C]], [["t"]], [["p", "t", "2`x", "equal"]], D);
    expect(run(n).map((r) => r.b)).toEqual([{ x: "r" }]);
    n.arcs[0].inscription = "2`r ++ 2`g";
    expect(run(n)).toEqual([]);
    expect(disabledReasons(compile(n), 0, initialMarking(compile(n)))).toEqual(["p has g++2`r, the equal arc needs exactly 2`g++2`r"]);
  });

  it("an equal arc without tokens asks for an empty place", () => {
    const n = net("coloured", [["p", "1`g", C]], [["t"]], [["p", "t", "0`r", "equal"]], D);
    expect(run(n)).toEqual([]);
    n.places[0].marking = "";
    expect(run(n)).toHaveLength(1);
  });

  it("a reset arc empties the colours it names, and all of them without an inscription", () => {
    const n = net("coloured", [["p", "2`r ++ 1`g ++ 3`b", C]], [["t"]], [["p", "t", "r ++ b", "reset"]], D);
    expect(run(n)).toEqual([{ b: {}, after: ["1g"] }]);
    n.arcs[0].inscription = "";
    expect(run(n)).toEqual([{ b: {}, after: [""] }]);
    n.arcs[0].inscription = "x";
    expect(run(n).map((r) => r.after[0])).toEqual(["1g 3b", "2r 3b", "1g 2r"]);
  });

  it("tokens taken and put back count around the reset", () => {
    const n = net("coloured", [["p", "2`r ++ 1`g", C]], [["t"]], [["p", "t", "r"], ["p", "t", "r", "reset"], ["t", "p", "4`r"]], D);
    expect(run(n).map((r) => r.after[0])).toEqual(["1g 4r"]);
    // The capacity holds for what is there afterwards.
    n.places[0].capacity = 4;
    expect(run(n)).toHaveLength(1);
    n.places[0].capacity = 3;
    expect(run(n)).toEqual([]);
  });
});

describe("inhibitor arcs whose weight depends on the marking", () => {
  const P = { functions: [{ name: "free", params: [], body: "cap - used" }] };
  const blocked = (weight: string, used: number, decl: Partial<Declarations> = {}) => {
    // t may fire while fewer tokens wait than there is room left.
    const n = net("xpt", [["wait", "", {}], ["cap", "2"], ["used", String(used)]], [["t"]], [["wait", "t", weight, "inhibitor"], ["t", "wait", "1"]], decl);
    const cn = compile(n);
    expect(cn.problems.filter((p) => p.severity === "error")).toEqual([]);
    return disabledReasons(cn, 0, initialMarking(cn));
  };

  it("block when the weight becomes 0", () => {
    expect(blocked("cap - used", 1)).toEqual([]);
    expect(blocked("cap - used", 2)).toEqual(["the inhibitor arc from wait blocks it: its weight is 0 in this marking"]);
  });

  it("block as well when a function names the places", () => {
    expect(blocked("free()", 1, P)).toEqual([]);
    expect(blocked("free()", 2, P)).toHaveLength(1);
  });

  it("have no effect when the weight is always 0", () => {
    expect(blocked("0", 2)).toEqual([]);
    expect(blocked("k", 2, { constants: [{ name: "k", value: "0" }] })).toEqual([]);
  });
});

describe("a colour that the output place cannot hold", () => {
  it("rules out the binding, as in Snoopy, and is given as the reason", () => {
    const n = net("coloured", [["p", "all(C)", { colourSet: "C" }], ["q", "", { colourSet: "D" }]], [["t"]], [["p", "t", "x"], ["t", "q", "x"]], {
      colourSets: [{ name: "C", type: "enum", values: ["r", "g", "b"] }, { name: "D", type: "subset", components: ["C"], predicate: "x <> b" }],
      variables: [{ name: "x", colourSet: "C" }],
    });
    const cn = compile(n);
    const M = initialMarking(cn);
    expect(enabledBindings(cn, 0, M)).toEqual({ bindings: [{ x: "r" }, { x: "g" }] });
    expect(() => fire(cn, 0, { x: "b" }, M)).toThrow("t is not enabled");
    n.places[0].marking = "b";
    const only = compile(n);
    expect(disabledReasons(only, 0, initialMarking(only))).toEqual(["it would put b into q, which is not in D"]);
  });
});

describe("search for bindings", () => {
  const grid = (size: number, guard: string, marking: string): Net =>
    net("coloured", [["p", marking, { colourSet: "Grid" }]], [["t", { guard }]], [["p", "t", "(x,y)"], ["t", "p", "(a,b)"]], {
      colourSets: [
        { name: "R", type: "int", min: 1, max: size },
        { name: "Grid", type: "product", components: ["R", "R"] },
      ],
      variables: ["x", "y", "a", "b"].map((name) => ({ name, colourSet: "R" })),
      functions: [{ name: "next", params: ["x", "y", "a", "b"], body: "a = x & (b = y - 1 | b = y + 1) | (a = x - 1 | a = x + 1) & b = y" }],
    });
  const found = (n: Net) => {
    const cn = compile(n);
    return enabledBindings(cn, 0, initialMarking(cn));
  };

  it("finds the neighbours on a grid of 60 x 60 cells", () => {
    const start = performance.now();
    const r = found(grid(60, "next(x, y, a, b)", "3`(31,31)"));
    expect(r.error).toBeUndefined();
    expect(r.bindings).toEqual([
      { x: 31, y: 31, a: 30, b: 31 },
      { x: 31, y: 31, a: 31, b: 30 },
      { x: 31, y: 31, a: 31, b: 32 },
      { x: 31, y: 31, a: 32, b: 31 },
    ]);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("gives the same bindings as trying them all", () => {
    for (const guard of [
      "next(x, y, a, b)",
      "not next(x, y, a, b) and a < b",
      "x + y = a + b or a = 2",
      "not (x = a or y = b)",
      "x < 3 and (a = 1 or not (b > x))",
      "x = 1 and 6 / (a - 1) > 2 * b",
    ]) {
      const n = grid(4, guard, "all(Grid)");
      const cn = compile(n);
      const M = initialMarking(cn);
      const e = parse(guard);
      const all: Record<string, number>[] = [];
      let failed = false;
      for (let x = 1; x <= 4; x++)
        for (let y = 1; y <= 4; y++)
          for (let a = 1; a <= 4; a++)
            for (let b = 1; b <= 4; b++) {
              const binding: Record<string, number> = { x, y, a, b };
              try {
                if (!failed && evaluate(e, { lookup: (name) => binding[name], functions: cn.functions })) all.push(binding);
              } catch {
                failed = true;
              }
            }
      const r = enabledBindings(cn, 0, M);
      expect(r.bindings, guard).toEqual(all);
      expect(r.error, guard).toBe(failed ? "Division by zero" : undefined);
    }
  });

  it("the tokens of a product colour set limit each of its variables", () => {
    const n = grid(300, "a = x and b = y", "(1,2) ++ (299,300)");
    expect(found(n)).toEqual({ bindings: [{ x: 1, y: 2, a: 1, b: 2 }, { x: 299, y: 300, a: 299, b: 300 }] });
    n.arcs[0].inscription = "(x,y) ++ 0`(a,b)";
    expect(found(n).bindings).toHaveLength(2);
    n.arcs[0].inscription = "(x,y) ++ (a,b)";
    expect(found(n)).toEqual({ bindings: [] });
  });
});

describe("compile says what a net means", () => {
  const warnings = (n: Net) => compile(n).problems.map((p) => p.message);

  it("an equal arc of weight 0 asks for an empty place, so it has an effect", () => {
    const n = net("xpt", [["p", ""], ["q", ""]], [["t"]], [["p", "t", "0", "equal"], ["t", "p", "1"]]);
    expect(warnings(n)).toEqual([]);
    expect(enabledBindings(compile(n), 0, initialMarking(compile(n))).bindings).toHaveLength(1);
    n.arcs[0].kind = "inhibitor";
    expect(warnings(n)).toEqual(["Arc p → t: weight 0 has no effect"]);
  });

  it("a name of a place and of a constant means the constant", () => {
    const n = net("xpt", [["k", "5"], ["q", "k"]], [["t"]], [["q", "t", "k"]], { constants: [{ name: "k", value: "2" }] });
    expect(warnings(n)).toEqual(["k is the name of a place and of a constant; in expressions it means the constant"]);
    const cn = compile(n);
    expect(initialMarking(cn).map((m) => m.size)).toEqual([5, 2]);
    expect(enabledBindings(cn, 0, initialMarking(cn)).bindings).toHaveLength(1);
  });
});

describe("the token game on large colour sets", () => {
  it("does not copy the whole marking for each binding", () => {
    const n = net(
      "coloured",
      [["p", "all(N)", { colourSet: "N" }], ["q", "", { colourSet: "N" }]],
      [["t"]],
      [["p", "t", "x"], ["t", "q", "x"]],
      { colourSets: [{ name: "N", type: "int", min: 1, max: 10_000 }], variables: [{ name: "x", colourSet: "N" }] },
    );
    const cn = compile(n);
    const start = performance.now();
    expect(enabledBindings(cn, 0, initialMarking(cn)).bindings).toHaveLength(10_000);
    // It took 12 seconds when it did.
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
