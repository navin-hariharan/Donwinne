// Plots and fault tree analyses run outside the panel that shows them.
import { beforeEach, describe, expect, it } from "vitest";
import { Net, emptyNet } from "@pns/core";
import { analyseTree, runPlot, stopPlot, stopTree, usePlot, useTree } from "../src/runs";
import { addPlace, loadNet, updateNet, useStore } from "../src/store";

/** Tokens leave P one by one. */
function decay(tokens: number): Net {
  const net = emptyNet("stochastic", "decay");
  net.places = [{ id: "p", name: "P", x: 0, y: 0, marking: String(tokens) }];
  net.transitions = [{ id: "t", name: "T", x: 0, y: 0, rate: "MassAction(0.1)" }];
  net.arcs = [{ id: "a", source: "p", target: "t", kind: "normal", inscription: "1" }];
  return net;
}

function tree(probability: string): Net {
  const net = emptyNet("faultTree", "tree");
  net.faultTree = {
    nodes: [
      { id: "T", name: "T", type: "top", x: 0, y: 0 },
      { id: "G", name: "G", type: "and", x: 0, y: 50 },
      { id: "A", name: "A", type: "basic", x: 0, y: 100, probability },
      { id: "B", name: "B", type: "basic", x: 50, y: 100, probability: "0.5" },
    ],
    edges: [
      { id: "e1", source: "G", target: "T" },
      { id: "e2", source: "A", target: "G" },
      { id: "e3", source: "B", target: "G" },
    ],
  };
  return net;
}

const settings = { end: 50, points: 11, runs: 3, solver: "rk45", seed: "7", show: "places", colours: "aggregate", logY: false } as const;
/** Many runs, for several seconds. */
const long = { ...settings, runs: 10_000 };

beforeEach(() => {
  useStore.setState({ mode: "edit", edition: "experimental" });
  loadNet(emptyNet("pt", ""), null);
});

describe("a simulation plot", () => {
  it("keeps its result until another model is opened", async () => {
    loadNet(decay(100), null);
    usePlot.setState({ st: { ...settings } });
    const run = runPlot();
    expect(usePlot.getState().progress).not.toBeNull();
    await run;
    const { trace, netAtRun, progress, error } = usePlot.getState();
    expect(trace!.series.find((s) => s.name === "P")!.values[0]).toBe(100);
    expect({ progress, error }).toEqual({ progress: null, error: null });
    expect(netAtRun).toBe(useStore.getState().net);
    addPlace(10, 10);
    expect(usePlot.getState().trace).toBe(trace);
    expect(usePlot.getState().netAtRun).not.toBe(useStore.getState().net); // shown as out of date
    loadNet(decay(5), null);
    expect(usePlot.getState()).toMatchObject({ st: null, trace: null });
  });

  it("stops at once, also when another model is opened", async () => {
    loadNet(decay(1000), null);
    usePlot.setState({ st: { ...long } });
    let run = runPlot();
    await new Promise((r) => setTimeout(r, 60));
    expect(usePlot.getState().progress).not.toBeNull();
    stopPlot();
    expect(usePlot.getState().progress).toBeNull();
    await run;
    expect(usePlot.getState()).toMatchObject({ trace: null, error: null });

    run = runPlot();
    loadNet(decay(5), null);
    await run;
    expect(usePlot.getState()).toMatchObject({ trace: null, error: null, progress: null });
  });

  it("gives way to a newer run", async () => {
    loadNet(decay(1000), null);
    usePlot.setState({ st: { ...long } });
    const first = runPlot();
    usePlot.setState({ st: { ...settings, points: 5 } });
    await Promise.all([first, runPlot()]);
    expect(usePlot.getState().trace!.times).toHaveLength(5);
    expect(usePlot.getState().progress).toBeNull();
  });

  it("says what is wrong with the net", async () => {
    const net = decay(5);
    net.transitions[0].rate = "k * P";
    loadNet(net, null);
    await runPlot();
    expect(usePlot.getState()).toMatchObject({ error: 'Rate of T: Unknown name "k"', progress: null });
    loadNet({ ...net, places: [{ ...net.places[0], marking: "five" }] }, null);
    expect(usePlot.getState().error).toBeNull();
    await runPlot();
    expect(usePlot.getState()).toMatchObject({ error: expect.stringMatching(/^Fix 1 problem first: .*five/), progress: null });
  });
});

describe("the analysis of a fault tree", () => {
  it("keeps its result until another model is opened", async () => {
    loadNet(tree("0.2"), null);
    const run = analyseTree();
    expect(useTree.getState().busy).toBe(true);
    await run;
    const { result, netAtRun, busy } = useTree.getState();
    expect(result!.top.probability).toBeCloseTo(0.1, 12);
    expect(result!.top.cutSetCount).toBe(1);
    expect(busy).toBe(false);
    updateNet({ name: "renamed" });
    expect(useTree.getState().result).toBe(result);
    expect(netAtRun).not.toBe(useStore.getState().net);
    loadNet(tree("0.4"), null);
    expect(useTree.getState()).toMatchObject({ result: null, netAtRun: null, time: null });
  });

  it("stops at once, and says what is wrong", async () => {
    loadNet(tree("0.2"), null);
    const run = analyseTree();
    stopTree();
    await run;
    expect(useTree.getState()).toMatchObject({ busy: false, result: null, error: null });
    useTree.setState({ time: "soon" });
    await analyseTree();
    expect(useTree.getState().error).toBe("Mission time must be a number of zero or more");
    loadNet(tree("1.5"), null);
    await analyseTree();
    expect(useTree.getState()).toMatchObject({ busy: false, result: null });
    expect(useTree.getState().error).toMatch(/A: the probability must lie between 0 and 1/);
  });
});
