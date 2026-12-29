// Enabling and firing rules for P/T, extended and coloured nets.
//
// Every place holds a multiset. In P/T and extended nets all tokens have the colour "dot",
// so a place with 3 tokens holds 3`dot. This keeps one firing rule for all net classes.

import {
  Arc,
  ArcKind,
  ColourSetDecl,
  ConstantDecl,
  FunctionDecl,
  Net,
  TEST_ARC_KINDS,
  arcKindsFor,
  isAmbient,
  isColoured,
  isContinuousPlace,
  timeBase,
} from "./model";
import {
  BUILTIN_FUNCTIONS,
  EvalEnv,
  Expr,
  ExprError,
  MAX_CALL_DEPTH,
  UserFunction,
  Value,
  bool,
  calls,
  evaluate,
  identifiers,
  namesUsed,
  num,
  parse,
  parseCached,
  showValue,
  toMultiset,
  valueKey,
} from "./expr";
import { GuardPlan, guardPlan, searchBindings } from "./bindings";
import { Multiset } from "./multiset";
import { AMBIENT_DEFAULT_CAPACITY, ambientCapacity, ambientProblems, complementsOf } from "./ambient";
import { scheduleArity, scheduleProblem } from "./schedule";

export const DOT = "dot";

export type Marking = Multiset[];
export type Binding = Record<string, Value>;

export interface Problem {
  severity: "error" | "warning";
  message: string;
  /** The place, transition or arc the problem is about, if any. */
  elementId?: string;
}

interface CPlace {
  id: string;
  /** Holds a real number (continuous and hybrid nets). */
  continuous?: boolean;
  name: string;
  /** Index into the marking. Logical places with the same name share a slot. */
  slot: number;
  colourSet?: string;
  domain?: Value[];
  capacity?: number;
}

export interface CArc {
  arc: Arc;
  place: CPlace;
  expr: Expr | null;
}

interface CTransition {
  id: string;
  name: string;
  index: number;
  guard: Expr | null;
  inputs: CArc[];
  outputs: CArc[];
  /** Variables the transition must bind, with their domains. */
  variables: { name: string; domain: Value[] }[];
}

export interface CompiledNet {
  net: Net;
  coloured: boolean;
  /** Modulo nets: token counts live in Z_modulus and every transition is enabled. */
  modulus?: number;
  places: CPlace[];
  slotCount: number;
  /** For each slot, the places that share it (one unless logical). */
  slotPlaces: CPlace[][];
  transitions: CTransition[];
  colourSets: Map<string, Value[]>;
  constants: Map<string, Value>;
  enumValues: Map<string, string>; // value -> colour set
  /** User functions (Declarations.functions) that compiled without errors. */
  functions: Map<string, UserFunction>;
  problems: Problem[];
}

const MAX_DOMAIN = 100_000;

const tooLarge = (cs: ColourSetDecl) => new ExprError(`Colour set ${cs.name} is too large`);

/**
 * The values of a colour set. `sets` holds the domains of the sets declared before it; `env`
 * evaluates subset predicates (constants, functions), the variable `x` being bound to each candidate.
 * Throws ExprError for unknown components, duplicate values and too large domains.
 */
export function colourSetDomain(cs: ColourSetDecl, sets: Map<string, Value[]>, env?: EvalEnv): Value[] {
  const component = (i: number): Value[] => {
    const c = cs.components?.[i];
    if (!c) throw new ExprError(`Colour set ${cs.name} needs a base colour set`);
    const d = sets.get(c);
    if (!d) throw new ExprError(`Unknown colour set "${c}" in ${cs.name}`);
    return d;
  };
  const noDuplicates = (vals: Value[]) => {
    const seen = new Set<string>();
    for (const v of vals) {
      const k = valueKey(v);
      if (seen.has(k)) throw new ExprError(`Colour set ${cs.name} contains ${showValue(v)} more than once`);
      seen.add(k);
    }
    return vals;
  };
  switch (cs.type) {
    case "dot":
      return [DOT];
    case "enum":
      return noDuplicates([...(cs.values ?? [])]);
    case "bool":
      return [false, true];
    case "string":
      return noDuplicates([...(cs.values ?? [])]);
    case "int": {
      const lo = cs.min ?? 0;
      const hi = cs.max ?? lo;
      // Beyond the exact whole numbers i + 1 can equal i, and the loop below would never end.
      if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi)) throw new ExprError(`The bounds of colour set ${cs.name} must be whole numbers`);
      if (hi - lo + 1 > MAX_DOMAIN) throw tooLarge(cs);
      const out: Value[] = [];
      for (let i = lo; i <= hi; i++) out.push(i);
      return out;
    }
    case "product": {
      let acc: Value[][] = [[]];
      for (const c of cs.components ?? []) {
        const d = sets.get(c);
        if (!d) throw new ExprError(`Unknown colour set "${c}" in ${cs.name}`);
        if (acc.length * d.length > MAX_DOMAIN) throw tooLarge(cs);
        const next: Value[][] = [];
        for (const prefix of acc) for (const v of d) next.push([...prefix, v]);
        acc = next;
      }
      return acc;
    }
    case "union": {
      // The plain union of the component domains; a value in two components is an error.
      if (!cs.components?.length) throw new ExprError(`Colour set ${cs.name} needs at least one component`);
      const out = cs.components.flatMap((_, i) => component(i));
      if (out.length > MAX_DOMAIN) throw tooLarge(cs);
      return noDuplicates(out);
    }
    case "alias":
      return [...component(0)];
    case "subset": {
      const base = component(0);
      const src = cs.predicate?.trim();
      if (!src) return [...base];
      let pred: Expr;
      try {
        pred = parseCached(src);
      } catch (e) {
        throw new ExprError(`The predicate of colour set ${cs.name}: ${(e as Error).message}`);
      }
      return base.filter((v) => {
        const local: EvalEnv = {
          lookup: (n) => (n === "x" ? v : env?.lookup(n)),
          call: env?.call ? (n, a) => env.call!(n, a) : undefined,
          position: env?.position ? (n) => env.position!(n) : undefined,
          functions: env?.functions,
        };
        try {
          return bool(evaluate(pred, local));
        } catch (e) {
          throw new ExprError(`The predicate of colour set ${cs.name}: ${(e as Error).message}`);
        }
      });
    }
  }
}

/** Functions every expression may call besides user functions: math, colour and Snoopy rate functions. */
const KNOWN_FUNCTIONS: ReadonlySet<string> = new Set<string>([
  ...BUILTIN_FUNCTIONS,
  "all",
  "succ",
  "pred",
  "elemOf",
  // Snoopy rate functions (evaluated by @pns/sim) and fuzzy numbers.
  "MassAction",
  "BioMassAction",
  "BioLevelInterpretation",
  "MichaelisMenten",
  "ImmediateFiring",
  "TimedFiring",
  "FixedTimedFiring_Single",
  "FixedTimedFiring_Periodic",
  "binomial",
  "TFN",
  "TZN",
]);

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Most operations one call of a function may take, with those of the functions it calls. */
const MAX_FUNCTION_STEPS = 100_000;

