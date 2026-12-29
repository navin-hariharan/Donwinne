// SBML Level 2 Version 4, or Version 3 on request (https://sbml.org): one compartment; places become species, constants
// parameters, transitions reactions (input places reactants, output places products, read and modifier
// arcs modifiers). Rates become kinetic laws in MathML; MassAction(k) expands to k * P1^w1 * P2^w2 ...
// over the normal and read input arcs, and in stochastic transitions to k times the number of ways to
// pick the tokens, as in the simulator.
//
// A reaction runs at the speed of its law whatever its reactants hold. So a law says when it is 0: if
// tokens are missing, a read, inhibitor or equal arc is not satisfied or a capacity is reached. What
// follows from the rate itself, such as k * P for an empty place P, is not said again. Nets without
// rates have no laws and so no place to say this.
//
// Hybrid nets lose the discrete/continuous distinction (SBML has none). Fixed places become boundary
// species (no reaction changes them). User functions become function definitions when their bodies
// only use their parameters, else they are expanded in place. Observers of quantitative nets become
// non-constant parameters with assignment rules; a transition name in a transition observer stands
// for that reaction's kinetic law.

import { Expr, Net, UserFunction, calls, identifiers, inlineFunctions, timeBase } from "@pns/core";
import { PlainNet, PlainTransition, plainNet } from "./plain-net";
import { CHOICE, CHOOSE, Formulas, Range, Scope, choice, chosen, every, markingRanges, meanings, named, number, op } from "./plain-rates";
import { ExportError, Warn, firingOf, numberEvaluator, parseExpr, requireArcKinds, requireClass, sanitize, userFunctions } from "./text-common";
import { XmlEl, decimal, el, renderXml, textEl } from "./xml";

const MATHML = "http://www.w3.org/1998/Math/MathML";

const NO_UNIT = "dimensionless";

/**
 * A file that names no units means moles, seconds and litres, and COPASI then reads 100 tokens as 6e25
 * particles. Tokens are items; COPASI takes that as a sign that the laws count the ways to pick the
 * tokens, and does not correct them once more. The amounts in a continuous net are plain numbers, and
 * so are times and volumes in every net.
 */
const unitDefinitions = (token: string) =>
  el("listOfUnitDefinitions", {}, [["substance", token], ["time", NO_UNIT], ["volume", NO_UNIT]].map(([id, kind]) => el("unitDefinition", { id }, [el("listOfUnits", {}, [el("unit", { kind })])])));

/** SBML Level 2, Version 4 (the default) or 3; the model uses nothing that differs between them. */
export interface SbmlOptions {
  version?: 3 | 4;
  warn?: Warn;
}

