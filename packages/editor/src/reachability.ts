// The reachability graph of a net, explored state by state from the initial marking.

import { CompiledNet, Marking, enabledBindings, fire, initialMarking, markingKey, showBinding } from "@pns/core";

export interface ReachabilityEdge {
  from: number;
  to: number;
  label: string;
  /** The transition that fires. */
  t: string;
}

export interface ReachabilityGraph {
  states: Marking[];
  /** Ordered by the state they leave. */
  edges: ReachabilityEdge[];
  /** Where the edges of each explored state start in `edges`; one more entry marks the end. */
  first: number[];
  /** The edge by which each state was found; null for the initial marking. */
  foundBy: (number | null)[];
  dead: Set<number>;
  /** Most tokens seen in one place. */
  bound: number;
  /** Every reachable state was found and explored. */
  complete: boolean;
  error?: string;
}

/** More edges than this take too much memory to be of use. */
const MOST_EDGES = 1_000_000;
/** The page is given back to the browser this often, in milliseconds. */
const SLICE = 40;

/** Explore up to `limit` states. Stops early, with what was found so far, when `signal` is aborted. */
export async function exploreStates(cn: CompiledNet, limit: number, signal?: AbortSignal): Promise<ReachabilityGraph> {
  const M0 = initialMarking(cn);
  const index = new Map([[markingKey(M0), 0]]);
  const rg: ReachabilityGraph = { states: [M0], edges: [], first: [0], foundBy: [null], dead: new Set(), bound: 0, complete: true };
  const { states, edges, first, foundBy, dead } = rg;
  let rest = Date.now() + SLICE;
  for (let i = 0; i < states.length; i++) {
    if (Date.now() > rest) {
      await new Promise((resolve) => setTimeout(resolve));
      rest = Date.now() + SLICE;
    }
    if (signal?.aborted || edges.length > MOST_EDGES) {
      rg.complete = false;
      break;
    }
    const M = states[i];
    for (const m of M) rg.bound = Math.max(rg.bound, m.size);
    let any = false;
    for (const t of cn.transitions) {
      const { bindings, error } = enabledBindings(cn, t.index, M);
      if (error) return { ...rg, complete: false, error: `${t.name}: ${error}` };
      for (const b of bindings) {
        any = true;
        const N = fire(cn, t.index, b, M);
        const key = markingKey(N);
        let to = index.get(key);
        if (to === undefined) {
          if (states.length >= limit) {
            rg.complete = false;
            continue;
          }
          to = states.length;
          index.set(key, to);
          states.push(N);
          foundBy.push(edges.length);
        }
        edges.push({ from: i, to, label: `${t.name}${showBinding(b) ? ` ${showBinding(b)}` : ""}`, t: t.id });
      }
    }
    if (!any) dead.add(i);
    first.push(edges.length);
  }
  return rg;
}

/** The edges that leave a state. */
export function edgesFrom(rg: ReachabilityGraph, state: number): ReachabilityEdge[] {
  return rg.edges.slice(rg.first[state] ?? rg.edges.length, rg.first[state + 1] ?? rg.edges.length);
}

/** The edges on the way from the initial marking to a state. */
export function wayTo(rg: ReachabilityGraph, state: number): ReachabilityEdge[] {
  const way: ReachabilityEdge[] = [];
  for (let by = rg.foundBy[state]; by !== null; by = rg.foundBy[rg.edges[by].from]) way.push(rg.edges[by]);
  return way.reverse();
}