/** Number of nodes of an expression. */
function exprSize(root: Expr): number {
  let n = 0;
  const stack: Expr[] = [root];
  while (stack.length) {
    const e = stack.pop()!;
    n++;
    if (e.k === "bin") stack.push(e.l, e.r);
    else if (e.k === "un") stack.push(e.e);
    else if (e.k === "call") for (const a of e.args) stack.push(a);
    else if (e.k === "tuple") for (const a of e.items) stack.push(a);
  }
  return n;
}

/**
 * The nodes of a graph in an order in which each comes after every node it points to. Nodes that
 * lie on a cycle or lead into one are left out.
 */
function bottomUp(edges: ReadonlyMap<string, string[]>): string[] {
  const waiting = new Map<string, number>();
  const from = new Map<string, string[]>([...edges.keys()].map((n) => [n, []]));
  for (const [n, targets] of edges) {
    waiting.set(n, targets.length);
    for (const t of targets) from.get(t)!.push(n);
  }
  const order = [...edges.keys()].filter((n) => !waiting.get(n));
  for (const n of order)
    for (const m of from.get(n)!) {
      const left = waiting.get(m)! - 1;
      waiting.set(m, left);
      if (!left) order.push(m);
    }
  return order;
}

/**
 * Parse and check user function declarations: names, parameters, bodies, calls of unknown functions,
 * wrong numbers of arguments, (mutual) recursion and calls that would take too long. Problems are
 * appended to `problems`; functions with errors are left out of the result.
 */
function compileFunctions(decls: FunctionDecl[] | undefined, problems: Problem[]): Map<string, UserFunction> {
  const out = new Map<string, UserFunction>();
  const bad = new Set<string>();
  for (const f of decls ?? []) {
    const what = `Function ${f.name || "(unnamed)"}`;
    const err = (message: string) => {
      problems.push({ severity: "error", message: `${what}: ${message}` });
      bad.add(f.name);
    };
    if (!IDENT.test(f.name)) {
      err("the name must start with a letter and contain only letters, digits and _");
      continue;
    }
    if (out.has(f.name) || bad.has(f.name)) {
      problems.push({ severity: "error", message: `Function ${f.name} is declared twice` });
      bad.add(f.name);
      out.delete(f.name);
      continue;
    }
    if (KNOWN_FUNCTIONS.has(f.name)) problems.push({ severity: "warning", message: `${what} hides the built-in function of the same name` });
    const params = f.params.map((p) => p.trim());
    const badParam = params.find((p) => !IDENT.test(p));
    if (badParam !== undefined) {
      err(`"${badParam}" is not a valid parameter name`);
      continue;
    }
    const dup = params.find((p, i) => params.indexOf(p) !== i);
    if (dup) {
      err(`the parameter ${dup} appears twice`);
      continue;
    }
    let body: Expr;
    try {
      body = parse(f.body);
    } catch (e) {
      err((e as Error).message);
      continue;
    }
    out.set(f.name, { name: f.name, params, body });
  }
  // Calls inside bodies: unknown functions and arity.
  const declared = new Set((decls ?? []).map((f) => f.name));
  for (const f of [...out.values()]) {
    const issues = callProblems(f.body, out, declared);
    if (issues.length) {
      for (const m of issues) problems.push({ severity: "error", message: `Function ${f.name}: ${m}` });
      out.delete(f.name);
    }
  }
  // Recursion: what is left of the call graph after taking away the functions that call nothing
  // left, and then those that nothing left calls (they only lead into a cycle).
  const callees = new Map([...out.values()].map((f) => [f.name, calls(f.body).map((c) => c.name).filter((c) => out.has(c))]));
  const order = bottomUp(callees);
  const settled = new Set(order);
  const callers = new Map([...out.keys()].filter((n) => !settled.has(n)).map((n) => [n, [] as string[]]));
  for (const n of callers.keys()) for (const c of callees.get(n)!) callers.get(c)?.push(n);
  const leading = new Set(bottomUp(callers));
  for (const name of callers.keys()) {
    if (leading.has(name)) continue;
    problems.push({ severity: "error", message: `Function ${name} calls itself, directly or through other functions (recursion is not allowed)` });
    out.delete(name);
  }
  // A few lines can call each other so often that one evaluation never ends: f1 = f0() + f0(), f2 = f1() + f1(), ...
  const steps = new Map<string, number>();
  const depth = new Map<string, number>();
  for (const name of order) {
    let n = exprSize(out.get(name)!.body);
    let d = 1;
    for (const c of callees.get(name)!) {
      n += steps.get(c)!;
      d = Math.max(d, depth.get(c)! + 1);
    }
    steps.set(name, n);
    depth.set(name, d);
  }
  for (const name of order) {
    const bad =
      steps.get(name)! > MAX_FUNCTION_STEPS
        ? `one call takes more than ${MAX_FUNCTION_STEPS} steps, counting the functions it calls`
        : depth.get(name)! > MAX_CALL_DEPTH
          ? `its calls are nested more than ${MAX_CALL_DEPTH} deep`
          : undefined;
    if (!bad) continue;
    problems.push({ severity: "error", message: `Function ${name}: ${bad}` });
    out.delete(name);
  }
  return out;
}

/**
 * Calls of unknown functions and calls of user functions with the wrong number of arguments, as
 * messages. Names in `declared` (user functions that failed to compile) do not count as unknown.
 */
function callProblems(e: Expr, functions: ReadonlyMap<string, UserFunction>, declared: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  for (const c of calls(e)) {
    const f = functions.get(c.name);
    if (f) {
      if (f.params.length !== c.args.length)
        out.push(`${c.name} takes ${f.params.length} argument${f.params.length === 1 ? "" : "s"} but is called with ${c.args.length}`);
    } else if (!KNOWN_FUNCTIONS.has(c.name) && !declared.has(c.name)) out.push(`unknown function ${c.name}`);
  }
  return [...new Set(out)];
}

/** The simulation interval, which rates may use; the simulator gives them their values. */
const SIMULATION_NAMES = ["_SimStart", "_SimEnd"];

/** Names in an expression that nothing declares, as messages. `params`: a function's own parameters. */
function nameProblems(e: Expr, known: (name: string) => boolean, params: string[] = []): string[] {
  return [...identifiers(e)].filter((n) => !params.includes(n) && !known(n)).map((n) => `unknown name ${n}`);
}

/**
 * Static check of a scheduled transition's rate: FixedTimedFiring_Single(t),
 * FixedTimedFiring_Periodic(begin, repetition, end) or, for kind "scheduled", "begin, repetition,
 * end". The number of values is always checked; the values themselves when they evaluate without
 * the simulation's own constants (_SimStart, _SimEnd), which the simulator checks at run time.
 */
