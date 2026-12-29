// ANDL and CANDL as Snoopy writes and reads them, and what other tools need to see the same net:
// types, sets of values, fixed places, conditions, schedules, capacities, colours and rates.
import { describe, expect, it } from "vitest";
import { Arc, ArcKind, Net, NetClass, Place, Transition, compile, emptyNet, enabledBindings, initialMarking, parse } from "@pns/core";
import { exportAndl, exportCandl, importAndl } from "@pns/io";
import { fromSnoopyRate, rateInputs, toSnoopyRate } from "../src/snoopy-rates";
import { lts } from "./behaviour";

function net(netClass: NetClass, places: (Partial<Place> & { name: string })[], transitions: (Partial<Transition> & { name: string })[], arcs: [string, string, ArcKind?, string?][]): Net {
  const n = emptyNet(netClass, "net");
  n.places = places.map((p, i) => ({ id: `p${i}`, x: 0, y: 0, marking: "", ...p }));
  n.transitions = transitions.map((t, i) => ({ id: `t${i}`, x: 0, y: 0, ...t }));
  const id = (name: string) => [...n.places, ...n.transitions].find((x) => x.name === name)!.id;
  n.arcs = arcs.map(([s, t, kind = "normal", inscription = ""], i): Arc => ({ id: `a${i}`, source: id(s), target: id(t), kind, inscription }));
  return n;
}

const nameOf = (n: Net, id: string) => [...n.places, ...n.transitions].find((x) => x.id === id)!.name;
const arcsOf = (n: Net) => n.arcs.map((a) => [nameOf(n, a.source), nameOf(n, a.target), a.kind, a.inscription]);

function andl(n: Net): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  return { text: (n.declarations.colourSets.length > 1 ? exportCandl : exportAndl)(n, (w) => warnings.push(w)), warnings };
}