export function exportSbml(net: Net, { version = 4, warn = () => {} }: SbmlOptions = {}): string {
  requireClass(net, "SBML");
  const base = timeBase(net.netClass);
  requireArcKinds(net, "SBML", base ? ["normal", "read", "inhibitor", "equal", "modifier"] : ["normal", "read", "modifier"]);
  // "compartment" is the id of the model's one compartment; SBML ids must be unique.
  const plain = plainNet(net, { reserved: new Set(["compartment"]), real: base === "continuous" || base === "hybrid" });
  for (const { transition: t } of plain.transitions) {
    const { kind } = firingOf(net, t);
    if (base && base !== "continuous" && kind !== "stochastic" && kind !== "continuous")
      throw new ExportError(`SBML reactions have kinetic laws only; the ${kind} transition "${t.name}" cannot be exported.`);
  }
  const { names, places } = plain;
  const evaluate = numberEvaluator(net);
  const constants = net.declarations.constants.map((c) => ({ id: names.constant.get(c.name)!, name: c.name, value: evaluate(c.value, `The constant "${c.name}"`) }));
  const math = base ? new Laws(net, plain, constants) : undefined;
  if (base === "hybrid") warn("SBML does not tell discrete places and transitions from continuous ones.");
  if (!base && places.some((p) => p.capacity !== Infinity)) warn("SBML has no capacities, so the file only holds the net without them.");
  if (!base && plain.transitions.some((t) => t.read.size)) warn("SBML has no read arcs. Their places are modifiers in the file, which does not say how many tokens have to be there.");

  const drawn = new Map<string, Set<string>>();
  for (const a of net.arcs) if (a.kind === "modifier" && names.place.has(a.source)) drawn.set(a.target, (drawn.get(a.target) ?? new Set()).add(names.place.get(a.source)!));
  const isPlace = new Set(places.map((p) => p.name));
  const reactions = plain.transitions.map((t) => {
    const law = math?.law(t);
    const refs = (m: Map<string, number>) => [...m].map(([species, n]) => el("speciesReference", { species, stoichiometry: n }));
    // Every species in a law has to be in one of the lists.
    const others = law ? [...identifiers(law)].filter((p) => isPlace.has(p) && !t.take.has(p) && !t.give.has(p)) : [];
    const modifiers = [...new Set([...t.read.keys(), ...(drawn.get(t.transition.id) ?? []), ...others])];
    return el("reaction", { id: t.name, name: t.transition.name || t.name, reversible: "false" }, [
      t.take.size > 0 && el("listOfReactants", {}, refs(t.take)),
      t.give.size > 0 && el("listOfProducts", {}, refs(t.give)),
      modifiers.length > 0 && el("listOfModifiers", {}, modifiers.map((species) => el("modifierSpeciesReference", { species }))),
      law && el("kineticLaw", {}, [mathEl(mathml(law))]),
    ]);
  });
  // Observers: assignment rules (quantitative nets only; otherwise there is nothing to observe).
  const observers = math ? (net.declarations.observers ?? []).map((o) => ({ id: names.fresh(sanitize(o.name, "observer")), name: o.name, value: math.observer(o.expression, o.name, o.kind === "transition") })) : [];

  const species = names.places.map((p, i) =>
    el("species", {
      id: places[i].name,
      name: p.name || places[i].name,
      compartment: "compartment",
      initialAmount: places[i].marking,
      hasOnlySubstanceUnits: "true",
      boundaryCondition: places[i].fixed ? "true" : undefined,
    }),
  );
  // Where tokens are items, a constant may be anything, for example a rate per pair of tokens.
  const units = base === "continuous" ? NO_UNIT : undefined;
  const parameters = [
    ...constants.map(({ id, name, value }) => el("parameter", { id, name, value, units, constant: "true" })),
    ...observers.map(({ id, name }) => el("parameter", { id, name, units, constant: "false" })),
  ];
  const rules = observers.map((o) => el("assignmentRule", { variable: o.id }, [mathEl(mathml(o.value))]));
  const definitions = (math?.definitions ?? []).map((f) =>
    el("functionDefinition", { id: f.id }, [mathEl(el("lambda", {}, [...f.params.map((p) => el("bvar", {}, [textEl("ci", ` ${p} `)])), mathml(f.body)]))]),
  );
  return renderXml(
    el("sbml", { xmlns: `http://www.sbml.org/sbml/level2/version${version}`, level: "2", version: String(version) }, [
      el("model", { id: names.fresh(sanitize(net.name, "model")), name: net.name }, [
        definitions.length > 0 && el("listOfFunctionDefinitions", {}, definitions),
        unitDefinitions(base === "continuous" ? NO_UNIT : "item"),
        el("listOfCompartments", {}, [el("compartment", { id: "compartment", size: "1" })]),
        species.length > 0 && el("listOfSpecies", {}, species),
        parameters.length > 0 && el("listOfParameters", {}, parameters),
        rules.length > 0 && el("listOfRules", {}, rules),
        reactions.length > 0 && el("listOfReactions", {}, reactions),
      ]),
    ]),
  );
}

// ---------------------------------------------------------------------------------------------
// Rates

/** The functions of MathML that SBML allows, under our names. SBML has no remainder, minimum and maximum. */
const MATH_FUNCTIONS: Record<string, string> = {
  abs: "abs",
  exp: "exp",
  ln: "ln",
  log10: "log",
  log2: "log",
  sqrt: "root",
  floor: "floor",
  ceil: "ceiling",
  sin: "sin",
  cos: "cos",
  tan: "tan",
  asin: "arcsin",
  acos: "arccos",
  atan: "arctan",
  sinh: "sinh",
  cosh: "cosh",
  tanh: "tanh",
};

/** Set before the name of a function definition, which can be the same as that of a built-in function. */
const DEFINED = "=";

/** The kinetic laws of a net, and what else its file says in formulas. */
class Laws {
  /** User functions that can be defined for themselves, each after those that it calls. */
  readonly definitions: { id: string; params: string[]; body: Expr }[] = [];
  private readonly functions: Map<string, UserFunction>;
  /** The functions that have to be written out. */
  private readonly open: Map<string, UserFunction>;
  private readonly defined = new Map<string, string>();
  private readonly meaning: Map<string, string>;
  private readonly formulas: Formulas;
  private readonly ranges: Map<string, Range>;
  private readonly laws = new Map<string, Expr>();
  /** Places that only hold whole tokens. */
  private readonly wholes: Set<string>;
  private readonly capacities: Map<string, number>;