function scheduleCheck(e: Expr, declaredScheduled: boolean, env: EvalEnv): { severity: "error" | "warning"; message: string } | null {
  let items: Expr[];
  let form: "single" | "periodic" | "text";
  if (e.k === "call" && (e.name === "FixedTimedFiring_Single" || e.name === "FixedTimedFiring_Periodic")) {
    items = e.args;
    form = e.name === "FixedTimedFiring_Single" ? "single" : "periodic";
  } else if (declaredScheduled && !(e.k === "call" && /^(ImmediateFiring|TimedFiring)$/.test(e.name))) {
    items = e.k === "tuple" ? e.items : [e];
    form = "text";
  } else return null;
  const [lo, hi] = scheduleArity(form);
  if (items.length < lo || items.length > hi) {
    const want = form === "single" ? "one time" : form === "periodic" ? "begin, repetition and end" : 'a time or "begin, repetition, end"';
    return { severity: "error", message: `takes ${want}, not ${items.length} value${items.length === 1 ? "" : "s"}` };
  }
  const values: number[] = [];
  for (const x of items) {
    let v: Value;
    try {
      v = evaluate(x, env);
    } catch {
      return null; // depends on simulation constants or is reported elsewhere
    }
    if (typeof v !== "number") return { severity: "error", message: `${showValue(v)} is not a number` };
    values.push(v);
  }
  const bad = scheduleProblem(values);
  if (bad) return { severity: "error", message: bad };
  if (values[0] < 0 && (values.length === 1 || (values.length === 3 && values[2] < 0)))
    return { severity: "warning", message: "every firing time lies before the simulation starts at 0, so it never fires" };
  return null;
}

/**
 * Duplicate and clashing declarations: a value listed twice in one enumeration or string colour
 * set (also reported by colourSetDomain), an enumeration value with the name of a constant or of a
 * colour set (the name would mean two things in an expression), and constants or variables
 * declared twice (the second one would be silently ignored).
 */
export function declarationProblems(net: Net): Problem[] {
  const out: Problem[] = [];
  const d = net.declarations;
  const twice = (names: string[], what: string) => {
    const seen = new Set<string>();
    const reported = new Set<string>();
    for (const n of names) {
      if (seen.has(n) && !reported.has(n)) {
        out.push({ severity: "error", message: `${what} ${n} is declared twice` });
        reported.add(n);
      }
      seen.add(n);
    }
  };
  twice(d.constants.map((c) => c.name), "Constant");
  twice(d.variables.map((v) => v.name), "Variable");
  if (!isColoured(net.netClass)) return out;
  const constNames = new Set(d.constants.map((c) => c.name));
  const setNames = new Set(d.colourSets.map((c) => c.name));
  const varNames = new Set(d.variables.map((v) => v.name));
  for (const cs of d.colourSets) {
    if (cs.type !== "enum") continue;
    for (const v of new Set(cs.values ?? [])) {
      if (constNames.has(v)) out.push({ severity: "error", message: `Colour set ${cs.name}: the value ${v} has the name of a constant` });
      if (setNames.has(v)) out.push({ severity: "error", message: `Colour set ${cs.name}: the value ${v} has the name of a colour set` });
      if (varNames.has(v)) out.push({ severity: "error", message: `Colour set ${cs.name}: the value ${v} has the name of a variable` });
    }
  }
  return out;
}

