// Ways found by the model checker, replayed in the token game.
import { beforeEach, describe, expect, it } from "vitest";
import { Net, compile, emptyNet, markingKey } from "@pns/core";
import { buildTransitionSystem, checkCtl, findPaths } from "@pns/analysis";
import { readNames, replayTrace } from "../src/ctl";
import { loadNet, useStore } from "../src/store";

const st = () => useStore.getState();

/** Two kinds of travellers go from home to town, by a road that is open to one of them or by another one. */
function travellers(): Net {
  const net = emptyNet("coloured", "travellers");
  net.declarations.colourSets.push({ name: "Who", type: "enum", values: ["ann", "bob"] }, { name: "Road", type: "int", min: 1, max: 3 }, { name: "Trip", type: "product", components: ["Who", "Road"] });
  net.declarations.variables.push({ name: "w", colourSet: "Who" }, { name: "r", colourSet: "Road" }, { name: "x", colourSet: "Trip" });
  net.places = [
    { id: "a", name: "Home", x: 0, y: 0, colourSet: "Who", marking: "1`ann ++ 1`bob" },
    { id: "m", name: "Way", x: 100, y: 0, colourSet: "Trip", marking: "" },
    { id: "b", name: "Town", x: 200, y: 0, colourSet: "Trip", marking: "" },
  ];
  net.transitions = [
    { id: "go", name: "go", x: 50, y: 0 },
    { id: "come", name: "come", x: 150, y: 0 },
  ];
  net.arcs = [
    { id: "1", source: "a", target: "go", kind: "normal", inscription: "w" },
    { id: "2", source: "go", target: "m", kind: "normal", inscription: "(w, r)" },
    { id: "3", source: "m", target: "come", kind: "normal", inscription: "x" },
    { id: "4", source: "come", target: "b", kind: "normal", inscription: "x" },
  ];
  return net;
}

beforeEach(() => useStore.setState({ edition: "experimental", toast: null }));

describe("replaying a way in the token game", () => {
  it("fires with the colours of the way", () => {
    const net = travellers();
    expect(compile(net).problems.filter((p) => p.severity === "error")).toEqual([]);
    loadNet(net, null);
    const ts = buildTransitionSystem(net, { maxStates: 1000 });
    const goals = ["Town[ann,2] & Town[bob,3]", "Town[bob,1] & Way[ann,3]", "Town[ann,1]"];
    for (const goal of goals) {
      const { trace } = checkCtl(ts, `EF(${goal})`, { trace: true });
      expect(trace!.steps.length, goal).toBeGreaterThan(1);
      expect(replayTrace(trace!.steps), goal).toBe(true);
      const last = st().sim[st().simIndex].marking;
      const want = goal.split(" & ").map((g) => /(\w+)\[(\w+),(\d)\]/.exec(g)!);
      const slot = new Map(compile(net).places.map((p) => [p.name, p.slot]));
      for (const [, place, who, road] of want) expect(last[slot.get(place)!].toString(), goal).toContain(`(${who},${road})`);
    }
  });

  it("does not put another firing in the place of one that is not possible", () => {
    const net = travellers();
    loadNet(net, null);
    const steps = findPaths(buildTransitionSystem(net, { maxStates: 1000 }), { target: "Town[bob,1]", mode: "shortest" }).paths[0].steps;
    // The same way, but bob is no longer there.
    loadNet({ ...net, places: net.places.map((p) => (p.id === "a" ? { ...p, marking: "2`ann" } : p)) }, null);
    expect(replayTrace(steps)).toBe(false);
    expect(st().sim).toHaveLength(1);
    expect(st().toast).toMatchObject({ kind: "error" });
    // Without its colours it could be anybody's.
    loadNet(net, null);
    expect(replayTrace(steps.map((s) => ({ ...s, transitions: s.transitions.map((t) => ({ ...t, colour: undefined })) })))).toBe(false);
  });

  it("is not offered where times decide which ways there are", () => {
    const net = emptyNet("timed");
    net.places = [{ id: "p", name: "P", x: 0, y: 0, marking: "1" }];
    net.transitions = ["1", "5"].map((t) => ({ id: `t${t}`, name: `t${t}`, x: 0, y: 0, interval: [t, t] as [string, string] }));
    net.arcs = net.transitions.map((t) => ({ id: `a${t.id}`, source: "p", target: t.id, kind: "normal" as const, inscription: "" }));
    loadNet(net, null);
    // t5 can never fire: t1 must have fired long before.
    const { trace } = checkCtl(buildTransitionSystem({ ...net, netClass: "pt" }), "EF(!P)", { trace: true });
    expect(replayTrace(trace!.steps)).toBe(false);
    expect(st().mode).toBe("edit");
    expect(st().toast?.text).toMatch(/firing intervals/);
  });

  it("matches the marking of the state it leads to", () => {
    const net = travellers();
    loadNet(net, null);
    const { paths } = findPaths(buildTransitionSystem(net, { maxStates: 1000 }), { target: "!Home & !Way", mode: "all", limit: 20 });
    const ends = new Set(paths.map((p) => (replayTrace(p.steps), markingKey(st().sim[st().simIndex].marking))));
    expect(paths.length).toBeGreaterThan(5);
    expect(ends.size).toBeGreaterThan(5);
  });
});

describe("names in a list", () => {
  const known = ["p1", "p2", "q[1,a]", "t<x=1, y=a>", "a b", "a"];
  it("may contain commas and blanks themselves", () => {
    expect(readNames("p1, p2;q[1,a]  t<x=1, y=a>", known)).toEqual(["p1", "p2", "q[1,a]", "t<x=1, y=a>"]);
    expect(readNames("a b a", known)).toEqual(["a b", "a"]);
    // Written a little differently, and names that are not known, which the caller reports.
    expect(readNames("q[1, a] t<x=1,y=a> r[2,b], p3", known)).toEqual(["q[1,a]", "t<x=1, y=a>", "r[2,b]", "p3"]);
    expect(readNames(" ,; ", known)).toEqual([]);
  });
});
