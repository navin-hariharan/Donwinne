// Search for the bindings of a transition's variables that its guard admits.
//
// The variables are assigned one after the other. As soon as the values chosen so far make the guard
// false, whatever the remaining variables are, the search moves on to the next value. A guard such
// as neighbour(x, y, a, b) on a grid of 60 x 60 cells is met by 14,160 of 13 million bindings; this
// way less than a million cases are looked at.

import { EvalEnv, Expr, UserFunction, Value, bool, evaluate, identifiers, inlineFunctions } from "./expr";

/** A part of a guard with the number of variables that must have a value before it can be decided. */
type Test =
  | { k: "and" | "or"; l: Test; r: Test }
  | { k: "not"; e: Test }
  | { k: "leaf"; e: Expr; needs: number };

/** For each variable the parts of the guard that its value may decide. */
export type GuardPlan = Test[][];

/** Prepare a guard for {@link searchBindings}; `names` are the variables in the order of the search. */
export function guardPlan(guard: Expr | null, names: string[], functions: ReadonlyMap<string, UserFunction>): GuardPlan {
  const plan: GuardPlan = names.map(() => []);
  if (!guard) return plan;
  let e = guard;
  try {
    e = inlineFunctions(guard, functions);
  } catch {
    // Too long when written out: a call is decided once all its arguments are known.
  }
  const place = new Map(names.map((n, i) => [n, i]));
  const add = (part: Expr) => {
    if (part.k === "bin" && part.op === "and") {
      add(part.l);
      add(part.r);
      return;
    }
    const test = prepare(part, place);
    for (const n of identifiers(part)) {
      const i = place.get(n);
      if (i !== undefined) plan[i].push(test);
    }
  };
  add(e);
  return plan;
}

function prepare(e: Expr, place: ReadonlyMap<string, number>): Test {
  if (e.k === "bin" && (e.op === "and" || e.op === "or")) return { k: e.op, l: prepare(e.l, place), r: prepare(e.r, place) };
  if (e.k === "un" && e.op !== "-") return { k: "not", e: prepare(e.e, place) };
  let needs = 0;
  for (const n of identifiers(e)) needs = Math.max(needs, (place.get(n) ?? -1) + 1);
  return { k: "leaf", e, needs };
}

/** The truth of a test when the first `known` variables have a value; undefined if it is still open. */
function decide(t: Test, known: number, env: EvalEnv): boolean | undefined {
  switch (t.k) {
    case "leaf":
      if (t.needs > known) return undefined;
      try {
        return bool(evaluate(t.e, env));
      } catch {
        // Left open: whoever checks the complete binding reports the error.
        return undefined;
      }
    case "not": {
      const v = decide(t.e, known, env);
      return v === undefined ? undefined : !v;
    }
    case "and": {
      const l = decide(t.l, known, env);
      if (l === false) return false;
      const r = decide(t.r, known, env);
      return r === false ? false : l === undefined ? undefined : r;
    }
    case "or": {
      const l = decide(t.l, known, env);
      if (l === true) return true;
      const r = decide(t.r, known, env);
      return r === true ? true : l === undefined ? undefined : r;
    }
  }
}

/**
 * The bindings of `vars` that the guard behind `plan` does not rule out, in the order of the values
 * (the last variable changes fastest). `env` makes the environment for a binding; the binding it
 * gets is filled in during the search. Each value tried takes one off `budget.checks`; the search
 * ends early, with `budget.checks` below zero, when nothing is left.
 */
export function* searchBindings(
  plan: GuardPlan,
  vars: { name: string; values: Value[] }[],
  env: (b: Record<string, Value>) => EvalEnv,
  budget: { checks: number },
): Generator<Record<string, Value>> {
  const last = vars.length - 1;
  if (last < 0) {
    yield {};
    return;
  }
  if (vars.some((v) => !v.values.length)) return;
  const b: Record<string, Value> = {};
  const e = env(b);
  const next = new Array<number>(vars.length).fill(0);
  let d = 0;
  while (d >= 0) {
    const { name, values } = vars[d];
    if (next[d] === values.length) {
      delete b[name];
      next[d--] = 0;
      continue;
    }
    if (--budget.checks < 0) return;
    b[name] = values[next[d]++];
    if (plan[d].some((t) => decide(t, d + 1, e) === false)) continue;
    if (d < last) d++;
    else yield { ...b };
  }
}