export function compile(fullNet: Net): CompiledNet {
  // Coarse nodes only structure the drawing into subnets; they take no part in firing.
  const coarse = new Set([...fullNet.places, ...fullNet.transitions].filter((n) => n.coarse).map((n) => n.id));
  const net: Net = coarse.size
    ? {
        ...fullNet,
        places: fullNet.places.filter((p) => !p.coarse),
        transitions: fullNet.transitions.filter((t) => !t.coarse),
        arcs: fullNet.arcs.filter((a) => !coarse.has(a.source) && !coarse.has(a.target)),
      }
    : fullNet;
  const problems: Problem[] = [];
  const coloured = isColoured(net.netClass);
  const modulus = net.netClass === "modulo" && net.modulus && net.modulus >= 2 ? net.modulus : undefined;
  const colourSets = new Map<string, Value[]>();
  const enumValues = new Map<string, string>();
  const constants = new Map<string, Value>();
  const functions = compileFunctions(net.declarations.functions, problems);
  const declaredFunctions = new Set((net.declarations.functions ?? []).map((f) => f.name));

  // Constants are evaluated on first use, so that subset predicates may use them and constants may
  // refer to each other in any order. Each constant's problem is reported once.
  const constDecls = new Map<string, ConstantDecl>(net.declarations.constants.map((c) => [c.name, c]));
  const constBusy = new Set<string>();
  const constFailed = new Set<string>();
  const constantValue = (name: string): Value | undefined => {
    const v = constants.get(name);
    if (v !== undefined) return v;
    const c = constDecls.get(name);
    if (!c || constFailed.has(name)) return undefined;
    if (constBusy.has(name)) throw new ExprError(`Constant ${name} is defined in terms of itself`);
    constBusy.add(name);
    try {
      const e = parseCached(c.value);
      const bad = callProblems(e, functions, declaredFunctions);
      if (bad.length) throw new ExprError(bad.join("; "));
      const val = evaluate(e, baseEnv);
      constants.set(name, val);
      return val;
    } catch (e) {
      constFailed.add(name);
      problems.push({ severity: "error", message: `Constant ${c.name}: ${(e as Error).message}` });
      return undefined;
    } finally {
      constBusy.delete(name);
    }
  };
  const baseEnv: EvalEnv = {
    lookup: (name) => constantValue(name) ?? (enumValues.has(name) || colourSets.has(name) ? name : name === DOT ? DOT : undefined),
    call: (name, args) => {
      // Fuzzy numbers in constants: compile only needs a crisp value (the peak); the simulator
      // reads the whole fuzzy number from the declaration itself.
      const up = name;
      if ((up === "TFN" && args.length === 3) || (up === "TZN" && args.length === 4)) {
        const v = args.map((a) => Number(a));
        if (v.some((x) => !Number.isFinite(x))) throw new ExprError(`${up} needs numbers`);
        if (v.some((x, i) => i > 0 && x < v[i - 1])) throw new ExprError(`${up}(${v.join(", ")}): the values must not decrease`);
        return up === "TFN" ? v[1] : (v[1] + v[2]) / 2;
      }
      return colourCall(name, args, colourSets, enumValues);
    },
    position: (name) => positionOf(name, colourSets, enumValues),
    functions,
  };

  problems.push(...declarationProblems(net));

  if (coloured) {
    // Enumeration and string values name themselves; register them first so predicates can use them.
    for (const cs of net.declarations.colourSets)
      if (cs.type === "enum" || cs.type === "string") for (const v of cs.values ?? []) if (!enumValues.has(v)) enumValues.set(v, cs.name);
    for (const cs of net.declarations.colourSets) {
      if (colourSets.has(cs.name)) problems.push({ severity: "error", message: `Colour set "${cs.name}" is declared twice` });
      try {
        colourSets.set(cs.name, colourSetDomain(cs, colourSets, baseEnv));
      } catch (e) {
        problems.push({ severity: "error", message: (e as Error).message });
        colourSets.set(cs.name, []);
      }
    }
  }
  for (const c of net.declarations.constants) constantValue(c.name);

  // Places and logical slots.
  const places: CPlace[] = [];
  const slotByLogicalName = new Map<string, number>();
  const slotPlaces: CPlace[][] = [];
  const names = new Map<string, number>();
  for (const p of net.places) {
    names.set(p.name, (names.get(p.name) ?? 0) + 1);
    let slot: number;
    if (p.logical && slotByLogicalName.has(p.name)) slot = slotByLogicalName.get(p.name)!;
    else {
      slot = slotPlaces.length;
      slotPlaces.push([]);
      if (p.logical) slotByLogicalName.set(p.name, slot);
    }
    const cp: CPlace = {
      id: p.id,
      name: p.name,
      slot,
      // Ambient nets are safe coloured nets: capacity 1 per colour unless given (Konios Sec. 3.2).
      capacity: p.capacity && p.capacity > 0 ? p.capacity : isAmbient(net.netClass) ? AMBIENT_DEFAULT_CAPACITY : undefined,
      continuous: isContinuousPlace(net, p) || undefined,
    };
    if (coloured) {
      cp.colourSet = p.colourSet || "Dot";
      cp.domain = colourSets.get(cp.colourSet);
      if (!cp.domain) {
        problems.push({ severity: "error", message: `Place ${p.name} uses unknown colour set "${cp.colourSet}"`, elementId: p.id });
        cp.domain = [];
      }
    }
    slotPlaces[slot].push(cp);
    places.push(cp);
  }
  for (const p of net.places) {
    if ((names.get(p.name) ?? 0) > 1 && !p.logical)
      problems.push({ severity: "warning", message: `More than one place is named ${p.name}`, elementId: p.id });
    if (constDecls.has(p.name))
      problems.push({ severity: "warning", message: `${p.name} is the name of a place and of a constant; in expressions it means the constant`, elementId: p.id });
  }
  const tnames = new Set<string>();
  for (const t of net.transitions) {
    if (tnames.has(t.name)) problems.push({ severity: "warning", message: `More than one transition is named ${t.name}`, elementId: t.id });
    tnames.add(t.name);
  }

  const variables = new Map(net.declarations.variables.map((v) => [v.name, v.colourSet]));
  for (const v of net.declarations.variables)
    if (!colourSets.has(v.colourSet))
      problems.push({ severity: "error", message: `Variable ${v.name} uses unknown colour set "${v.colourSet}"` });

  const placeById = new Map(places.map((p) => [p.id, p]));
  const transitions: CTransition[] = net.transitions.map((t, index) => ({
    id: t.id,
    name: t.name,
    index,
    guard: null,
    inputs: [],
    outputs: [],
    variables: [],
  }));
  const tById = new Map(transitions.map((t) => [t.id, t]));

  // What a name in an inscription or a guard can mean: see envFor. A constant that has a problem of
  // its own is reported once, as a constant.
  const placeNames = new Set(net.places.map((p) => p.name));
  const known = (name: string) =>
    constDecls.has(name) || placeNames.has(name) || name === DOT || (coloured && (variables.has(name) || enumValues.has(name) || colourSets.has(name)));

  const parseOrReport = (src: string, what: string, elementId: string): Expr | null => {
    try {
      const e = parseCached(src);
      for (const m of [...callProblems(e, functions, declaredFunctions), ...nameProblems(e, known)]) problems.push({ severity: "error", message: `${what}: ${m}`, elementId });
      return e;
    } catch (e) {
      problems.push({ severity: "error", message: `${what}: ${(e as Error).message}`, elementId });
      return null;
    }
  };

  const nodeName = (id: string) => net.places.find((p) => p.id === id)?.name ?? net.transitions.find((t) => t.id === id)?.name ?? id;
  const seenPairs = new Map<string, ArcKind[]>();
  for (const a of net.arcs) {
    const sp = placeById.get(a.source);
    const st = tById.get(a.source);
    const tp = placeById.get(a.target);
    const tt = tById.get(a.target);
    // Messages name the arc by its ends, as the user sees them; the id stays in elementId.
    const arcName = `Arc ${(sp ?? st)?.name ?? nodeName(a.source)} → ${(tp ?? tt)?.name ?? nodeName(a.target)}`;
    if (!((sp && tt) || (st && tp))) {
      problems.push({ severity: "error", message: `${arcName} must connect a place and a transition`, elementId: a.id });
      continue;
    }
    if (st && a.kind !== "normal") {
      problems.push({ severity: "error", message: `${arcName}: ${/^[aeiou]/.test(a.kind) ? "an" : "a"} ${a.kind} arc must go from a place to a transition`, elementId: a.id });
      continue;
    }
    if (a.kind !== "normal" && net.netClass === "pt") {
      problems.push({ severity: "warning", message: `${arcName}: ${a.kind} arcs belong to extended nets; switch the net class to use them`, elementId: a.id });
    } else if (a.kind === "modifier" && !arcKindsFor(net.netClass).includes("modifier")) {
      problems.push({
        severity: "warning",
        message: `${arcName}: modifier arcs belong to stochastic, continuous and hybrid nets; here they have no effect`,
        elementId: a.id,
      });
    }
    const pairKey = `${a.source}>${a.target}`;
    const kinds = seenPairs.get(pairKey) ?? [];
    if (kinds.includes(a.kind)) problems.push({ severity: "warning", message: `${arcName}: another arc of the same kind joins the same nodes`, elementId: a.id });
    seenPairs.set(pairKey, [...kinds, a.kind]);

    // Modifier arcs neither test nor change the marking; an inscription only selects colours (unfolding).
    const insc = a.inscription.trim() || (a.kind === "reset" || a.kind === "modifier" ? "" : "1");
    let expr: Expr | null = null;
    if (insc) expr = parseOrReport(insc, arcName, a.id);
    // A constant weight must be a whole number of at least 1 (marking-dependent weights are checked when firing).
    if (expr && !coloured && a.kind !== "reset" && a.kind !== "modifier") {
      let w: Value | undefined;
      try {
        w = evaluate(expr, baseEnv);
      } catch {
        /* depends on the marking */
      }
      if (typeof w === "number") {
        const cont = !!(sp ?? tp)?.continuous;
        if (w < 0) problems.push({ severity: "error", message: `${arcName}: the weight ${w} is negative`, elementId: a.id });
        else if (w === 0 && a.kind !== "equal") problems.push({ severity: "warning", message: `${arcName}: weight 0 has no effect`, elementId: a.id });
        else if (!cont && !Number.isInteger(w) && net.netClass !== "freestyle")
          problems.push({ severity: "error", message: `${arcName}: arc weights move whole tokens; ${w} is not a whole number`, elementId: a.id });
      }
    }
    if (sp && tt) tt.inputs.push({ arc: a, place: sp, expr });
    else if (st && tp) st.outputs.push({ arc: a, place: tp, expr });
  }

  for (const t of net.transitions) {
    const ct = tById.get(t.id)!;
    if (coloured && t.guard?.trim()) ct.guard = parseOrReport(t.guard, `Guard of ${t.name}`, t.id);
    if (!coloured) continue;
    const used = new Set<string>();
    for (const a of [...ct.inputs, ...ct.outputs]) if (a.expr) identifiers(a.expr, used);
    if (ct.guard) identifiers(ct.guard, used);
    for (const name of used) {
      const cs = variables.get(name);
      if (cs !== undefined) ct.variables.push({ name, domain: colourSets.get(cs) ?? [] });
    }
    // Output-only variables cannot be bound from tokens; they range over their whole domain,
    // which Snoopy also allows. Nothing to report.
  }

  // Rates are evaluated by the simulator; unknown functions and names there are only warnings here.
  // In a coloured net a rate may also name one instance of a place, such as p_red.
  const knownInRate = (name: string) => known(name) || SIMULATION_NAMES.includes(name) || (coloured && [...placeNames].some((p) => name.startsWith(`${p}_`)));
  if (timeBase(net.netClass)) {
    for (const t of net.transitions) {
      const src = t.rate?.trim();
      if (!src) continue;
      let e: Expr | null = null;
      try {
        e = parseCached(src);
      } catch {
        try {
          e = parseCached(`(${src})`);
        } catch {
          // Reported by the simulator.
        }
      }
      if (!e) continue;
      for (const m of callProblems(e, functions, declaredFunctions))
        problems.push({ severity: /^unknown/.test(m) ? "warning" : "error", message: `Rate of ${t.name}: ${m}`, elementId: t.id });
      for (const m of nameProblems(e, knownInRate)) problems.push({ severity: "warning", message: `Rate of ${t.name}: ${m}`, elementId: t.id });
      const sch = scheduleCheck(e, t.kind === "scheduled", baseEnv);
      if (sch) problems.push({ severity: sch.severity, message: `Schedule of ${t.name}: ${sch.message}`, elementId: t.id });
    }
  } else {
    for (const p of net.places)
      if (p.fixed) problems.push({ severity: "warning", message: `Fixed places only take effect in simulations of quantitative nets`, elementId: p.id });
  }

  // A function may never be called, so a name nobody declared is only a warning in its body.
  for (const f of functions.values())
    for (const m of nameProblems(f.body, knownInRate, f.params)) problems.push({ severity: "warning", message: `Function ${f.name}: ${m}` });

  checkObservers(net, functions, declaredFunctions, problems);

  // Initial markings.
  const cn: CompiledNet = {
    net,
    coloured,
    modulus,
    places,
    slotCount: slotPlaces.length,
    slotPlaces,
    transitions,
    colourSets,
    constants,
    enumValues,
    functions,
    problems,
  };
  const ambient = isAmbient(net.netClass);
  const special = ambient && net.netClass === "tapn" ? complementsOf(net.declarations.colourSets, colourSets).inverse : new Map();
  for (const p of net.places) {
    try {
      const m = parseMarking(cn, p.marking, placeById.get(p.id)!);
      const cp = placeById.get(p.id)!;
      if (ambient) {
        // Konios: M0 ≤ K, per structured place (p, c); complementary colours have capacity 1.
        for (const [c, n] of m.entries()) {
          const k = ambientCapacity(p.capacity, special.has(valueKey(c)));
          if (n > k)
            problems.push({
              severity: "error",
              message: `Place ${p.name} holds ${n} tokens of colour ${showValue(c)}, but its capacity is ${k} per colour`,
              elementId: p.id,
            });
        }
      } else if (cp.capacity !== undefined && exceedsCapacity(m, cp.capacity))
        problems.push({ severity: "error", message: `The initial marking of ${p.name} exceeds its capacity`, elementId: p.id });
      if (modulus && m.size >= modulus)
        problems.push({ severity: "warning", message: `The marking ${m.size} of ${p.name} counts as ${m.size % modulus}, because the net counts tokens modulo ${modulus}`, elementId: p.id });
    } catch (e) {
      problems.push({ severity: "error", message: `Marking of ${p.name}: ${(e as Error).message}`, elementId: p.id });
    }
  }
  for (const p of logicalMarkingProblems(cn)) problems.push(p);
  if (ambient) for (const p of ambientProblems(net, cn)) problems.push(p);
  return cn;
}

