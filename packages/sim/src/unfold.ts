// Unfolding of coloured nets into uncoloured nets (one place per place and colour,
// one transition per transition and valid binding), as Snoopy does before simulating.

import {
  Arc,
  Binding,
  CArc,
  CompiledNet,
  DOT,
  Expr,
  Multiset,
  Net,
  NetClass,
  Place,
  Transition,
  UserFunction,
  Value,
  bool,
  calls,
  compile,
  envFor,
  evaluate,
  guardPlan,
  identifiers,
  inlineFunctions,
  isAmbient,
  isColoured,
  namesUsed,
  parse,
  parseMarking,
  searchBindings,
  showValue,
  toMultiset,
  valueKey,
} from "@pns/core";
import { literal, mapExpr, printExpr } from "./exprutil";
import { SimulationError } from "./model";

export interface UnfoldedPlace {
  /** Id of the unfolded place. */
  id: string;
  name: string;
  /** Id and name of the coloured place it came from. */
  placeId: string;
  placeName: string;
  colour: Value;
  /** The colour as text, e.g. "red" or "(1,a)". */
  colourText: string;
}

export interface UnfoldedTransition {
  id: string;
  name: string;
  transitionId: string;
  transitionName: string;
  binding: Binding;
}

export interface UnfoldMapping {
  places: UnfoldedPlace[];
  transitions: UnfoldedTransition[];
}

export interface UnfoldResult {
  net: Net;
  mapping: UnfoldMapping;
}

const UNCOLOURED: Partial<Record<NetClass, NetClass>> = {
  coloured: "xpt",
  colouredStochastic: "stochastic",
  colouredContinuous: "continuous",
  colouredHybrid: "hybrid",
  colouredFuzzyStochastic: "fuzzyStochastic",
  colouredFuzzyContinuous: "fuzzyContinuous",
  colouredFuzzyHybrid: "fuzzyHybrid",
  // Ambient nets unfold to safe P/T nets; APNs keep their inhibitor arcs.
  apn: "xpt",
  tapn: "pt",
};

/** The uncoloured counterpart of a net class (colouredStochastic -> stochastic, ...). */
export function uncolouredClass(c: NetClass): NetClass {
  return UNCOLOURED[c] ?? c;
}

/** A colour as an identifier fragment: red -> red, 3 -> 3, -1 -> m1, (1,a) -> 1_a. */
export function colourIdent(v: Value): string {
  if (Array.isArray(v)) return v.map(colourIdent).join("_");
  return String(showValue(v)).replace(/^-/, "m").replace(/[^A-Za-z0-9_]/g, "_");
}

export interface UnfoldOptions {
  /** Largest net to build: its places, transitions, arcs and the place names in its rates (default 500000). */
  maxSize?: number;
}

/** Values tried at most while looking for the bindings of one transition (a few seconds). */
const MAX_VALUES_TRIED = 5_000_000;

/** Hands out names: the one asked for, or name_2, name_3, ... if that one is taken. */
class FreeNames {
  private readonly taken: Set<string>;
  private readonly tried = new Map<string, number>();
  constructor(taken: Iterable<string>) {
    this.taken = new Set(taken);
  }
  take(name: string): string {
    let free = name;
    for (let i = this.tried.get(name) ?? 2; this.taken.has(free); i++) {
      free = `${name}_${i}`;
      this.tried.set(name, i + 1);
    }
    this.taken.add(free);
    return free;
  }
}

/** The functions that turn colours into other values; the simulator only knows numbers. */
const COLOUR_FUNCTIONS: ReadonlySet<string> = new Set(["all", "succ", "pred", "elemOf", "component"]);
const COMPARISONS: ReadonlySet<string> = new Set(["=", "<>", "<", "<=", ">", ">="]);
const ARITHMETIC: ReadonlySet<string> = new Set(["+", "-", "*", "/", "%", "^"]);
const ZERO: Expr = { k: "num", v: 0 };

