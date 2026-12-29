// The computations that can take long, by name. A worker runs them (see background.ts), so that the
// page stays alive and "Stop" works at any moment. What goes in and what comes out is copied between
// the two, so neither may contain functions or objects with methods.

import type { Net } from "@pns/core";
import {
  AdviceQuery,
  CtlResult,
  DeadlockSemantics,
  FaultToleranceQuery,
  PTNet,
  PathQuery,
  SlicingAlgorithm,
  SlicingCriterion,
  TransitionSystem,
  analyseNet,
  buildTransitionSystem,
  changConcurrencySets,
  checkCtl,
  checkReachability,
  compareAdvicePaths,
  evolutionImpact,
  faultTolerance,
  findPaths,
  interleavingSystem,
  leeSlices,
  sliceNet,
  stubbornSystem,
  toPTNet,
  transitionSystemFromStepGraph,
} from "@pns/analysis";
import { checkEquivalence, concurrentReachabilityGraph } from "@pns/apn";
import { compileFaultTree, importanceMeasures, reliabilityCurve, topEventAnalysis } from "@pns/ft";
import { FrameworkOptions, runFramework } from "./framework";

/** How a state space is built: firing one transition at a time, or (ambient nets) by steps. */
export type CtlSemantics = "interleaving" | "steps" | "maximal" | "colourBlind";

/** Called now and then with the number of states found so far. */
export type Progress = (states: number) => void;

/** How large a state space is; when it was cut off at the limit, at least that large. */
export interface SpaceSize {
  states: number;
  complete: boolean;
}

const sizeOf = (ts: TransitionSystem): SpaceSize => ({ states: ts.markings.length, complete: ts.complete });

function viewOf(net: Net): PTNet {
  const pt = toPTNet(net);
  if (pt.errors.length) throw new Error(`The net has errors: ${pt.errors[0]}`);
  return pt;
}

/** A P/T view that can be copied: only the evaluation of marking-dependent weights is a function. */
function asData({ envAt: _, ...data }: PTNet): PTNet {
  return data;
}

interface SliceChoice {
  criterion: SlicingCriterion;
  algorithm: SlicingAlgorithm;
  /** The firing sequence that some algorithms need. */
  trace?: string[];
}

/** The state space of the last "explore", for the questions about it. */
let space: TransitionSystem | null = null;

function explored(): TransitionSystem {
  if (!space) throw new Error("The state space has to be built first");
  return space;
}

export const jobs = {
  analyse: ({ net, maxStates }: { net: Net; maxStates: number }) => analyseNet(net, { maxStates }),

  reachable: ({ net, target, maxStates }: { net: Net; target: Record<string, number>; maxStates: number }) => checkReachability(net, target, { maxStates }),

  /** Slice a net and, if asked, compare its state space with that of the slice, up to `compare` states each. */
  slice({ net, criterion, algorithm, trace, compare }: { net: Net; compare?: number } & SliceChoice) {
    const pt = viewOf(net);
    const slice = sliceNet(pt, criterion, { algorithm, trace });
    const spaces = (of: PTNet, visible: number[]) => ({
      all: sizeOf(interleavingSystem(of, { maxStates: compare })),
      stubborn: sizeOf(stubbornSystem(of, { maxStates: compare, visible })),
    });
    const visible = slice.criterion.places;
    return {
      slice: { ...slice, pt: asData(slice.pt) },
      full: compare ? spaces(pt, visible) : undefined,
      sliced: compare ? spaces(slice.pt, visible.map((p) => slice.placeMap[p]).filter((p) => p >= 0)) : undefined,
    };
  },

  /** Survey Sec. 8.3: does a change of the net touch the slice, so that the property needs checking again? */
  change({ before, after, criterion, algorithm, trace }: { before: Net; after: Net } & SliceChoice) {
    const { verdict, changes, relevant } = evolutionImpact(viewOf(before), viewOf(after), criterion, { algorithm, trace });
    return { verdict, changes, relevant };
  },

  /** Survey Algs 5 and 6: invariant slices (Lee et al.) or concurrency sets (Chang et al.). */
  divide({ net, kind }: { net: Net; kind: "lee" | "chang" }) {
    const pt = viewOf(net);
    return { parts: kind === "lee" ? leeSlices(pt) : changConcurrencySets(pt), places: pt.places, transitions: pt.transitions };
  },

  framework({ net, ...options }: { net: Net } & FrameworkOptions) {
    const r = runFramework(net, options);
    return { ...r, slice: { ...r.slice, pt: asData(r.slice.pt) } };
  },

  /** Build a state space for "check", "paths" and "advice", which then ask about it. */
  explore({ net, semantics, maxStates }: { net: Net; semantics: CtlSemantics; maxStates: number }, progress?: Progress): SpaceSize {
    space = null;
    space =
      semantics === "interleaving" || semantics === "colourBlind"
        ? buildTransitionSystem(net, { maxStates, projection: semantics === "colourBlind" ? "colourBlind" : "coloured" })
        : transitionSystemFromStepGraph(
            net,
            concurrentReachabilityGraph(net, { maximalOnly: semantics === "maximal", maxStates, maxEdges: maxStates * 40, maxStepsPerState: 2000, onProgress: progress }),
          );
    return sizeOf(space);
  },

  check({ formula, deadlocks }: { formula: string; deadlocks: DeadlockSemantics }): CtlResult {
    // The states that satisfy it are not shown, and there can be millions of them.
    return { ...checkCtl(explored(), formula, { deadlocks }), satisfyingStates: [] };
  },

  paths: (query: PathQuery) => findPaths(explored(), query),

  advice: (query: AdviceQuery) => compareAdvicePaths(explored(), query),

  faults: ({ net, ...query }: { net: Net } & FaultToleranceQuery) => faultTolerance(net, query),

  equivalence: ({ apn, tapn, maxStates }: { apn: Net; tapn?: Net; maxStates: number }) => checkEquivalence(apn, { tapn, maxStates, maxStepsPerState: 2000 }),

  /** The top event, the importance of the basic events and, for a mission time, the way there. */
  faultTree({ net, time }: { net: Net; time?: number }) {
    const tree = compileFaultTree(net);
    const rates = net.faultTree?.nodes.some((n) => n.failureRate);
    return {
      top: topEventAnalysis(tree, { time }),
      imp: importanceMeasures(tree, { time }),
      curve: time && rates ? reliabilityCurve(tree, { end: time, points: 101 }) : undefined,
    };
  },
};

/** Forget the state space of the last "explore". */
export function forget() {
  space = null;
}

type Jobs = typeof jobs;
export type Job = keyof Jobs;
export type Input<K extends Job> = Parameters<Jobs[K]>[0];
export type Output<K extends Job> = ReturnType<Jobs[K]>;

/** What the page asks the worker, and what it hears back. */
export interface Question {
  id: number;
  job: Job;
  input: unknown;
}
export type Answer = { id: number } & ({ progress: number } | { result: unknown } | { error: string });

/** Do a job and wrap up what came of it. */
export function answerTo({ id, job, input }: Question, progress?: Progress): Answer {
  try {
    return { id, result: (jobs[job] as (input: unknown, progress?: Progress) => unknown)(input, progress) };
  } catch (e) {
    return { id, error: (e as Error).message };
  }
}