/** Logical places of one name share one marking, the first copy's; copies that say otherwise are reported. */
function logicalMarkingProblems(cn: CompiledNet): Problem[] {
  const out: Problem[] = [];
  const source = new Map(cn.net.places.map((p) => [p.id, p.marking.trim()]));
  for (const group of cn.slotPlaces) {
    const first = source.get(group[0].id)!;
    for (const p of group.slice(1)) {
      const text = source.get(p.id)!;
      if (text === first) continue;
      try {
        if (parseMarking(cn, text, p).equals(parseMarking(cn, first, group[0]))) continue;
      } catch {
        continue; // Reported as a problem of the marking.
      }
      out.push({
        severity: "warning",
        message: `The copies of the logical place ${p.name} hold different markings (${first || "empty"} and ${text || "empty"}); the first one counts`,
        elementId: p.id,
      });
      break;
    }
  }
  return out;
}

/** Observers: unique names, valid expressions over place names (place observers) or transition names. */
function checkObservers(net: Net, functions: Map<string, UserFunction>, declared: Set<string>, problems: Problem[]) {
  const obs = net.declarations.observers ?? [];
  if (!obs.length) return;
  const placeNames = new Set(net.places.map((p) => p.name));
  const transNames = new Set(net.transitions.map((t) => t.name));
  const constNames = new Set(net.declarations.constants.map((c) => c.name));
  const seen = new Set<string>();
  for (const o of obs) {
    const what = `Observer ${o.name || "(unnamed)"}`;
    if (!IDENT.test(o.name)) problems.push({ severity: "error", message: `${what}: the name must start with a letter and contain only letters, digits and _` });
    else if (seen.has(o.name)) problems.push({ severity: "error", message: `Observer ${o.name} is declared twice` });
    seen.add(o.name);
    if (o.kind !== "place" && o.kind !== "transition") {
      problems.push({ severity: "error", message: `${what}: the kind must be "place" or "transition"` });
      continue;
    }
    let e: Expr;
    try {
      e = parseCached(o.expression);
    } catch (err) {
      problems.push({ severity: "error", message: `${what}: ${(err as Error).message}` });
      continue;
    }
    for (const m of callProblems(e, functions, declared)) problems.push({ severity: "error", message: `${what}: ${m}` });
    const allowed = o.kind === "place" ? placeNames : transNames;
    for (const id of identifiers(e))
      if (!allowed.has(id) && !constNames.has(id))
        problems.push({
          severity: "error",
          message: `${what}: "${id}" is not a ${o.kind === "place" ? "place" : "transition"} or constant${
            o.kind === "place" && transNames.has(id) ? " (transitions belong in transition observers)" : ""
          }${o.kind === "transition" && placeNames.has(id) ? " (places belong in place observers)" : ""}`,
        });
  }
}

/** Where a value stands in the enumeration it belongs to. */
function positionOf(name: string, sets: Map<string, Value[]>, enums: Map<string, string>): number | undefined {
  const d = sets.get(enums.get(name) ?? "");
  return d && domainKeys(d).get(valueKey(name));
}