/** Takes the colours out of the rates and observers of a coloured net. */
class ColourFolder {
  private readonly coloured = new Map<string, boolean>();
  private readonly fuzzy = new Map<string, boolean>();
  constructor(private readonly cn: CompiledNet) {}

  /** Whether a function works with colours or names places, itself or in a function it calls. */
  isColoured(name: string): boolean {
    let yes = this.coloured.get(name);
    if (yes === undefined) {
      const f = this.cn.functions.get(name);
      yes =
        COLOUR_FUNCTIONS.has(name) ||
        (!!f && ([...identifiers(f.body)].some((n) => !f.params.includes(n) && !this.cn.constants.has(n)) || calls(f.body).some((c) => this.isColoured(c.name))));
      this.coloured.set(name, yes);
    }
    return yes;
  }

  /**
   * Write out the calls of functions that work with colours or name places, and of those that get
   * a colour as an argument; `isColour` tells which names are colours.
   */
  writeOut(e: Expr, isColour: (name: string) => boolean): Expr {
    const hasColour = (x: Expr): boolean =>
      x.k === "tuple" || (x.k === "id" && isColour(x.name)) || (x.k === "un" && hasColour(x.e)) || (x.k === "bin" && (hasColour(x.l) || hasColour(x.r))) || (x.k === "call" && x.args.some(hasColour));
    for (;;) {
      const out = new Map<string, UserFunction>();
      const visit = (x: Expr) => {
        if (x.k === "call") {
          const f = this.cn.functions.get(x.name);
          if (f && (this.isColoured(x.name) || x.args.some(hasColour))) out.set(x.name, f);
          x.args.forEach(visit);
        } else if (x.k === "tuple") x.items.forEach(visit);
        else if (x.k === "un") visit(x.e);
        else if (x.k === "bin") {
          visit(x.l);
          visit(x.r);
        }
      };
      visit(e);
      if (!out.size) return e;
      e = inlineFunctions(e, out);
    }
  }

  /** A fuzzy number is not a fixed value: the simulator takes samples of it. */
  private isFuzzy(constant: string): boolean {
    let yes = this.fuzzy.get(constant);
    if (yes === undefined) {
      this.fuzzy.set(constant, false);
      try {
        const e = parse(this.cn.net.declarations.constants.find((c) => c.name === constant)?.value ?? "0");
        yes = calls(e).some((c) => c.name === "TFN" || c.name === "TZN") || [...namesUsed(e, this.cn.functions)].some((n) => this.isFuzzy(n));
      } catch {
        yes = false;
      }
      this.fuzzy.set(constant, yes);
    }
    return yes;
  }

  private isValue(e: Expr): boolean {
    if (e.k === "num" || e.k === "bool") return true;
    if (e.k === "tuple") return e.items.every((x) => this.isValue(x));
    return e.k === "id" && (this.cn.constants.has(e.name) ? !this.isFuzzy(e.name) : this.cn.enumValues.has(e.name) || this.cn.colourSets.has(e.name) || e.name === DOT);
  }