describe("reading ANDL", () => {
  it("constants with several sets of values, fixed places, modifier arcs and a schedule", () => {
    const { net: n, warnings } = importAndl(`
xspn [model-1]
{
constants:
  valuesets[Main:V_Set_0]
marking:
  int S0 = [100:1e3];
  int I0 = [:S0/100];
parameter:
  double k = [1.0e-3:];
places:
  S = S0;
  E{fix} = 1;
  I = I0;
transitions:
  infect
    : [E]
    : [I + 2] & [S - 1] & [I - 1]
    : k*E*S*I
    ;
  scheduled:
    dose
      :
      : [I = 5]
      : 10,0,10
      ;
    wash
      :
      : [I = 0]
      : 1,2,_SimEnd
      ;
}
`);
    expect(warnings).toEqual(["Constants with several values were imported with the first one only."]);
    expect(n.netClass).toBe("stochastic");
    expect(n.name).toBe("model-1");
    expect(n.declarations.constants).toEqual([
      { name: "S0", value: "100", group: "marking" },
      { name: "I0", value: "S0/100", group: "marking" },
      { name: "k", value: "1.0e-3", group: "parameter" },
    ]);
    expect(n.places.map((p) => [p.name, p.marking, !!p.fixed])).toEqual([["S", "S0", false], ["E", "1", true], ["I", "I0", false]]);
    expect(n.transitions.map((t) => [t.name, t.kind, t.rate])).toEqual([["infect", undefined, "k*E*S*I"], ["dose", "scheduled", "10"], ["wash", "scheduled", "1, 2, _SimEnd"]]);
    expect(arcsOf(n)).toEqual([
      ["E", "infect", "modifier", ""],
      ["infect", "I", "normal", "2"],
      ["S", "infect", "normal", "1"],
      ["I", "infect", "normal", "1"],
      ["I", "dose", "reset", ""],
      ["dose", "I", "normal", "5"],
      ["I", "wash", "reset", ""],
    ]);
    expect(compile(n).problems.filter((p) => p.severity === "error")).toEqual([]);
  });

  it("takes a label's name for a transition when the colon stands on the next line", () => {
    const { net: n } = importAndl("gspn [x] { places: P = 1; transitions: stochastic: immediate\n : : [P - 1] : 1 ; immediate: go : : [P - 1] : 2 ; }");
    expect(n.transitions.map((t) => [t.name, t.kind, t.rate])).toEqual([["immediate", undefined, "1"], ["go", "immediate", "2"]]);
  });

  it("gives the right line of an error after a comment of several lines", () => {
    expect(() => importAndl("/* one\n two\n three */\npn [x]\n{\nplaces:\n  P = 1;\ntransitions:\n  T : [Q >= 1] : [P - 1] ;\n}")).toThrow("ANDL, line 9: the condition");
  });

  it("time nets, though ANDL has no firing intervals", () => {
    const { net: n, warnings } = importAndl("tpn [x] { places: P = 1; transitions: T : : [P - 1] ; }");
    expect(n.netClass).toBe("timed");
    expect(warnings).toEqual(["ANDL has no firing intervals: every transition of the time net got the interval 0 to infinity."]);
  });

  it("a large file in a moment", () => {
    const N = 20_000;
    const lines = ["pn [big]", "{", "places:"];
    for (let i = 0; i < N; i++) lines.push(`  P${i} = 1;`);
    lines.push("transitions:");
    for (let i = 0; i < N; i++) lines.push(`  T${i}\n    :\n    : [P${i} - 1] & [P${(i + 1) % N} + 1]\n    ;`);
    const start = performance.now();
    const { net: n } = importAndl([...lines, "}"].join("\n"));
    expect(n.arcs).toHaveLength(2 * N);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe("writing ANDL", () => {
  const typeOf = (n: Net) => andl(n).text.split(" ")[0];

  it("the type says which kinds of transitions there are", () => {
    const with_ = (kind?: Transition["kind"]) => net("stochastic", [{ name: "P", marking: "1" }, { name: "Q" }], [{ name: "T", kind }], [["P", "T"], ["Q", "T", "read"]]);
    expect(typeOf(with_())).toBe("spn");
    expect(typeOf(with_("immediate"))).toBe("gspn");
    expect(typeOf(with_("deterministic"))).toBe("xspn");
    expect(typeOf(with_("scheduled"))).toBe("xspn");
    // The function sets the kind, as in the simulator.
    const n = with_();
    n.transitions[0].rate = "TimedFiring(3)";
    expect(andl(n).text).toMatch(/^xspn[\s\S]* {2}deterministic:\n {4}T\n[\s\S]* {6}: 3\n/);
  });

  it("schedules have a begin, a repetition and an end", () => {
    const n = net("stochastic", [{ name: "P" }], [{ name: "once", kind: "scheduled", rate: "10" }, { name: "often", kind: "scheduled", rate: "0, 5" }], [["once", "P"], ["often", "P"]]);
    const { text } = andl(n);
    expect(text).toContain("      : 10, 0, 10\n");
    expect(text).toContain("      : 0, 5, _SimEnd\n");
    expect(importAndl(text).net.transitions.map((t) => t.rate)).toEqual(["10", "0, 5, _SimEnd"]);
  });

  it("an equal arc is at least n and less than n + 1 tokens, as [P = n] never fires in Snoopy", () => {
    const n = net("xpt", [{ name: "P", marking: "2" }, { name: "Q" }], [{ name: "T" }], [["P", "T", "equal", "2"], ["T", "Q"]]);
    expect(andl(n).text).toContain(": [P >= 2] & [P < 3]");
    expect(arcsOf(importAndl(andl(n).text).net)[0]).toEqual(["P", "T", "equal", "2"]);
    n.declarations.constants = [{ name: "N", value: "2" }];
    n.arcs[0].inscription = "N";
    expect(andl(n).text).toContain(": [P >= N] & [P < N + 1]");
    expect(arcsOf(importAndl(andl(n).text).net)[0]).toEqual(["P", "T", "equal", "N"]);
    // Real amounts between n and n + 1 are not n.
    const flow = net("continuous", [{ name: "P", marking: "2" }], [{ name: "T" }], [["P", "T", "equal", "2"]]);
    expect(andl(flow).text).toContain(": [P = 2]");
  });

  it("a reset arc and an output arc on one place are one update", () => {
    const n = net("xpt", [{ name: "P", marking: "2" }], [{ name: "T" }], [["P", "T"], ["P", "T", "reset"], ["T", "P", "normal", "3"]]);
    expect(andl(n).text).toContain(": [P - 1] & [P = 3]");
    expect(lts(importAndl(andl(n).text).net)).toEqual(lts(n));
  });

  it("parallel arcs are one arc", () => {
    const n = net("xpt", [{ name: "P", marking: "4" }, { name: "Q" }], [{ name: "T" }], [
      ["P", "T"], ["P", "T", "normal", "2"], ["P", "T", "read", "3"], ["P", "T", "read", "4"], ["P", "T", "inhibitor", "6"], ["P", "T", "inhibitor", "5"], ["T", "Q"], ["T", "Q"],
    ]);
    expect(andl(n).text).toContain(": [P >= 4] & [P < 5]\n    : [P - 3] & [Q + 2]");
    expect(lts(importAndl(andl(n).text).net)).toEqual(lts(n));
  });

  it("an inhibitor arc of weight 0 has no effect here and would block the transition there", () => {
    const n = net("xpt", [{ name: "P" }, { name: "Q" }], [{ name: "T" }], [["P", "T", "inhibitor", "none"], ["T", "Q"], ["Q", "T", "inhibitor", "2"]]);
    n.declarations.constants = [{ name: "none", value: "1 - 1" }];
    expect(andl(n).text).toContain("    : [Q < 2]\n");
    expect(lts(importAndl(andl(n).text).net)).toEqual(lts(n));
  });

  it("capacities become conditions", () => {
    const n = net("pt", [{ name: "P", marking: "5" }, { name: "Q", capacity: 3 }, { name: "R", marking: "1", capacity: 1 }], [{ name: "T" }, { name: "U" }], [
      ["P", "T"], ["T", "Q", "normal", "2"], ["Q", "T", "normal", "1"], ["P", "U"], ["U", "Q"], ["R", "U"], ["U", "R"],
    ]);
    const { text, warnings } = andl(n);
    expect(warnings).toEqual([]);
    expect(text).toMatch(/^xpn /);
    expect(text).toContain("  T\n    : [Q < 3]\n    : [P - 1] & [Q - 1] & [Q + 2]");
    expect(text).toContain("  U\n    : [Q < 3]\n    : [P - 1] & [R - 1] & [R + 1] & [Q + 1]");
    const back = importAndl(text).net;
    // The marking that no transition may lead beyond is the same; only the limit is written otherwise.
    expect(lts(back)).toEqual(lts(n));
    const amounts = net("hybrid", [{ name: "P", marking: "5" }, { name: "Q", capacity: 3, continuous: true }], [{ name: "T" }], [["P", "T"], ["T", "Q"]]);
    expect(andl(amounts).warnings).toEqual(["ANDL has no place capacities; those of continuous places were dropped."]);
  });

  it("a rate only names places that are joined to the transition", () => {
    const n = net("stochastic", [{ name: "A", marking: "1" }, { name: "B", marking: "1" }, { name: "C" }], [{ name: "T", rate: "f(B)*A" }, { name: "U", rate: "g(1)" }], [["A", "T"], ["T", "C"]]);
    n.declarations.functions = [{ name: "f", params: ["C"], body: "C + 1" }, { name: "g", params: ["x"], body: "x*C + f(x)" }];
    const { text } = andl(n);
    expect(text).toContain("    T\n      : [B]\n");
    expect(text).toContain("    U\n      : [C]\n");
  });

  it("no name can be mistaken for a word of the language", () => {
    const n = net("stochastic", [{ name: "all", marking: "1" }, { name: "places" }, { name: "exp" }], [{ name: "immediate" }, { name: "place", rate: "exp" }], [["all", "immediate"], ["immediate", "places"], ["exp", "place"]]);
    n.declarations.constants = [{ name: "transition", value: "1", group: "places" }, { name: "k", value: "1", group: "rate constants" }];
    const back = importAndl(andl(n).text).net;
    expect(back.places).toHaveLength(3);
    expect(back.transitions).toHaveLength(2);
    expect(back.transitions[1].rate).toBe("exp_");
    expect(back.declarations.constants.map((c) => c.group)).toEqual(["places_", "rate_constants"]);
    expect(lts(back).states).toHaveLength(lts(n).states.length);
  });
});

describe("rates in the words of Snoopy", () => {
  const none: ReadonlySet<string> = new Set();
  const write = (src: string) => toSnoopyRate(src, { declared: none });

  it("text that means the same stays as it is", () => {
    for (const src of ["MassAction(k)", "k * A*B / (K+A)", "k*A^2 - exp( 3 )", "a - b + c", "a/b*c", "1e9 * A"]) {
      expect(write(src)).toEqual({ text: src });
      expect(fromSnoopyRate(src, { declared: none })).toBe(src);
      expect(fromSnoopyRate(src, { declared: none, snoopy: true })).toBe(src);
    }
  });

  // Snoopy splits a rate at + and -, then * and /, then ^, and only then at > < = & and |.
  it.each([
    ["-A^2", "(-A)^2"],
    ["A > B + 1", "(A > B) + 1"],
    ["k * A = 1", "k * (A = 1)"],
    ["k * (A > B + 1)", "k * ((A > B) + 1)"],
    ["1 | A & 0", "(1 | A) & 0"],
    ["f(-A^2, B) + 1e-7", "f((-A)^2, B) + 1e-7"],
    // Not one of Snoopy's own files: it has no such operators.
    ["A >= B + 1", "A >= B + 1"],
    ["A > 1 and B > 2", "A > 1 and B > 2"],
  ])("%s in a file of Snoopy", (src, want) => {
    expect(fromSnoopyRate(src, { declared: none, snoopy: true })).toBe(want);
    expect(fromSnoopyRate(src, { declared: none })).toBe(src);
    // What is written means there what it means here.
    expect(parse(fromSnoopyRate(write(src).text, { declared: none, snoopy: true }))).toEqual(parse(src));
  });

  it.each([
    // The minus sign of an exponent would be a subtraction, and Snoopy's & binds tighter than its >.
    ["1e-7 * A", "0.0000001 * A"],
    ["1.25e-3*A + 2.5e+21", "0.00125 * A + 2500000000000000000000"],
    ["-A^2", "-(A^2)"],
    ["A * -B", "A * (-B)"],
    ["2^-1", "2^(-1)"],
    ["k * (A > B + 1)", "k * (A > (B + 1))"],
    ["A > 1 and B < 2 or A = 3", "((A > 1) & (B < 2)) | (A = 3)"],
    ["k * (A >= 1) + (A <> B) + (A <= 2)", "k * geq(A, 1) + neq(A, B) + leq(A, 2)"],
    ["not (A > 1)", "not(A > 1)"],
    ["true", "1"],
    ["BioLevelInterpretation(k, 4)", "LevelInterpretation(k, 4)"],
    ["binomial(A, 2)", "BinomialCoefficient(A, 2)"],
    ["min(A, B, 3)", "min(min(A, B), 3)"],
    ["ln(A) + log2(A)", "log(A) + log(A) / log(2)"],
    ["round(A) + div(A, 2) + A % 3", "floor(A + 0.5) + floor(A / 2) + (A - 3 * floor(A / 3))"],
    ["sign(A)", "(A > 0) - (A < 0)"],
    ["MichaelisMenten(v, k, A + B)", "v * (A + B) / (k + (A + B))"],
  ])("%s", (src, want) => {
    expect(write(src)).toEqual({ text: want });
  });

  it("tells which function Snoopy does not have", () => {
    expect(write("k * empty()").lost).toBe("empty()");
    const n = net("stochastic", [{ name: "A", marking: "1" }], [{ name: "T", rate: "when(A > 0, 1 / A)" }], [["A", "T"]]);
    expect(andl(n).warnings).toEqual(['The rate of "T" uses when(), which Snoopy does not know: when(A > 0, 1 / A)']);
  });

  it.each([
    ["geq(A,1)*k", "(A >= 1) * k"],
    ["and(gt(A,1),lt(B,2))", "A > 1 & B < 2"],
    ["or(eq(A,1),neq(B,2)) + not(A)", "(A = 1 | B <> 2) + (!A)"],
    ["LevelInterpretation(k,4)", "BioLevelInterpretation(k, 4)"],
    ["BinomialCoefficient(A,2)", "binomial(A, 2)"],
    ["LigandBindingPotential(n,A/K)", "(1 + A / K)^n"],
    ["Multiplicity(B)*k", "2 * k"],
    ["k*Product(_PrePlaces)", "k * (A * B * E)"],
    ["Summation(1/_PrePlaces)", "1 / A + 1 / B + 1 / E"],
    ["MichaelisMenten(v,k)", "MichaelisMenten(v, k, A * B^2 * E)"],
  ])("reads %s", (src, want) => {
    const n = net("stochastic", [{ name: "A" }, { name: "B" }, { name: "E" }], [{ name: "T" }], [["A", "T"], ["B", "T", "normal", "2"], ["E", "T", "read"]]);
    const inputs = rateInputs(n).get("t0")!;
    expect(fromSnoopyRate(src, { declared: none, inputs })).toBe(want);
    // A function of the net with this name is another one.
    if (/^[A-Z]/.test(src)) expect(fromSnoopyRate(src, { declared: new Set([src.split("(")[0]]), inputs })).toBe(src);
  });
});

describe("CANDL", () => {
  /** x and y of the colour set I (0 to 3), c of E (a, b) and pairs. */
  function coloured(cls: NetClass, places: (Partial<Place> & { name: string })[], transitions: (Partial<Transition> & { name: string })[], arcs: [string, string, ArcKind?, string?][]): Net {
    const n = net(cls, places, transitions, arcs);
    n.declarations.colourSets = [{ name: "Dot", type: "dot" }, { name: "I", type: "int", min: 0, max: 3 }, { name: "E", type: "enum", values: ["a", "b"] }, { name: "Pair", type: "product", components: ["E", "I"] }];
    n.declarations.variables = [{ name: "x", colourSet: "I" }, { name: "y", colourSet: "I" }, { name: "c", colourSet: "E" }];
    return n;
  }

  it("reads the forms that Snoopy writes", () => {
    const { net: n, warnings } = importAndl(`
colspn [grid]
{
constants:
  all:
    int N = 3;
colorsets:
  Dot = {dot};
  enum Kind = {young,old};
  X = {1..N};
  Text = {"up","down"};
  Truth = {false,true};
  Grid = PROD(X,X);
  Diagonal = Grid[x=y];
  Gaps = {1,3..4,7};
variables:
  X : x;
  X : y;
  Kind : k;
colorfunctions:
  bool near(X p, X q) { (p=q+1) | (q=p+1) };
places:
  discrete:
    Kind A = 5\`young++2\`old;
    Grid B = [x=1]4\`(x,y);
    X C = 0\`all;
    Text D = 1\`"up";
    X W{fix} = 1\`all;
transitions:
  move {[near(x,y)]}
    : [C >= {x}] & [C < {3\`y}]
    : [B - {(x,y)}] & [B + {(y,x)}] & [C + {+x}]
    : [x=1] MassAction(2) ++ [x!=1] MassAction(3)
    ;
  clear
    :
    : [B = {(x,y)}] & [A = {all}]
    : MassAction(1)
    ;
}
`);
    expect(n.netClass).toBe("colouredStochastic");
    const sets = n.declarations.colourSets;
    expect(sets.find((c) => c.name === "X")).toEqual({ name: "X", type: "int", min: 1, max: 3 });
    expect(sets.find((c) => c.name === "Text")).toEqual({ name: "Text", type: "string", values: ["up", "down"] });
    expect(sets.find((c) => c.name === "Truth")).toEqual({ name: "Truth", type: "bool" });
    expect(sets.find((c) => c.name === "Diagonal")).toEqual({ name: "Diagonal", type: "subset", components: ["Grid"], predicate: "component(x, 1) = component(x, 2)" });
    const cn = compile(n);
    expect(cn.problems.filter((p) => p.severity === "error")).toEqual([]);
    expect(cn.colourSets.get("Gaps")).toEqual([1, 3, 4, 7]);
    const m = initialMarking(cn).map(String);
    expect(m.slice(0, 2)).toEqual(["2`old++5`young", "4`(1,1)++4`(1,2)++4`(1,3)"]);
    expect(n.places[4].fixed).toBe(true);
    expect(n.transitions.map((t) => [t.guard, t.rate])).toEqual([["near(x,y)", "when(x=1, MassAction(2)) + when(x!=1, MassAction(3))"], [undefined, "MassAction(1)"]]);
    expect(arcsOf(n)).toEqual([
      ["C", "move", "read", "x"],
      ["C", "move", "inhibitor", "3`y"],
      ["B", "move", "normal", "(x,y)"],
      ["move", "B", "normal", "(y,x)"],
      ["move", "C", "normal", "succ(x, X)"],
      ["B", "clear", "reset", "(x,y)"],
      ["A", "clear", "reset", ""],
    ]);
    expect(warnings).toHaveLength(2); // The bounds of X and the colours that B starts with.
  });

  it("writes guards after the name, rates by colour, and arcs with their colours", () => {
    const n = coloured(
      "colouredStochastic",
      [{ name: "P", colourSet: "I", marking: "all(I)" }, { name: "Q", colourSet: "Pair" }, { name: "Z", colourSet: "I" }, { name: "B", marking: "2" }],
      [{ name: "T", guard: "x <> y", rate: "when(x = 1, k*B) + when(x <> 1, 2)" }],
      [["P", "T", "normal", "x"], ["P", "T", "normal", "y"], ["T", "Q", "normal", "(c, x)"], ["Z", "T", "reset", "x"], ["Z", "T", "equal", "y"], ["B", "T", "inhibitor", "3"]],
    );
    n.declarations.constants = [{ name: "k", value: "0.5" }];
    const { text, warnings } = andl(n);
    expect(warnings).toEqual([]);
    expect(text).toContain("    I P = 1`all;\n    Pair Q = 0`all;\n    I Z = 0`all;\n    Dot B = 2`dot;");
    expect(text).toContain("    T {[x != y]}\n      : [Z >= {y}] & [Z < {2`y}] & [B < {3`dot}]\n      : [P - {x ++ y}] & [Z = {x}] & [Q + {(c, x)}]\n      : [x = 1] k * B ++ [x != 1] 2\n      ;");
    const back = importAndl(text);
    expect(back.warnings).toEqual([]);
    expect(arcsOf(back.net)).toContainEqual(["Z", "T", "equal", "y"]);
    expect(arcsOf(back.net)).toContainEqual(["Z", "T", "reset", "x"]);
    expect(lts(back.net)).toEqual(lts(n));
  });

  it("a place that only the rate names keeps its arc", () => {
    const n = coloured("colouredContinuous", [{ name: "P", colourSet: "I", marking: "all(I)" }, { name: "Q", colourSet: "E" }], [{ name: "T", rate: "P*Q" }], [["P", "T", "normal", "x"], ["Q", "T", "modifier", "c"]]);
    const { text } = andl(n);
    expect(text).toContain("    T\n      : [Q >= {0`c}]\n");
    expect(arcsOf(importAndl(text).net)).toContainEqual(["Q", "T", "modifier", "c"]);
  });

  it("subsets that no condition on variables describes name their colours", () => {
    const n = coloured("coloured", [{ name: "P", colourSet: "Some", marking: "all(Some)" }], [{ name: "T" }], [["P", "T", "normal", "all(Some)"]]);
    n.declarations.colourSets.push({ name: "Some", type: "subset", components: ["Pair"], predicate: "x = (a, 1) or x = (b, 3)" });
    const { text } = andl(n);
    expect(text).toContain("  Some = Pair[c = a & x = 1 | c = b & x = 3];");
    const colours = (m: Net) => compile(m).colourSets.get("Some");
    const back = importAndl(text).net;
    expect(colours(back)).toEqual(colours(n));
    expect(andl(back).text).toBe(text);
  });

  it("negative colours and capacities do not get lost in silence", () => {
    const n = coloured("coloured", [{ name: "P", colourSet: "Low", capacity: 2 }], [{ name: "T" }], [["T", "P", "normal", "-1"]]);
    n.declarations.colourSets.push({ name: "Low", type: "int", min: -2, max: 2 });
    const { text, warnings } = andl(n);
    expect(warnings).toEqual([
      "CANDL has no place capacities; they were dropped.",
      'Colours are never negative in CANDL: other tools may not read the colour set "Low", which starts at -2.',
    ]);
    const cn = compile(importAndl(text).net);
    expect(cn.colourSets.get("Low")).toEqual([-2, -1, 0, 1, 2]);
    expect(enabledBindings(cn, 0, initialMarking(cn)).bindings).toHaveLength(1);
  });

  it("still reads the files of older versions", () => {
    const { net: n, warnings } = importAndl(`colxpn [old]
{
constants:
  all:
    Phil first = ph1;
colorsets:
  Dot Dot = {dot};
  Enum Phil = {ph1,ph2,ph3};
  Int Small = {0..4};
  Prod Pair = PROD(Phil,Small);
  Int Odd = Small[x % 2 = 1];
  Prod Same = Pair[x = (ph1, 1) or x = (ph3, 2)];
  Enum Other = {ph1,ph2,ph3}; // alias of Phil
variables:
  Phil : p;
  Small : n;
colorfunctions:
  double dbl(int x) { 2 * x };
places:
  Phil think = all();
  Pair eat;
  Dot token = 1\`dot;
transitions:
  go
    : [p <> first & n < 3] & [token >= {1\`dot}]
    : [think - {p}] & [eat + {1\`(p, n)++1\`(succ(p), n)}] & [token = 0]
    ;
}
`);
    expect(warnings).toEqual([]);
    const cn = compile(n);
    expect(cn.problems.filter((p) => p.severity === "error")).toEqual([]);
    expect(cn.colourSets.get("Odd")).toEqual([1, 3]);
    expect(cn.colourSets.get("Same")).toEqual([["ph1", 1], ["ph3", 2]]);
    expect(n.declarations.colourSets.find((c) => c.name === "Other")).toEqual({ name: "Other", type: "alias", components: ["Phil"] });
    expect(n.places.map((p) => p.marking)).toEqual(["all(Phil)", "", "1"]);
    expect(n.transitions[0].guard).toBe("p <> first & n < 3");
    expect(arcsOf(n).at(-1)).toEqual(["token", "go", "reset", ""]);
  });
});