function colourCall(name: string, args: Value[], sets: Map<string, Value[]>, enums: Map<string, string>): Value | undefined {
  const given = (cs: Value | undefined): Value[] => {
    const d = typeof cs === "string" ? sets.get(cs) : undefined;
    if (!d) throw new ExprError(`${name}() needs a colour set name`);
    return d;
  };
  if (name === "all") return new Multiset(given(args[0]).map((v) => [v, 1]));
  if (name === "elemOf") return args[0] !== undefined && domainKeys(given(args[1])).has(valueKey(args[0]));
  if (name === "succ" || name === "pred") {
    // The neighbour in the colour set given, else in the set an enumeration value belongs to; the
    // last value is followed by the first. A number without a set just counts on.
    const v = args[0];
    const step = name === "succ" ? 1 : -1;
    if (args.length < 2 && !(typeof v === "string" && enums.has(v))) return num(v) + step;
    const set = args.length > 1 ? args[1] : enums.get(v as string)!;
    const d = typeof set === "string" ? sets.get(set) : undefined;
    if (!d?.length) throw new ExprError(`${name}(${showValue(v)}) needs colour set ${showValue(set)}, which must be declared before it is used`);
    const i = domainKeys(d).get(valueKey(v));
    if (i === undefined) throw new ExprError(`${showValue(v)} is not in colour set ${showValue(set)}`);
    return d[(i + step + d.length) % d.length];
  }
  return undefined;
}

/** The places of a compiled net by name; envFor needs them for every evaluation. */
const placesByNameOf = new WeakMap<CompiledNet, Map<string, CPlace>>();
function placeNamed(cn: CompiledNet, name: string): CPlace | undefined {
  let byName = placesByNameOf.get(cn);
  if (!byName) placesByNameOf.set(cn, (byName = new Map(cn.places.map((p) => [p.name, p]))));
  return byName.get(name);
}

/** Whether the weight of an arc names a place, itself or in a function it calls. */
const byMarking = new WeakMap<CArc, boolean>();
function dependsOnMarking(cn: CompiledNet, a: CArc): boolean {
  let yes = byMarking.get(a);
  if (yes === undefined) {
    yes = !!a.expr && [...namesUsed(a.expr, cn.functions)].some((n) => !cn.constants.has(n) && !cn.enumValues.has(n) && !cn.colourSets.has(n) && !!placeNamed(cn, n));
    byMarking.set(a, yes);
  }
  return yes;
}

/** Environment for evaluating an expression under a binding at a marking. */
export function envFor(cn: CompiledNet, binding: Binding, marking?: Marking): EvalEnv {
  return {
    lookup(name) {
      if (Object.prototype.hasOwnProperty.call(binding, name)) return binding[name];
      const c = cn.constants.get(name);
      if (c !== undefined) return c;
      if (cn.enumValues.has(name)) return name;
      if (name === DOT) return DOT;
      // Colour set names evaluate to themselves so all(ColourSet) works, also beside a place of that name.
      if (cn.colourSets.has(name)) return name;
      if (marking) {
        const p = placeNamed(cn, name);
        if (p) {
          const m = marking[p.slot];
          return cn.coloured ? m : m.size;
        }
      }
      return undefined;
    },
    call: (name, args) => colourCall(name, args, cn.colourSets, cn.enumValues),
    position: (name) => positionOf(name, cn.colourSets, cn.enumValues),
    functions: cn.functions,
  };
}

/** Evaluate an arc inscription to the multiset it moves. */
function arcMultiset(cn: CompiledNet, a: CArc, binding: Binding, marking: Marking): Multiset {
  if (!a.expr) return new Multiset();
  const v = evaluate(a.expr, envFor(cn, binding, marking));
  if (!cn.coloured) {
    const n = num(v);
    if (n < 0 || !Number.isFinite(n) || (!a.place.continuous && !Number.isInteger(n)))
      throw new ExprError(`Arc weight must be a whole number, got ${n}`);
    return Multiset.of(DOT, n);
  }
  return colouredTokens(v, a.place);
}

/**
 * The tokens a value stands for on a coloured place. On a place whose colour set is just {dot}, a
 * plain number n means n`dot. Only a continuous place holds other than whole amounts.
 */
export function colouredTokens(v: Value, place: CPlace): Multiset {
  let m: Multiset;
  if (typeof v === "number" && place.domain?.length === 1 && place.domain[0] === DOT) {
    if (v < 0 || !Number.isFinite(v)) throw new ExprError(place.continuous ? "The amount of tokens must be a number of zero or more" : "Token count must be a whole number");
    m = Multiset.of(DOT, v);
  } else m = toMultiset(v);
  if (!place.continuous)
    for (const [c, n] of m.entries()) if (!Number.isInteger(n)) throw new ExprError(`${n}\`${showValue(c)}: the number of tokens of a colour must be a whole number`);
  return m;
}

/** The keys of a colour set's values with their positions, worked out once: large sets are checked for every binding. */
const keysOf = new WeakMap<Value[], ReadonlyMap<string, number>>();
function domainKeys(domain: Value[]): ReadonlyMap<string, number> {
  let keys = keysOf.get(domain);
  if (!keys) keysOf.set(domain, (keys = new Map(domain.map((v, i) => [valueKey(v), i]))));
  return keys;
}

export function parseMarking(cn: CompiledNet, src: string, place: CPlace): Multiset {
  const s = src.trim();
  if (!s) return new Multiset();
  const v = evaluate(parseCached(s), envFor(cn, {}));
  if (!cn.coloured) {
    const n = num(v);
    if (n < 0 || !Number.isFinite(n) || (!place.continuous && !Number.isInteger(n)))
      throw new ExprError(place.continuous ? "Marking must be a number of zero or more" : "Marking must be a whole number");
    return Multiset.of(DOT, n);
  }
  const m = colouredTokens(v, place);
  if (place.domain) {
    const keys = domainKeys(place.domain);
    for (const [c] of m.entries())
      if (!keys.has(valueKey(c))) throw new ExprError(`${showValue(c)} is not in colour set ${place.colourSet}`);
  }
  return m;
}

function exceedsCapacity(m: Multiset, capacity: number): boolean {
  // P/T: total tokens. Coloured: tokens per colour.
  for (const [, n] of m.entries()) if (n > capacity) return true;
  return false;
}

export function initialMarking(cn: CompiledNet): Marking {
  const m: Marking = Array.from({ length: cn.slotCount }, () => new Multiset());
  const filled = new Set<number>();
  const source = new Map(cn.net.places.map((p) => [p.id, p.marking]));
  for (const p of cn.places) {
    if (filled.has(p.slot)) continue;
    try {
      m[p.slot] = parseMarking(cn, source.get(p.id)!, p);
      filled.add(p.slot);
    } catch {
      // Reported by compile().
    }
  }
  const { modulus } = cn;
  return modulus ? m.map((ms) => Multiset.of(DOT, ms.size % modulus)) : m;
}

interface Effect {
  consume: Map<number, Multiset>;
  produce: Map<number, Multiset>;
  /** Places that lose their tokens: those of the given colours, or all of them. */
  reset: Map<number, Value[] | "all">;
}

