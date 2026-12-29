// The computations of the bottom panel: simulation plots and the analysis of fault trees. They live
// outside the panel, so that a run goes on and its result stays while another tab is open, the token
// game is played or the panel is closed. Loading another model ends them.

import { create } from "zustand";
import { Net, isColoured, timeBase } from "@pns/core";
import { SolverName, Trace, simulateAsync } from "@pns/sim";
import { Background } from "./background";
import type { Output } from "./jobs";
import { problemsOf, toastWithNotes, useStore } from "./store";

// ---------- simulation plots ----------

export interface PlotSettings {
  end: number;
  points: number;
  runs: number;
  solver: SolverName;
  seed: string;
  show: "places" | "transitions" | "observers";
  colours: "aggregate" | "unfolded";
  logY: boolean;
}

interface PlotState {
  /** What was chosen; null as long as the defaults for the net class hold. */
  st: PlotSettings | null;
  trace: Trace | null;
  /** The net that `trace` belongs to. */
  netAtRun: Net | null;
  hidden: Set<string>;
  /** How far the current run is (0 to 1), or null. */
  progress: number | null;
  error: string | null;
}

const noPlot = (): PlotState => ({ st: null, trace: null, netAtRun: null, hidden: new Set(), progress: null, error: null });
export const usePlot = create<PlotState>(noPlot);
let plotting: AbortController | null = null;

export function plotSettings(net: Net, st: PlotSettings | null): PlotSettings {
  return st ?? { end: 100, points: 201, runs: timeBase(net.netClass) === "continuous" ? 1 : 20, solver: "rk45", seed: "", show: "places", colours: "aggregate", logY: false };
}

/** Remove coarse (subnet) nodes, which take no part in simulation. */
function flatNet(net: Net): Net {
  const coarse = new Set([...net.places, ...net.transitions].filter((n) => n.coarse).map((n) => n.id));
  if (!coarse.size) return net;
  return {
    ...net,
    places: net.places.filter((p) => !coarse.has(p.id)),
    transitions: net.transitions.filter((t) => !coarse.has(t.id)),
    arcs: net.arcs.filter((a) => !coarse.has(a.source) && !coarse.has(a.target)),
  };
}

export async function runPlot() {
  stopPlot();
  const { net } = useStore.getState();
  const errs = problemsOf(net).filter((p) => p.severity === "error");
  if (errs.length) return usePlot.setState({ error: `Fix ${errs.length} problem${errs.length > 1 ? "s" : ""} first: ${errs[0].message}` });
  const st = plotSettings(net, usePlot.getState().st);
  const abort = (plotting = new AbortController());
  usePlot.setState({ progress: 0, error: null });
  try {
    const trace = await simulateAsync(flatNet(net), {
      end: st.end,
      points: st.points,
      runs: timeBase(net.netClass) === "continuous" ? 1 : st.runs,
      solver: st.solver,
      seed: st.seed ? Number(st.seed) : undefined,
      signal: abort.signal,
      onProgress: (progress) => plotting === abort && usePlot.setState({ progress }),
      colouredOutput: isColoured(net.netClass) ? "both" : undefined,
    });
    if (plotting !== abort) return;
    usePlot.setState({ trace, netAtRun: net });
    if (trace.warnings.length) toastWithNotes("Simulated", "Remarks on the simulation", trace.warnings);
  } catch (e) {
    if (plotting === abort) usePlot.setState({ error: (e as Error).message });
  }
  if (plotting === abort) stopPlot();
}

export function stopPlot() {
  plotting?.abort();
  plotting = null;
  usePlot.setState({ progress: null });
}

// ---------- fault trees ----------

interface TreeState {
  /** The mission time as typed; null until then. */
  time: string | null;
  busy: boolean;
  result: Output<"faultTree"> | null;
  /** The net that `result` belongs to. */
  netAtRun: Net | null;
  error: string | null;
}

const noTree = (): TreeState => ({ time: null, busy: false, result: null, netAtRun: null, error: null });
export const useTree = create<TreeState>(noTree);
const background = new Background();

export const usesRates = (net: Net) => !!net.faultTree?.nodes.some((n) => n.failureRate);

/** Failure rates need a mission time: start with a sensible one rather than an error. */
export const missionTime = (net: Net, typed: string | null) => typed ?? (usesRates(net) ? "1000" : "");

export async function analyseTree() {
  stopTree();
  const { net } = useStore.getState();
  useStore.setState({ ftFailed: [] });
  const text = missionTime(net, useTree.getState().time).trim();
  const time = text ? Number(text) : undefined;
  if (time !== undefined && !(time >= 0 && time < Infinity)) return useTree.setState({ result: null, error: "Mission time must be a number of zero or more" });
  useTree.setState({ busy: true, error: null });
  try {
    const result = await background.ask("faultTree", { net, time });
    stopTree(); // there are no more questions about this tree
    useTree.setState({ result, netAtRun: net });
  } catch (e) {
    // Whoever stops a run also says what comes next.
    if ((e as Error).name !== "AbortError") useTree.setState({ result: null, error: (e as Error).message, busy: false });
  }
}

export function stopTree() {
  background.stop();
  useTree.setState({ busy: false });
}

useStore.subscribe((s, prev) => {
  if (s.opened === prev.opened) return;
  stopPlot();
  usePlot.setState(noPlot());
  stopTree();
  useTree.setState(noTree());
});
