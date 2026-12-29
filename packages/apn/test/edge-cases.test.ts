// Cases at the edges of the ambient nets: declarations that two composed nets share, markings
// written by hand, and nets with more places than a function call takes arguments.
import { describe, expect, it } from "vitest";
import { Declarations, Net } from "@pns/core";
import { basicStepNet, oneStepNet, rootNet } from "../src/blocks";
import { backwardCompose, checkBackwardComposition, checkForwardComposition, forwardCompose, parallelCompose } from "../src/compose";
import { isKBounded, isStructurallyBounded } from "../src/model-properties";
import { ambientInitialMarking, markingFrom, markingPairs, markingRecord } from "../src/semantics";

const declaring = (net: Net, more: Partial<Declarations>): Net => ({ ...net, declarations: { ...net.declarations, ...more } });
const root = (more: Partial<Declarations> = {}) => declaring(rootNet({ place: "p1", control: "c1", users: ["b", "w"] }), more);
const step = (more: Partial<Declarations> = {}, n = 2) =>
  declaring(basicStepNet({ start: `s${n}`, finish: `p${n}`, step: `t${n}`, decisions: [{ users: ["b"], database: `d${n}`, response: `r${n}`, emptying: `em${n}`, retrieve: `re${n}` }] }), more);

describe("declarations of composed nets", () => {
  const first = { functions: [{ name: "next", params: ["u"], body: "succ(u)" }] };

  it("refuses functions of one name that say different things", () => {
    for (const other of [
      { functions: [{ name: "next", params: ["u"], body: "pred(u)" }] },
      { functions: [{ name: "next", params: ["u", "v"], body: "succ(u)" }] },
    ]) {
      expect(checkForwardComposition(root(first), "p1", step(other))).toEqual({ ok: false, reason: "Function next is declared differently in the two nets" });
      expect(() => forwardCompose(root(first), "p1", step(other))).toThrow("Function next is declared differently");
      expect(() => parallelCompose(root(first), step(other))).toThrow("Function next is declared differently");
    }
  });

  it("joins functions and constants that only differ in how they are written", () => {
    const a = { ...first, constants: [{ name: "K", value: "2*3" }] };
    const b = { functions: [{ name: "next", params: ["u"], body: " succ( u )" }, { name: "stay", params: ["u"], body: "u" }], constants: [{ name: "K", value: " 2 * 3" }] };
    const net = forwardCompose(root(a), "p1", step(b));
    expect(net.declarations.functions!.map((f) => f.name)).toEqual(["next", "stay"]);
    expect(net.declarations.constants).toEqual(a.constants);
  });

  it("refuses a name that is a variable in one net and a constant in the other", () => {
    const constant = { constants: [{ name: "u", value: "1" }] };
    const variable = { variables: [{ name: "x", colourSet: "BW" }, { name: "u", colourSet: "BW" }] };
    const reason = "u is a constant in one net and a variable in the other";
    expect(checkForwardComposition(root(constant), "p1", step(variable)).reason).toBe(reason);
    expect(checkForwardComposition(root(variable), "p1", step(constant)).reason).toBe(reason);
    expect(() => parallelCompose(root(variable), step(constant))).toThrow(reason);
  });

  it("refuses a colour that is the name of something else in the other net", () => {
    const net = root({ constants: [{ name: "b", value: "1" }], colourSets: [{ name: "Users", type: "enum", values: ["c", "d"] }] });
    expect(() => parallelCompose(net, step())).toThrow("b is a colour in one net and a constant in the other");
  });

  it("keeps the observers of both nets", () => {
    const a = root({ observers: [{ name: "inside", kind: "place", expression: "p1" }] });
    const b = step({ observers: [{ name: "inside", kind: "place", expression: " p1" }, { name: "after", kind: "place", expression: "p2" }] });
    expect(forwardCompose(a, "p1", b).declarations.observers!.map((o) => o.name)).toEqual(["inside", "after"]);
    expect(parallelCompose(root(), b).declarations.observers).toHaveLength(2);
    const other = step({ observers: [{ name: "inside", kind: "place", expression: "p2" }] });
    expect(() => forwardCompose(a, "p1", other)).toThrow("Observer inside is declared differently in the two nets");
    // Nothing is added to nets that have none.
    expect(forwardCompose(root(), "p1", step()).declarations).not.toHaveProperty("observers");
  });

  it("does not fuse logical places of the two nets that happen to share a name", () => {
    const logical = (net: Net, name: string): Net => ({ ...net, places: net.places.map((p) => (p.name === name ? { ...p, name: "store", logical: true } : p)) });
    const a = logical(forwardCompose(root(), "p1", step()), "d2");
    const b = logical(step({}, 3), "d3");
    const reason = "Both nets have a logical place called store, and logical places of one name are one place; rename one of them";
    expect(checkForwardComposition(a, "p2", b).reason).toBe(reason);
    expect(() => parallelCompose(a, b)).toThrow(reason);
    const back = logical(oneStepNet({ start: "s4", finish: "f4", step: "t4", decisions: [{ users: ["w"], database: "d4" }] }), "d4");
    expect(checkBackwardComposition(a, "p2", "p1", back).reason).toBe(reason);
    expect(() => backwardCompose(a, "p2", "p1", back)).toThrow(reason);
    // The places that are glued disappear, whatever they are called.
    expect(checkForwardComposition(a, "p2", logical(step({}, 3), "s3")).ok).toBe(true);
  });
});

describe("markings written by hand", () => {
  const net = forwardCompose(root(), "p1", step());

  it("reads pairs and multisets", () => {
    const M = markingFrom(net, ["(p1,b)", "(p1, w)", "(d2,b)"]);
    expect(markingPairs(net, M)).toEqual(["(d2,b)", "(p1,b)", "(p1,w)"]);
    expect(markingPairs(net, markingFrom(net, markingRecord(net, M)))).toEqual(markingPairs(net, M));
    expect(markingPairs(net, ambientInitialMarking(net))).toEqual(["(d2,b)", "(p1,b)", "(p1,w)"]);
  });

  it("refuses parts of a token and colours that the place cannot hold", () => {
    expect(() => markingFrom(net, { p1: "0.5`b" })).toThrow("whole number");
    expect(() => markingFrom(net, ["(p1,0.5`b)"])).toThrow("whole number");
    expect(() => markingFrom(net, { p1: "7" })).toThrow("7 is not in colour set BW");
    expect(() => markingFrom(net, ["(p1,7)"])).toThrow("7 is not in colour set BW");
    expect(() => markingFrom(net, { nowhere: "b" })).toThrow("No place named nowhere");
  });
});

describe("large ambient nets", () => {
  it("finds the bounds of more places than a function call takes arguments", () => {
    const small = root();
    const many = Array.from({ length: 150_000 }, (_, i) => ({ id: `q${i}`, name: `q${i}`, x: 0, y: 0, marking: "", colourSet: "BW", capacity: 1 }));
    const net: Net = { ...small, places: [...small.places, ...many] };
    expect(isStructurallyBounded(net).ok).toBe(true);
    expect(isKBounded(net, 1).ok).toBe(true);
  }, 20_000);
});