function addTo(map: Map<number, Multiset>, slot: number, ms: Multiset) {
  map.set(slot, (map.get(slot) ?? new Multiset()).plus(ms));
}

/** The colours a reset arc empties: those its inscription names in a coloured net, else all. */
function resetColours(cn: CompiledNet, a: CArc, binding: Binding, M: Marking): Value[] | "all" {
  return cn.coloured && a.expr ? arcMultiset(cn, a, binding, M).entries().map(([c]) => c) : "all";
}

function emptied(ms: Multiset, colours: Value[] | "all"): Multiset {
  if (colours === "all") return new Multiset();
  return colours.reduce<Multiset>((rest, c) => rest.minus(Multiset.of(c, rest.count(c))), ms);
}

/** The test of an equal arc: colour by colour, and an arc without tokens asks for an empty place. */
function holdsExactly(cn: CompiledNet, have: Multiset, ms: Multiset): boolean {
  if (!cn.coloured || !ms.size) return have.size === ms.size;
  return ms.entries().every(([c, n]) => have.count(c) === n);
}

/** The first colour among some tokens that is not in the colour set of a place. */
function strayColour(ms: Multiset, place: CPlace): Value | undefined {
  if (!place.domain) return undefined;
  const keys = domainKeys(place.domain);
  return ms.entries().find(([c]) => !keys.has(valueKey(c)))?.[0];
}

/**
 * Check the enabling conditions of a binding and work out its effect.
 * Returns null if the binding is not enabled. Throws on evaluation errors.
 */
function effectOf(cn: CompiledNet, t: CTransition, binding: Binding, M: Marking): Effect | null {
  if (t.guard && !bool(evaluate(t.guard, envFor(cn, binding, M)))) return null;
  const eff: Effect = { consume: new Map(), produce: new Map(), reset: new Map() };
  const need = new Map<number, Multiset>();
  for (const a of t.inputs) {
    const slot = a.place.slot;
    const have = M[slot];
    if (a.arc.kind === "reset") {
      const colours = resetColours(cn, a, binding, M);
      const before = eff.reset.get(slot) ?? [];
      eff.reset.set(slot, colours === "all" || before === "all" ? "all" : [...before, ...colours]);
      continue;
    }
    if (a.arc.kind === "modifier") continue;
    const ms = arcMultiset(cn, a, binding, M);
    switch (a.arc.kind) {
      case "normal":
        addTo(eff.consume, slot, ms);
        addTo(need, slot, ms);
        break;
      case "read":
        if (!ms.leq(have)) return null;
        break;
      case "inhibitor":
        // Blocked if, for some colour c on the arc, the place holds at least that many c tokens.
        // An arc without tokens has no effect, unless its weight only became 0 in this marking.
        for (const [c, n] of ms.entries()) if (have.count(c) >= n) return null;
        if (!ms.size && dependsOnMarking(cn, a)) return null;
        break;
      case "equal":
        if (!holdsExactly(cn, have, ms)) return null;
        break;
    }
  }
  if (!cn.modulus) for (const [slot, ms] of need) if (!ms.leq(M[slot])) return null;
  for (const a of t.outputs) {
    const ms = arcMultiset(cn, a, binding, M);
    // As in Snoopy, a binding that would put a colour on a place that cannot hold it is not enabled.
    if (cn.coloured && strayColour(ms, a.place) !== undefined) return null;
    addTo(eff.produce, a.place.slot, ms);
  }
  if (cn.modulus) return eff;
  // Capacity check on the resulting marking, which is only worked out if there is a capacity.
  let next: Marking | undefined;
  for (const slot of eff.produce.keys()) {
    for (const { capacity } of cn.slotPlaces[slot]) {
      if (capacity === undefined) continue;
      const m = (next ??= apply(M, eff))[slot];
      if (cn.coloured ? exceedsCapacity(m, capacity) : m.size > capacity) return null;
    }
  }
  return eff;
}

function apply(M: Marking, eff: Effect): Marking {
  const next = M.slice();
  for (const [slot, ms] of eff.consume) next[slot] = next[slot].minus(ms);
  for (const [slot, colours] of eff.reset) next[slot] = emptied(next[slot], colours);
  for (const [slot, ms] of eff.produce) next[slot] = next[slot].plus(ms);
  return next;
}

/**
 * The places of a variable in the colour an inscription term asks for: [] for the term x itself,
 * [0] for x in (x,y). Other terms, such as x + 1, say nothing about the variable.
 */
function positions(term: Expr, name: string): number[][] {
  if (term.k === "id") return term.name === name ? [[]] : [];
  if (term.k !== "tuple") return [];
  return term.items.flatMap((e, i) => positions(e, name).map((path) => [i, ...path]));
}

/** Candidate values for each variable, pruned by the tokens available on the input arcs. */
function candidates(cn: CompiledNet, t: CTransition, M: Marking): { name: string; values: Value[] }[] {
  // The term n`x needs a token of colour x only if n is not zero, whatever the other variables are.
  const needsToken = (n: Expr) => {
    if (n.k === "num") return n.v > 0;
    const used = identifiers(n);
    if (t.variables.some((v) => used.has(v.name))) return false;
    try {
      return num(evaluate(n, envFor(cn, {}, M))) > 0;
    } catch {
      return false;
    }
  };
  /** The colours an inscription asks for, whatever the binding is. */
  const terms = (e: Expr): Expr[] => {
    if (e.k === "bin" && e.op === "++") return [...terms(e.l), ...terms(e.r)];
    if (e.k === "bin" && e.op === "`") return needsToken(e.l) ? [e.r] : [];
    return [e];
  };
  const wanted = t.inputs.flatMap((a) =>
    a.expr && (a.arc.kind === "normal" || a.arc.kind === "read") ? terms(a.expr).map((term) => ({ slot: a.place.slot, term })) : [],
  );
  return t.variables.map(({ name, domain }) => {
    let values = domain;
    for (const { slot, term } of wanted)
      for (const path of positions(term, name)) {
        const present = new Set<string>();
        for (const [c] of M[slot].entries()) {
          let v: Value | undefined = c;
          for (const i of path) v = Array.isArray(v) ? v[i] : undefined;
          if (v !== undefined) present.add(valueKey(v));
        }
        values = values.filter((v) => present.has(valueKey(v)));
      }
    return { name, values };
  });
}

/** The guards of the transitions, prepared for the search. */
const guardPlans = new WeakMap<CTransition, GuardPlan>();
function planOf(cn: CompiledNet, t: CTransition): GuardPlan {
  let plan = guardPlans.get(t);
  if (!plan) guardPlans.set(t, (plan = guardPlan(t.guard, t.variables.map((v) => v.name), cn.functions)));
  return plan;
}

/** Most bindings checked against the marking, and most values tried to find them. */
const MAX_BINDINGS = 10_000;
const MAX_VALUES_TRIED = 200_000;

const TOO_MANY = "Too many bindings to check; showing the first ones";

interface EnabledResult {
  bindings: Binding[];
  error?: string;
}