  /** Work out the parts that depend on colours only, such as succ(x) = y or when(x = red, k). */
  fold(e: Expr): Expr {
    const value = (x: Expr): Expr => literal(evaluate(x, envFor(this.cn, {})));
    switch (e.k) {
      case "tuple":
        return { ...e, items: e.items.map((x) => this.fold(x)) };
      case "un": {
        const x = this.fold(e.e);
        const out: Expr = { ...e, e: x };
        return e.op !== "-" && this.isValue(x) ? value(out) : out;
      }
      case "call": {
        const args = e.args.map((x) => this.fold(x));
        const out: Expr = { ...e, args };
        if (e.name === "when" && args.length === 2 && this.isValue(args[0])) return bool(evaluate(args[0], envFor(this.cn, {}))) ? args[1] : ZERO;
        return COLOUR_FUNCTIONS.has(e.name) && e.name !== "all" && args.every((x) => this.isValue(x)) ? value(out) : out;
      }
      case "bin": {
        let l = this.fold(e.l);
        let r = this.fold(e.r);
        if (e.op === "and" || e.op === "or") {
          const decided = (x: Expr) => (this.isValue(x) ? bool(evaluate(x, envFor(this.cn, {}))) : undefined);
          const [a, b] = [decided(l), decided(r)];
          const whole = e.op === "or";
          if (a === whole || b === whole) return { k: "bool", v: whole };
          if (a !== undefined) return b !== undefined ? { k: "bool", v: !whole } : r;
          return b !== undefined ? l : { ...e, l, r };
        }
        if (COMPARISONS.has(e.op) && this.isValue(l) && this.isValue(r)) return value({ ...e, l, r });
        if (ARITHMETIC.has(e.op)) {
          // A condition counts as 1 or 0.
          if (l.k === "bool") l = { k: "num", v: l.v ? 1 : 0 };
          if (r.k === "bool") r = { k: "num", v: r.v ? 1 : 0 };
          if (e.op === "+" && l.k === "num" && l.v === 0) return r;
          if (e.op === "+" && r.k === "num" && r.v === 0) return l;
          const whole = (x: Expr) => x.k === "num" && Number.isInteger(x.v);
          if (whole(l) && whole(r)) return value({ ...e, l, r });
        }
        return { ...e, l, r };
      }
      default:
        return e;
    }
  }
}

/** The sum of some places or transitions, by name. */
function sumOf(names: string[]): Expr {
  if (!names.length) return ZERO;
  return names.slice(1).reduce<Expr>((acc, n) => ({ k: "bin", op: "+", l: acc, r: { k: "id", name: n } }), { k: "id", name: names[0] });
}

/**
 * Unfold a coloured net. Every place p with colour set C becomes |C| places named `p_c`
 * (a place over the dot set keeps its name), and every transition becomes one transition per
 * binding of its variables that satisfies the guard, named `t_v1_v2`; a number is added to a name
 * that is already taken. Arc inscriptions turn into weights. In rates the variables are replaced
 * by their values and everything that depends on colours only is worked out; a coloured place name
 * stands for the instances the binding reads from (all instances if none).
 * Uncoloured nets are returned unchanged with an identity mapping.
 */