  constructor(
    private readonly net: Net,
    { names, places, transitions }: PlainNet,
    constants: { id: string; name: string; value: number }[],
  ) {
    this.meaning = meanings(net, names);
    // Nothing stops a continuous transition at a capacity, here as in the simulator.
    const base = timeBase(net.netClass);
    this.ranges = markingRanges({ names, places, transitions }, (p) => (base === "stochastic" ? p.capacity : Infinity));
    for (const c of constants) this.ranges.set(c.id, [c.value, c.value]);
    this.wholes = new Set(places.filter((p) => !p.continuous).map((p) => p.name));
    const wholes = new Set([...this.wholes, ...constants.filter((c) => Number.isInteger(c.value)).map((c) => c.id)]);
    this.formulas = new Formulas({ format: "SBML", functions: new Set(Object.keys(MATH_FUNCTIONS)), ranges: this.ranges, wholes, defined: this.defined });
    this.capacities = new Map(places.filter((p) => p.capacity !== Infinity && !p.fixed).map((p) => [p.name, p.capacity]));
    this.functions = userFunctions(net);
    this.define((name) => names.fresh(sanitize(name, "f")));
    this.open = new Map([...this.functions].filter(([name]) => !this.defined.has(name)));
  }

  /** Finds the functions whose bodies only use their parameters and functions of this kind. */
  private define(id: (name: string) => string): void {
    const seen = new Set<string>();
    const visit = (f: UserFunction): boolean => {
      if (seen.has(f.name)) return this.defined.has(f.name);
      seen.add(f.name); // A function that calls itself is found here again, and cannot be defined.
      if (![...identifiers(f.body)].every((name) => f.params.includes(name))) return false;
      for (const c of calls(f.body)) {
        const other = this.functions.get(c.name);
        if (other && (!visit(other) || c.args.length !== other.params.length)) return false;
      }
      const params = f.params.map((p) => sanitize(p, "x"));
      if (new Set(params).size < params.length) return false;
      try {
        const body = this.formulas.number(f.body, { what: `The function "${f.name}"`, names: new Map(f.params.map((p, i) => [p, params[i]])) });
        const name = id(f.name);
        this.definitions.push({ id: name, params, body });
        this.defined.set(f.name, DEFINED + name);
        return true;
      } catch (e) {
        if (e instanceof ExportError) return false; // Reported where the function is used.
        throw e;
      }
    };
    this.functions.forEach(visit);
  }

  /** An expression with the calls of defined functions, and written out in full to judge its values. */
  private formula(src: string, scope: Scope): { kept: Expr; full: Expr } {
    const e = parseExpr(src, scope.what);
    const inline = (functions: Map<string, UserFunction>) => {
      try {
        return this.formulas.number(inlineFunctions(e, functions), scope);
      } catch (err) {
        if (err instanceof ExportError) throw err;
        throw new ExportError(`${scope.what} "${src}": ${(err as Error).message}`);
      }
    };
    const kept = inline(this.open);
    return { kept, full: this.defined.size ? inline(this.functions) : kept };
  }

  law(t: PlainTransition): Expr {
    const { name } = t.transition;
    const { kind, rate } = firingOf(this.net, t.transition);
    const continuous = timeBase(this.net.netClass) === "continuous" || kind === "continuous";
    const { kept, full } = this.formula(rate || "MassAction(1)", { what: `The rate of "${name}"`, names: this.meaning, transition: t, continuous });
    const conditions = continuous ? this.whileRunning(t, full) : this.toFire(t, full);
    if (this.formulas.range(full)[0] < 0) conditions.push(op(">", kept, number(0)));
    const law = conditions.length ? choice(every(conditions), kept, number(0)) : kept;
    if (name) this.laws.set(name, law);
    return law;
  }

  observer(src: string, name: string, ofTransitions: boolean): Expr {
    return this.formula(src, { what: `The observer "${name}"`, names: ofTransitions ? new Map<string, string | Expr>([...this.meaning, ...this.laws]) : this.meaning }).kept;
  }