/** All enabled bindings of a transition at marking M. */
export function enabledBindings(cn: CompiledNet, tIndex: number, M: Marking): EnabledResult {
  const t = cn.transitions[tIndex];
  const out: Binding[] = [];
  try {
    let checked = 0;
    const budget = { checks: MAX_VALUES_TRIED };
    for (const b of searchBindings(planOf(cn, t), candidates(cn, t, M), (binding) => envFor(cn, binding, M), budget)) {
      if (++checked > MAX_BINDINGS) return { bindings: out, error: TOO_MANY };
      if (effectOf(cn, t, b, M)) out.push(b);
    }
    if (budget.checks < 0) return { bindings: out, error: TOO_MANY };
  } catch (e) {
    return { bindings: out, error: (e as Error).message };
  }
  return { bindings: out };
}

/**
 * Why a transition is not enabled at M, in words a student can act on, e.g. "buffer has 0 tokens,
 * needs 1". Empty when it is enabled. For transitions with variables the reasons are given for the
 * binding that came closest when there are few bindings, or summarised otherwise.
 */
export function disabledReasons(cn: CompiledNet, tIndex: number, M: Marking): string[] {
  const t = cn.transitions[tIndex];
  try {
    const checked = enabledBindings(cn, tIndex, M);
    if (checked.bindings.length) return [];
    const show = (m: Multiset) => (cn.coloured ? m.toString() : String(m.size));
    const tokens = (n: number) => `${n} token${n === 1 ? "" : "s"}`;
    const reasonsFor = (binding: Binding): string[] => {
      const out: string[] = [];
      if (t.guard && !bool(evaluate(t.guard, envFor(cn, binding, M)))) out.push("its guard is false");
      const need = new Map<number, { place: CPlace; ms: Multiset }>();
      for (const a of t.inputs) {
        const have = M[a.place.slot];
        if (a.arc.kind === "reset" || a.arc.kind === "modifier") continue;
        const ms = arcMultiset(cn, a, binding, M);
        if (a.arc.kind === "normal") {
          const prev = need.get(a.place.slot);
          need.set(a.place.slot, { place: a.place, ms: prev ? prev.ms.plus(ms) : ms });
        } else if (a.arc.kind === "read" && !ms.leq(have)) out.push(`${a.place.name} has ${cn.coloured ? show(have) || "no tokens" : tokens(have.size)}, the read arc needs ${show(ms)}`);
        else if (a.arc.kind === "inhibitor") {
          for (const [c, n] of ms.entries())
            if (have.count(c) >= n) {
              out.push(`the inhibitor arc from ${a.place.name} blocks it: ${a.place.name} has ${cn.coloured ? `${have.count(c)} of ${showValue(c)}` : tokens(have.size)}, it must have fewer than ${n}`);
              break;
            }
          if (!ms.size && dependsOnMarking(cn, a)) out.push(`the inhibitor arc from ${a.place.name} blocks it: its weight is 0 in this marking`);
        } else if (a.arc.kind === "equal" && !holdsExactly(cn, have, ms))
          out.push(`${a.place.name} has ${cn.coloured ? show(have) || "no tokens" : tokens(have.size)}, the equal arc needs exactly ${show(ms)}`);
      }
      if (!cn.modulus)
        for (const { place, ms } of need.values()) {
          const have = M[place.slot];
          if (!ms.leq(have)) out.push(`${place.name} has ${cn.coloured ? show(have) || "no tokens" : tokens(have.size)}, needs ${cn.coloured ? show(ms) : ms.size}`);
        }
      if (!out.length && cn.coloured)
        for (const a of t.outputs) {
          const c = strayColour(arcMultiset(cn, a, binding, M), a.place);
          if (c !== undefined) out.push(`it would put ${showValue(c)} into ${a.place.name}, which is not in ${a.place.colourSet}`);
        }
      if (!out.length && !cn.modulus) {
        // Every other condition holds, so firing must overfill a place with a capacity.
        const next = M.slice();
        for (const { place, ms } of need.values()) next[place.slot] = next[place.slot].minus(ms);
        for (const a of t.inputs) if (a.arc.kind === "reset") next[a.place.slot] = emptied(next[a.place.slot], resetColours(cn, a, binding, M));
        for (const a of t.outputs) next[a.place.slot] = next[a.place.slot].plus(arcMultiset(cn, a, binding, M));
        for (const a of t.outputs)
          for (const p of cn.slotPlaces[a.place.slot]) {
            const m = next[p.slot];
            if (p.capacity !== undefined && (cn.coloured ? exceedsCapacity(m, p.capacity) : m.size > p.capacity) && !out.some((r) => r.includes(` ${p.name} `)))
              out.push(`firing would put ${cn.coloured ? m.toString() : tokens(m.size)} on ${p.name}, over its capacity of ${p.capacity}`);
          }
      }
      return out;
    };
    if (!t.variables.length) return reasonsFor({});
    const cands = candidates(cn, t, M);
    const empty = cands.filter((v) => !v.values.length).map((v) => v.name);
    if (empty.length) return [`no tokens on its input places give a value for ${empty.join(", ")}`];
    const count = cands.reduce((n, v) => n * v.values.length, 1);
    if (count === 1) return reasonsFor(Object.fromEntries(cands.map((v) => [v.name, v.values[0]])));
    if (checked.error === TOO_MANY) return [`it has ${count} bindings; none of those checked satisfies the guard and the arcs`];
    return [checked.error ?? `none of its ${count} bindings satisfies the guard and the arcs`];
  } catch (e) {
    return [(e as Error).message];
  }
}

/** Fire one transition under a binding. Throws if it is not enabled. */
export function fire(cn: CompiledNet, tIndex: number, binding: Binding, M: Marking): Marking {
  const t = cn.transitions[tIndex];
  const eff = effectOf(cn, t, binding, M);
  if (!eff) throw new Error(`${t.name} is not enabled`);
  return cn.modulus ? applyModulo(M, eff, cn.modulus) : apply(M, eff);
}

function applyModulo(M: Marking, eff: Effect, m: number): Marking {
  const next = M.slice();
  const mod = (n: number) => ((n % m) + m) % m;
  const slots = new Set([...eff.consume.keys(), ...eff.produce.keys(), ...eff.reset.keys()]);
  for (const slot of slots) {
    let n = eff.reset.has(slot) ? 0 : M[slot].size - (eff.consume.get(slot)?.size ?? 0);
    n += eff.produce.get(slot)?.size ?? 0;
    next[slot] = Multiset.of(DOT, mod(n));
  }
  return next;
}

export function showBinding(b: Binding): string {
  const parts = Object.entries(b).map(([k, v]) => `${k}=${showValue(v)}`);
  return parts.length ? `<${parts.join(", ")}>` : "";
}

/** Short display form of a place's tokens: a count for P/T, a multiset for coloured nets. */
export function showTokens(cn: CompiledNet, m: Multiset): string {
  return cn.coloured ? m.toString() : String(m.size);
}

/** A text that is the same for equal markings and different for different ones. */
export function markingKey(M: Marking): string {
  return M.map((m) => m.key()).join("|");
}

export { TEST_ARC_KINDS };