export function unfold(net: Net, opts: UnfoldOptions = {}): UnfoldResult {
  const maxSize = opts.maxSize ?? 500_000;
  if (!isColoured(net.netClass)) {
    return {
      net,
      mapping: {
        places: net.places.filter((p) => !p.coarse).map((p) => ({ id: p.id, name: p.name, placeId: p.id, placeName: p.name, colour: DOT, colourText: DOT })),
        transitions: net.transitions.filter((t) => !t.coarse).map((t) => ({ id: t.id, name: t.name, transitionId: t.id, transitionName: t.name, binding: {} })),
      },
    };
  }
  const cn = compile(net);
  const fatal = cn.problems.filter((p) => p.severity === "error" && !p.message.startsWith("Constant "));
  if (fatal.length) throw new SimulationError(fatal[0].message, fatal[0].elementId);

  let size = 0;
  const grow = (n: number) => {
    size += n;
    if (size > maxSize) throw new SimulationError(`The unfolded net would be too large (more than ${maxSize} places, transitions and arcs)`);
  };

  const srcPlace = new Map(net.places.map((p) => [p.id, p]));
  const srcTrans = new Map(net.transitions.map((t) => [t.id, t]));
  const places: Place[] = [];
  const mapPlaces: UnfoldedPlace[] = [];
  /** coloured place id -> colour key -> unfolded place */
  const inst = new Map<string, Map<string, Place>>();
  const placeByName = new Map<string, string>();
  const overDots = (domain: Value[]) => domain.length === 1 && domain[0] === DOT;
  // The new names must not mean anything else in a rate.
  const reserved = [...cn.constants.keys(), ...cn.enumValues.keys(), DOT];
  const placeNames = new FreeNames([...reserved, ...cn.places.filter((cp) => overDots(cp.domain ?? [])).map((cp) => cp.name)]);
  /** The instances of a logical place have the same names in all its copies. */
  const logicalNames = new Map<string, Map<string, string>>();

  for (const cp of cn.places) {
    const p = srcPlace.get(cp.id)!;
    if (!placeByName.has(cp.name)) placeByName.set(cp.name, cp.id);
    const domain = cp.domain ?? [];
    grow(domain.length);
    const isDot = overDots(domain);
    let named = p.logical ? logicalNames.get(cp.name) : undefined;
    if (!named) {
      named = new Map();
      if (p.logical) logicalNames.set(cp.name, named);
    }
    const nameOf = (c: Value): string => {
      if (isDot) return p.name;
      const key = valueKey(c);
      let name = named!.get(key);
      if (name === undefined) named!.set(key, (name = placeNames.take(`${p.name}_${colourIdent(c)}`)));
      return name;
    };
    let m: Multiset;
    try {
      m = parseMarking(cn, p.marking, cp);
    } catch (e) {
      throw new SimulationError(`Marking of ${p.name}: ${(e as Error).message}`, p.id);
    }
    const byColour = new Map<string, Place>();
    domain.forEach((c, i) => {
      const n = m.count(c);
      const up: Place = {
        id: isDot ? p.id : `${p.id}__${i}`,
        name: nameOf(c),
        x: p.x + (isDot ? 0 : 6 * i),
        y: p.y + (isDot ? 0 : 6 * i),
        marking: n ? String(n) : "",
        // Ambient places hold at most one token per colour unless a capacity is given.
        capacity: p.capacity ?? (isAmbient(net.netClass) ? cp.capacity : undefined),
        logical: p.logical,
        continuous: p.continuous,
        fixed: p.fixed,
      };
      places.push(up);
      byColour.set(valueKey(c), up);
      mapPlaces.push({ id: up.id, name: up.name, placeId: p.id, placeName: p.name, colour: c, colourText: showValue(c) });
    });
    inst.set(cp.id, byColour);
  }

  const variables = new Map(net.declarations.variables.map((v) => [v.name, v.colourSet]));
  const folder = new ColourFolder(cn);
  const isColour = (name: string) => {
    const cs = variables.get(name);
    if (cs !== undefined) return typeof cn.colourSets.get(cs)?.[0] !== "number";
    return !cn.constants.has(name) && (cn.enumValues.has(name) || name === DOT);
  };
  const isPlace = (name: string) => placeByName.has(name) && !variables.has(name) && !cn.constants.has(name) && !cn.enumValues.has(name);
  const transitions: Transition[] = [];
  const arcs: Arc[] = [];
  const mapTrans: UnfoldedTransition[] = [];
  const transitionNames = new FreeNames([...reserved, ...cn.transitions.filter((ct) => !ct.variables.length).map((ct) => ct.name)]);
  let arcNo = 0;
  const addArc = (source: string, target: string, kind: Arc["kind"], n: number | "") => {
    grow(1);
    arcs.push({ id: `ua${arcNo++}`, source, target, kind, inscription: String(n) });
  };

  for (const ct of cn.transitions) {
    const t = srcTrans.get(ct.id)!;
    for (const e of [ct.guard, ...ct.inputs.map((a) => a.expr), ...ct.outputs.map((a) => a.expr)]) {
      const place = e && [...namesUsed(e, cn.functions)].find(isPlace);
      if (place) throw new SimulationError(`${t.name}: ${e === ct.guard ? "the guard" : "an inscription"} depends on the marking of ${place}, so the net cannot be unfolded`, t.id);
    }
    let rateExpr: Expr | null = null;
    if (t.rate?.trim()) {
      try {
        rateExpr = parse(t.rate);
      } catch {
        try {
          rateExpr = parse(`(${t.rate})`);
        } catch (e) {
          throw new SimulationError(`Rate of ${t.name}: ${(e as Error).message}`, t.id);
        }
      }
      try {
        rateExpr = folder.writeOut(rateExpr, isColour);
      } catch (e) {
        throw new SimulationError(`Rate of ${t.name}: ${(e as Error).message}`, t.id);
      }
    }
    // Variables: those of arcs and guard, plus any used only in the rate.
    const vars = ct.variables.map((v) => ({ name: v.name, values: v.domain }));
    if (rateExpr)
      for (const id of identifiers(rateExpr)) {
        const cs = variables.get(id);
        if (cs !== undefined && !vars.some((v) => v.name === id)) vars.push({ name: id, values: cn.colourSets.get(cs) ?? [] });
      }
    const plan = guardPlan(ct.guard, vars.map((v) => v.name), cn.functions);
    const budget = { checks: MAX_VALUES_TRIED };

    let k = 0;
    for (const b of searchBindings(plan, vars, (binding) => envFor(cn, binding), budget)) {
      const env = envFor(cn, b);
      const fail = (what: string, e: unknown) => new SimulationError(`${t.name} ${showBindingText(b)}: ${what}: ${(e as Error).message}`, t.id);
      if (ct.guard) {
        let ok: boolean;
        try {
          ok = bool(evaluate(ct.guard, env));
        } catch (e) {
          throw fail("guard", e);
        }
        if (!ok) continue;
      }
      const ms = (a: CArc): Multiset => {
        if (!a.expr) return new Multiset();
        let v: Value;
        try {
          v = evaluate(a.expr, env);
        } catch (e) {
          throw fail(`arc to ${a.place.name}`, e);
        }
        const d = a.place.domain;
        if (typeof v === "number" && d?.length === 1 && d[0] === DOT) return Multiset.of(DOT, v);
        return toMultiset(v);
      };
      const instOf = (a: CArc, c: Value): Place => inst.get(a.place.id)!.get(valueKey(c))!;
      // A colour outside a place's colour set can never be on the place: a binding that needs one
      // (normal, read or equal arc) or would make one is never enabled, and an inhibitor arc for
      // one never blocks.
      const outside = (a: CArc, c: Value) => !inst.get(a.place.id)!.has(valueKey(c));
      const stray = (a: CArc) => ms(a).entries().some(([c]) => outside(a, c));
      if (ct.inputs.some((a) => (a.arc.kind === "normal" || a.arc.kind === "read" || a.arc.kind === "equal") && stray(a)) || ct.outputs.some(stray)) continue;
      grow(1);
      const id = vars.length ? `${t.id}__${k}` : t.id;
      const name = vars.length ? transitionNames.take(`${t.name}_${vars.map((v) => colourIdent(b[v.name])).join("_")}`) : t.name;
      k++;
      const readFrom = new Map<string, Set<string>>();
      for (const a of ct.inputs) {
        const kind = a.arc.kind;
        if (kind === "reset") {
          // Without an inscription a reset arc empties every instance of the place.
          const instances = inst.get(a.place.id)!;
          const targets = a.expr ? ms(a).entries().flatMap(([c]) => instances.get(valueKey(c)) ?? []) : [...instances.values()];
          for (const p of targets) addArc(p.id, id, "reset", "");
          continue;
        }
        if (kind === "modifier") {
          // Without an inscription a modifier arc refers to every instance of the place.
          const instances = inst.get(a.place.id)!;
          const targets = a.expr ? ms(a).entries().flatMap(([c]) => instances.get(valueKey(c)) ?? []) : [...instances.values()];
          const s = readFrom.get(a.place.name) ?? new Set<string>();
          for (const p of targets) {
            addArc(p.id, id, "modifier", "");
            s.add(p.name);
          }
          readFrom.set(a.place.name, s);
          continue;
        }
        const m = ms(a);
        // An equal arc without tokens asks for an empty place.
        if (kind === "equal" && !m.size) for (const p of inst.get(a.place.id)!.values()) addArc(p.id, id, "equal", 0);
        for (const [c, n] of m.entries()) {
          if (kind === "inhibitor" && outside(a, c)) continue;
          const p = instOf(a, c);
          addArc(p.id, id, kind, n);
          if (kind === "normal" || kind === "read") {
            const s = readFrom.get(a.place.name) ?? new Set<string>();
            s.add(p.name);
            readFrom.set(a.place.name, s);
          }
        }
      }
      for (const a of ct.outputs) for (const [c, n] of ms(a).entries()) addArc(id, instOf(a, c).id, "normal", n);

      let rate: string | undefined;
      if (rateExpr) {
        const sub = mapExpr(rateExpr, (e) => {
          if (e.k !== "id") return undefined;
          if (Object.prototype.hasOwnProperty.call(b, e.name)) return literal(b[e.name]);
          const pid = placeByName.get(e.name);
          if (pid === undefined || cn.constants.has(e.name)) return undefined;
          const names = [...(readFrom.get(e.name) ?? new Set([...inst.get(pid)!.values()].map((p) => p.name)))];
          grow(names.length);
          return sumOf(names);
        });
        try {
          rate = printExpr(folder.fold(sub));
        } catch (e) {
          throw fail("rate", e);
        }
      }
      transitions.push({
        id,
        name,
        x: t.x,
        y: t.y + (vars.length ? 6 * (k - 1) : 0),
        kind: t.kind,
        rate,
        interval: t.interval,
        horizontal: t.horizontal,
      });
      mapTrans.push({ id, name, transitionId: t.id, transitionName: t.name, binding: b });
    }
    if (budget.checks < 0) throw new SimulationError(`${t.name} has too many bindings (${vars.reduce((n, v) => n * v.values.length, 1)}) to try them all`, t.id);
  }

  // Observers name coloured nodes; in the unfolded net they stand for the sum over the instances.
  const instancesByName = new Map<string, Set<string>>();
  const addInstance = (key: string, name: string) => {
    const names = instancesByName.get(key);
    if (names) names.add(name);
    else instancesByName.set(key, new Set([name]));
  };
  for (const up of mapPlaces) addInstance(`p:${up.placeName}`, up.name);
  for (const ut of mapTrans) addInstance(`t:${ut.transitionName}`, ut.name);
  for (const t of net.transitions) if (!t.coarse && !instancesByName.has(`t:${t.name}`)) instancesByName.set(`t:${t.name}`, new Set());
  const observers = (net.declarations.observers ?? []).map((o) => {
    try {
      const e = mapExpr(folder.writeOut(parse(o.expression), isColour), (x) => {
        if (x.k !== "id" || cn.constants.has(x.name)) return undefined;
        const names = instancesByName.get(`${o.kind === "place" ? "p" : "t"}:${x.name}`);
        if (!names) return undefined;
        grow(names.size);
        return sumOf([...names]);
      });
      return { ...o, expression: printExpr(folder.fold(e)) };
    } catch (err) {
      if (err instanceof SimulationError) throw err;
      throw new SimulationError(`Observer ${o.name}: ${(err as Error).message}`);
    }
  });

  const unfolded: Net = {
    format: "pns/1",
    name: `${net.name} (unfolded)`,
    netClass: uncolouredClass(net.netClass),
    places,
    transitions,
    arcs,
    declarations: {
      colourSets: net.declarations.colourSets,
      variables: [],
      constants: net.declarations.constants,
      functions: net.declarations.functions?.filter((f) => !folder.isColoured(f.name)),
      observers,
    },
  };
  return { net: unfolded, mapping: { places: mapPlaces, transitions: mapTrans } };
}

function showBindingText(b: Binding): string {
  const parts = Object.entries(b).map(([k, v]) => `${k}=${showValue(v)}`);
  return parts.length ? `<${parts.join(", ")}>` : "";
}
