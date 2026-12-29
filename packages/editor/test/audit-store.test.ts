import { describe, expect, it } from "vitest";
import { ArcKind, Net, NetClass, compile, emptyNet, initialMarking } from "@pns/core";
import {
  addArc,
  addNote,
  addPlace,
  addTransition,
  adjustTokens,
  adoptMarking,
  advanceTime,
  copySelection,
  enterPage,
  fireTransition,
  groupIntoSubnet,
  loadNet,
  paste,
  reconnectArc,
  setNetClass,
  setTool,
  simGoto,
  startSimulation,
  stepNumber,
  stopSimulation,
  ungroupSubnet,
  updatePlace,
  updatePlaces,
  updateTransition,
  useStore,
} from "../src/store";
import { autoLayout } from "../src/layout";
import { stepRandom } from "../src/simulation";

const st = () => useStore.getState();

describe("store audit", () => {
  it("adds the Dot colour set when switching to a coloured class even if other colour sets exist", () => {
    const net = emptyNet("pt");
    net.declarations = { ...net.declarations, colourSets: [{ name: "Colour", type: "enum", values: ["red", "blue"] }] };
    loadNet(net, null);
    addPlace(0, 0, { marking: "2" });
    setNetClass("coloured");
    const n = st().net;
    expect(n.netClass).toBe("coloured");
    expect(n.declarations.colourSets.some((c) => c.name === "Dot")).toBe(true);
    expect(compile(n).problems.filter((p) => p.severity === "error")).toEqual([]);
  });

  it("keeps the timed token game timed after Keep this marking", () => {
    loadNet(emptyNet("timed"), null);
    const p = addPlace(0, 0, { marking: "1" });
    const t = addTransition(100, 0);
    const q = addPlace(200, 0);
    updateTransition(t, { interval: ["2", "5"] });
    addArc(p, t);
    addArc(t, q);
    startSimulation();
    advanceTime(2);
    adoptMarking();
    const step = st().sim[st().simIndex];
    expect(step.timed).toBeDefined();
    expect(step.timed!.time).toBe(0);
    // The transition must wait its earliest firing time again: firing at once is refused.
    fireTransition(t, {});
    expect(st().sim).toHaveLength(1);
    stopSimulation();
  });

  it("copies a subnet together with its contents", () => {
    loadNet(emptyNet("pt"), null);
    const p0 = addPlace(0, 0, { marking: "1" });
    const t0 = addTransition(100, 0);
    const p1 = addPlace(200, 0);
    addArc(p0, t0);
    addArc(t0, p1);
    useStore.setState({ selection: [t0, p1] });
    groupIntoSubnet("transition");
    const coarse = st().net.transitions.find((t) => t.coarse)!;
    useStore.setState({ selection: [coarse.id] });
    expect(copySelection()).toBe(true);
    paste(40, null);
    const net = st().net;
    const coarses = net.transitions.filter((t) => t.coarse);
    expect(coarses).toHaveLength(2);
    const copy = coarses.find((c) => c.id !== coarse.id)!;
    const inside = [...net.places, ...net.transitions].filter((n) => n.parent === copy.id);
    expect(inside.map((n) => n.name).sort()).toEqual(["P1_2", "T0_2"]);
    // The arc inside the subnet is copied too.
    const ids = new Set(inside.map((n) => n.id));
    expect(net.arcs.filter((a) => ids.has(a.source) && ids.has(a.target))).toHaveLength(1);
    // The pasted subnet's contents stay inside it, not on the page it was pasted to.
    expect(net.places.filter((p) => !p.parent).map((p) => p.name)).toEqual(["P0"]);
  });

  it("does not draw arc kinds the class forbids (stale arc kind, APN)", () => {
    useStore.setState({ edition: "experimental" });
    loadNet(emptyNet("xpt"), null);
    useStore.setState({ arcKind: "reset" });
    loadNet(emptyNet("apn"), null);
    const p = addPlace(0, 0);
    const t = addTransition(100, 0);
    expect(addArc(p, t)).toBeNull();
    expect(st().net.arcs.map((a) => a.kind)).toEqual(["normal"]);
    expect(addArc(p, t, [], "read")).toMatch(/not allowed|can't|cannot/i);
    expect(st().net.arcs).toHaveLength(1);
    expect(st().net.netClass).toBe("apn");
  });

  it("does not paste Petri net nodes into a fault tree", () => {
    loadNet(emptyNet("pt"), null);
    const p = addPlace(0, 0);
    useStore.setState({ selection: [p] });
    copySelection();
    loadNet(emptyNet("faultTree"), null);
    paste(40, null);
    expect(st().net.places).toHaveLength(0);
  });

  it("restarts the trail at the branch point when firing from an earlier step", () => {
    loadNet(emptyNet("pt"), null);
    const p = addPlace(0, 0, { marking: "5" });
    const t = addTransition(100, 0);
    addArc(p, t);
    startSimulation();
    fireTransition(t, {});
    fireTransition(t, {});
    fireTransition(t, {});
    useStore.setState({ trailFrom: 3 });
    simGoto(1);
    fireTransition(t, {});
    expect(st().simIndex).toBe(2);
    expect(st().trailFrom).toBeLessThanOrEqual(1);
    stopSimulation();
  });

  it("leaves a subnet page that was ungrouped", () => {
    loadNet(emptyNet("pt"), null);
    const p = addPlace(0, 0);
    useStore.setState({ selection: [p] });
    groupIntoSubnet("place");
    const coarse = st().net.places.find((x) => x.coarse)!;
    enterPage(coarse.id);
    ungroupSubnet(coarse.id);
    expect(st().page).toBeNull();
    updatePlace(p, { marking: "1" });
  });

  it("shares the marking of logical places whichever copy is edited", () => {
    loadNet(emptyNet("pt"), null);
    const a = addPlace(0, 0, { name: "Buf", logical: true, marking: "1" });
    const b = addPlace(100, 0, { name: "Buf", logical: true, marking: "1" });
    const tokens = () => {
      const cn = compile(st().net);
      return initialMarking(cn)[cn.places.find((p) => p.id === a)!.slot].size;
    };
    updatePlace(b, { marking: "3" });
    expect(tokens()).toBe(3);
    expect(st().net.places.find((p) => p.id === a)!.marking).toBe("3");
    adjustTokens(b, 1);
    expect(tokens()).toBe(4);
    updatePlaces([b], { capacity: 9 });
    expect(st().net.places.find((p) => p.id === a)!.capacity).toBe(9);
    // A place that joins the group takes the group's marking instead of changing it.
    const c = addPlace(200, 0, { name: "Buf", marking: "7" });
    updatePlace(c, { logical: true });
    expect(st().net.places.find((p) => p.id === c)!.marking).toBe("4");
    expect(tokens()).toBe(4);
  });
});

describe("copies between nets of different classes", () => {
  /** A place P with an arc of each kind to T, and an arc from T to Q. */
  function sample(netClass: NetClass, kinds: ArcKind[]): Net {
    const net = emptyNet(netClass);
    net.places = [
      { id: "p", name: "P", x: 0, y: 0, marking: "2" },
      { id: "q", name: "Q", x: 200, y: 0, marking: "" },
    ];
    net.transitions = [{ id: "t", name: "T", x: 100, y: 0 }];
    net.arcs = kinds.map((kind) => ({ id: `p-${kind}`, source: "p", target: "t", kind, inscription: "1" }));
    net.arcs.push({ id: "t-q", source: "t", target: "q", kind: "normal", inscription: "1" });
    return net;
  }
  /** Copy everything of one net into an empty one. */
  function copyInto(from: Net, netClass: NetClass): Net {
    useStore.setState({ edition: "experimental" });
    loadNet(from, null);
    useStore.setState({ selection: ["p", "q", "t"], toast: null });
    copySelection();
    loadNet(emptyNet(netClass), null);
    paste(40, null);
    return st().net;
  }
  const mistakes = (net: Net) => compile(net).problems.filter((p) => p.severity === "error");

  it("turn a P/T net into an extended one for the arcs it does not have", () => {
    const net = copyInto(sample("xpt", ["read", "inhibitor"]), "pt");
    expect(net.netClass).toBe("xpt");
    expect(net.arcs.map((a) => a.kind)).toEqual(["read", "inhibitor", "normal"]);
    expect(st().toast?.text).toMatch(/extended net/);
    expect(copyInto(sample("xpt", ["normal"]), "pt").netClass).toBe("pt");
  });

  it("leave out arcs that the class does not have, and say so", () => {
    const net = copyInto(sample("xpt", ["normal", "reset", "read", "inhibitor"]), "apn");
    expect(net.netClass).toBe("apn");
    expect(net.arcs.map((a) => a.kind)).toEqual(["normal", "inhibitor", "normal"]);
    expect(st().toast).toMatchObject({ kind: "error" });
    expect(st().toast!.text).toMatch(/without 2 arcs .*\(reset, read\)/);
    copyInto(sample("stochastic", ["normal", "modifier"]), "timed");
    expect(st().toast!.text).toMatch(/without one arc .*\(modifier\)/);
  });

  it("get the kinds, times and colour sets that the class needs", () => {
    const continuous = sample("continuous", ["normal"]);
    for (const p of continuous.places) p.continuous = true;
    continuous.transitions[0] = { ...continuous.transitions[0], kind: "continuous", rate: "MassAction(2)" };
    const plain = copyInto(continuous, "pt");
    expect(plain.places.map((p) => p.continuous)).toEqual([undefined, undefined]);
    expect(plain.transitions[0].kind).toBeUndefined();
    expect(copyInto(continuous, "stochastic").transitions[0]).toMatchObject({ kind: "stochastic", rate: "MassAction(2)" });
    expect(copyInto(continuous, "hybrid").transitions[0].kind).toBe("continuous");
    expect(copyInto(sample("pt", ["normal"]), "continuous").transitions[0]).toMatchObject({ kind: "continuous", rate: "MassAction(1)" });
    expect(copyInto(sample("pt", ["normal"]), "timed").transitions[0].interval).toEqual(["0", "inf"]);
    const coloured = copyInto(sample("pt", ["normal"]), "coloured");
    expect(coloured.places.map((p) => p.colourSet)).toEqual(["Dot", "Dot"]);
    expect(mistakes(coloured)).toEqual([]);
    const back = sample("coloured", ["normal"]);
    back.declarations.colourSets.push({ name: "C", type: "enum", values: ["a", "b"] });
    back.declarations.variables.push({ name: "x", colourSet: "C" });
    back.places = back.places.map((p) => ({ ...p, colourSet: "C", marking: "2`a" }));
    back.arcs = back.arcs.map((a) => ({ ...a, inscription: "x" }));
    back.transitions[0].guard = "x = a";
    const uncoloured = copyInto(back, "pt");
    expect(mistakes(uncoloured)).toEqual([]);
    expect(uncoloured.transitions[0].guard).toBeUndefined();
  });

  it("can be pasted again and again, each time as the net needs them", () => {
    copyInto(sample("xpt", ["read"]), "apn");
    paste(80, null);
    expect(st().net.arcs.map((a) => a.kind)).toEqual(["normal", "normal"]);
    loadNet(emptyNet("pt"), null);
    paste(40, null);
    expect(st().net.arcs.map((a) => a.kind)).toEqual(["read", "normal"]);
  });

  it("changing the class of a net leaves no continuous places behind", () => {
    loadNet(sample("pt", ["normal"]), null);
    setNetClass("continuous");
    expect(st().net.places.every((p) => p.continuous)).toBe(true);
    setNetClass("hybrid");
    expect(st().net.places.every((p) => p.continuous)).toBe(true);
    setNetClass("stochastic");
    expect(st().net.places.some((p) => p.continuous)).toBe(false);
  });
});

describe("commands that cannot do anything", () => {
  it("do not claim that they did", async () => {
    useStore.setState({ edition: "production" });
    const net = emptyNet("fuzzyStochastic");
    net.places = [0, 1, 2].map((i) => ({ id: `p${i}`, name: `P${i}`, x: 50 * i, y: 0, marking: "" }));
    loadNet(net, null);
    useStore.setState({ selection: ["p0", "p1"] });
    groupIntoSubnet("place");
    expect(st().selection).toEqual(["p0", "p1"]);
    expect(st().toast?.text).toMatch(/read-only/);
    addNote(0, 0);
    expect(st().inlineEdit).toBeNull();
    useStore.setState({ toast: null });
    await autoLayout();
    expect(st().toast?.text ?? "").not.toMatch(/applied/);
    expect(st().net).toBe(net);
  });

  it("a tool of another kind of model is put down", () => {
    useStore.setState({ edition: "experimental" });
    loadNet(emptyNet("faultTree"), null);
    setTool("ft:and");
    loadNet(emptyNet("pt"), null);
    expect(st().tool).toBe("select");
  });

  it("names arcs in good English", () => {
    loadNet(emptyNet("xpt"), null);
    const p = addPlace(0, 0);
    const t = addTransition(100, 0);
    const u = addTransition(200, 0);
    addArc(p, t, [], "inhibitor");
    const arc = st().net.arcs[0].id;
    expect(reconnectArc(arc, "source", u)).toBe("Arcs must join a place and a transition");
    expect(addArc(t, p, [], "equal")).toBe("An equal arc must go from a place to a transition");
  });
});

describe("a new reset arc in a coloured net", () => {
  it("empties the whole place until it is given colours", () => {
    useStore.setState({ edition: "experimental" });
    const net = emptyNet("coloured");
    net.declarations.colourSets.push({ name: "C", type: "enum", values: ["a", "b"] });
    net.declarations.variables.push({ name: "x", colourSet: "C" });
    loadNet(net, null);
    const p = addPlace(0, 0);
    updatePlace(p, { colourSet: "C" });
    const t = addTransition(100, 0);
    addArc(p, t, [], "reset");
    addArc(p, t, [], "read");
    expect(st().net.arcs.map((a) => a.inscription)).toEqual(["", "x"]);
    // Drawing an arc again opens its inscription, where it has one.
    addArc(p, t, [], "reset");
    expect(st().inlineEdit).toEqual({ id: st().net.arcs[0].id, field: "inscription" });
    loadNet(emptyNet("xpt"), null);
    const q = addPlace(0, 0);
    const u = addTransition(100, 0);
    addArc(q, u, [], "reset");
    addArc(q, u, [], "reset");
    expect(st().net.arcs).toHaveLength(1);
    expect(st().inlineEdit).toBeNull();
  });
});

describe("a long token game", () => {
  it("keeps the initial marking and the latest steps", () => {
    loadNet(emptyNet("pt"), null);
    const p = addPlace(0, 0);
    const t = addTransition(100, 0);
    addArc(t, p);
    startSimulation();
    const start = st().sim[0];
    const steps = Array.from({ length: 19_999 }, (_, i) => ({ ...start, label: `step ${i + 1}` }));
    useStore.setState({ sim: [start, ...steps], simIndex: 19_999, trailFrom: 15_000 });
    fireTransition(t, {});
    expect(st().sim).toHaveLength(10_001);
    expect(st().sim[0]).toBe(start);
    expect(st().sim[1].label).toBe("step 10001");
    expect(stepNumber(st().sim, st().simIndex)).toBe(20_000);
    expect(st().sim[st().trailFrom].label).toBe("step 15000");
    fireTransition(t, {});
    expect(stepNumber(st().sim, st().simIndex)).toBe(20_001);
    simGoto(0);
    fireTransition(t, {});
    expect(st().sim).toHaveLength(2);
    expect(stepNumber(st().sim, 1)).toBe(1);
    stopSimulation();
  });

  it("stops at a mistake instead of reporting it again and again", () => {
    for (const [arc, inscription] of [["out", "1 / Q"], ["in", "1 / Q"]]) {
      loadNet(emptyNet("xpt"), null);
      const p = addPlace(0, 0, { name: "P", marking: "3" });
      const t = addTransition(100, 0, { name: "T" });
      const q = addPlace(200, 0, { name: "Q" });
      addArc(p, t);
      addArc(t, q);
      const id = st().net.arcs[arc === "in" ? 0 : 1].id;
      useStore.setState({ net: { ...st().net, arcs: st().net.arcs.map((a) => (a.id === id ? { ...a, inscription } : a)) } });
      startSimulation();
      useStore.setState({ running: true, toast: null });
      expect(stepRandom(), arc).toBe(false);
      expect(st().toast?.kind, arc).toBe("error");
      expect(st().toast?.text, arc).toMatch(/zero/);
      stopSimulation();
    }
  });
});