  /** What has to be true for a discrete transition to fire, and does not follow from its rate. */
  private toFire(t: PlainTransition, rate: Expr): Expr[] {
    const out = this.tests(t, t.need, rate);
    for (const [p, given] of t.give) {
      const [capacity, change] = [this.capacities.get(p), given - (t.take.get(p) ?? 0)];
      if (capacity !== undefined && change > 0) out.push(op("<=", named(p), number(capacity - change)));
    }
    return out;
  }

  /** What has to be true for a continuous transition to run, and does not follow from its rate. */
  private whileRunning(t: PlainTransition, rate: Expr): Expr[] {
    // It takes from a continuous place as long as there is anything.
    const out = [...t.take.keys()].filter((p) => !this.wholes.has(p) && this.ranges.get(p)![0] <= 0 && !this.isZero(rate, p, 0)).map((p) => op(">", named(p), number(0)));
    const asked = new Map(t.read);
    for (const [p, n] of t.take) if (this.wholes.has(p)) asked.set(p, Math.max(n, asked.get(p) ?? 0));
    return [...out, ...this.tests(t, asked, rate)];
  }

  /** The tests of places that can fail: `asked` tokens have to be there, or fewer than inhibitor arcs and exactly what equal arcs say. */
  private tests(t: PlainTransition, asked: Map<string, number>, rate: Expr): Expr[] {
    const out: Expr[] = [];
    const add = (condition: Expr) => this.formulas.certain(condition) !== true && out.push(condition);
    for (const p of new Set([...asked.keys(), ...t.below.keys()])) {
      const [n, below, equal] = [asked.get(p) ?? 0, t.below.get(p), t.equal.get(p)];
      if (equal !== undefined) add(op("=", named(p), number(equal)));
      if (n > (equal ?? 0) && !(this.wholes.has(p) && this.isZero(rate, p, n - 1))) add(op(">=", named(p), number(n)));
      if (below !== undefined && below <= (equal ?? Infinity)) add(op("<", named(p), number(below)));
    }
    return out;
  }

  /** The rate is 0 as long as a place holds no more than `most` tokens. */
  private isZero(rate: Expr, place: string, most: number): boolean {
    const known = new Map<string, Range>([[place, [0, most]]]);
    const [least, greatest] = this.formulas.range(rate, known);
    return least === 0 && greatest === 0 && this.formulas.finite(rate, known);
  }
}

// ---------------------------------------------------------------------------------------------
// MathML

const SIGNS: Record<string, string> = {
  "+": "plus",
  "-": "minus",
  "*": "times",
  "/": "divide",
  "^": "power",
  "=": "eq",
  "<>": "neq",
  "<": "lt",
  "<=": "leq",
  ">": "gt",
  ">=": "geq",
  and: "and",
  or: "or",
};
/** Signs that take any number of numbers in MathML. */
const CHAINED: ReadonlySet<string> = new Set(["+", "*", "and", "or"]);

const mathEl = (content: XmlEl) => el("math", { xmlns: MATHML }, [content]);
const apply = (sign: string, ...args: XmlEl[]) => el("apply", {}, [el(sign), ...args]);

function mathml(e: Expr): XmlEl {
  switch (e.k) {
    case "num":
      return textEl("cn", decimal(e.v));
    case "bool":
      return el(e.v ? "true" : "false");
    case "id":
      return textEl("ci", ` ${e.name} `);
    case "un":
      return apply(e.op === "not" ? "not" : "minus", mathml(e.e));
    case "bin": {
      const parts = [e.r];
      let l = e.l;
      for (; CHAINED.has(e.op) && l.k === "bin" && l.op === e.op; l = l.l) parts.push(l.r);
      return apply(SIGNS[e.op], ...[...parts, l].reverse().map(mathml));
    }
    case "call": {
      const { name, args } = e;
      if (name === CHOICE) return el("piecewise", {}, [el("piece", {}, [mathml(args[1]), mathml(args[0])]), el("otherwise", {}, [mathml(args[2])])]);
      if (name === CHOOSE) return mathml(chosen(args[0], (args[1] as Extract<Expr, { k: "num" }>).v));
      if (name.startsWith(DEFINED)) return el("apply", {}, [textEl("ci", ` ${name.slice(DEFINED.length)} `), ...args.map(mathml)]);
      if (name === "log2") return apply("log", el("logbase", {}, [textEl("cn", "2")]), mathml(args[0]));
      return apply(MATH_FUNCTIONS[name], ...args.map(mathml));
    }
    case "tuple":
      throw new ExportError("A list of values is not a number.");
  }
}
