// ANDL and CANDL, the abstract net description languages of Snoopy, which Charlie, Marcie and Spike
// read as well. ANDL is for uncoloured nets, CANDL for coloured ones.
//
//   spn [name]                            colspn [name]
//   {                                     {
//   constants:                            constants:
//     parameter:                            parameter:
//       double k = 0.5;                       double k = 0.5;
//   places:                               colorsets:
//     P = 3;                                Dot = {dot};
//     Q{fix} = 1;                           enum Kind = {a,b};
//   transitions:                            Slot = {1..5};
//     stochastic:                           Pair = PROD(Kind,Slot);
//       T                                   Low = Slot[x<3];
//         : [Q >= 1]                      variables:
//         : [P - 1] & [R + 1]               Slot : x;
//         : MassAction(k)                 colorfunctions:
//         ;                                 bool low(Slot x) { x<3 };
//   }                                     places:
//                                           discrete:
//                                             Slot P = 2`1++1`3;
//                                             Slot R = 0`all;
//                                         transitions:
//                                           stochastic:
//                                             T {[low(x)]}
//                                               : [P < {4`x}]
//                                               : [P - {x}] & [R + {x}]
//                                               : [x=1] MassAction(k) ++ [x!=1] MassAction(2 * k)
//                                               ;
//                                         }
//
// The conditions of a transition are its read arcs [P >= n], inhibitor arcs [P < n], equal arcs
// [P = n] and modifier arcs [P]. Its updates are its ordinary arcs [P - n] and [P + n], and [P = n],
// which empties the place first and then puts n there (a reset arc, and an output arc if n is not 0).
//
// Verified against Snoopy's source (export/SP_ExportColPN2ANDL.cpp, sp_core/tools/
// SP_SimpleNetBuilder.cpp, import/SP_ImportANDL.cpp, import/SP_ImportCANDL.cpp) and published files
// (Connolly, Gilbert and Heiner, "From Epidemic to Pandemic Modelling"; the SPC Builder manual).
// UNVERIFIED: the sections functions: and observers: of uncoloured nets, which are written as
//
//   functions:                            observers:
//     hill(S,K,n) = S^n / (K^n + S^n);      place:
//                                             total = A + B;
//
// and that a comment (//) may stand before the type of the net, where Snoopy writes none.

import {
  Arc,
  ArcKind,
  ColourSetDecl,
  Expr,
  Net,
  NetClass,
  Place,
  Transition,
  TransitionKind,
  Value,
  defaultTransitionKind,
  emptyNet,
  isColoured,
  isContinuousPlace,
  parse,
  timeBase,
} from "@pns/core";
import { ColourReader, ColourWriter, typedParams } from "./colour-files";
import { checkDeclarations } from "./native";
import { withoutTime } from "./plain-net";
import { baseSet, colourScope, colourText, functionSignature, productParts, withDots } from "./snoopy-colours";
import { RateInput, fromSnoopyRate, rateInputs } from "./snoopy-rates";
import {
  PLAIN,
  ArcEntry,
  ExportError,
  Names,
  Warn,
  arcsOf,
  assignNames,
  capacitiesOf,
  capacityBounds,
  firingOf,
  gridPosition,
  numberEvaluator,
  parseExpr,
  printExpr,
  requireClass,
  scheduleParts,
  scheduleText,
  splitParams,
  splitTop,
  weightOf,
  withModifierArcs,
} from "./text-common";

const SECTIONS = ["constants", "parameters", "places", "transitions", "observers", "functions", "colorsets", "variables", "colorfunctions"];
const KINDS: TransitionKind[] = ["stochastic", "immediate", "deterministic", "scheduled", "continuous"];

/** Words with a meaning of their own, which a node or a constant cannot have for a name. */
const KEYWORDS: ReadonlySet<string> = new Set([
  ...SECTIONS, ...KINDS, "valuesets", "discrete", "timed", "place", "transition", "fix", "rev", "all", "auto", "dot",
  "int", "double", "bool", "string", "enum", "true", "false", "elemOf", "numOf", "PROD",
  "MassAction", "BioMassAction", "LevelInterpretation", "BioLevelInterpretation", "BinomialCoefficient", "MichaelisMenten",
  "LigandBindingPotential", "ImmediateFiring", "TimedFiring", "FixedTimedFiring_Single", "FixedTimedFiring_Periodic",
  "abs", "acos", "asin", "atan", "ceil", "cos", "exp", "floor", "log", "log10", "max", "min", "pow", "sin", "sqr", "sqrt", "tan",
  "and", "or", "not", "eq", "neq", "lt", "leq", "gt", "geq",
]);

// ---------------------------------------------------------------------------------------------
// Export

/**
 * A P/T, extended, stochastic, continuous or hybrid net as ANDL. Timed and music nets are written as
 * the extended nets they are without time and sounds. `warn` is told what ANDL cannot hold.
 */
export function exportAndl(net: Net, warn: Warn = () => {}): string {
  requireClass(net, "ANDL");
  return new AndlWriter(net, "ANDL", warn).write();
}

/** A coloured net as CANDL. `warn` is told what CANDL cannot hold. */
export function exportCandl(net: Net, warn: Warn = () => {}): string {
  requireClass(net, "CANDL");
  return new AndlWriter(net, "CANDL", warn).write();
}

class AndlWriter {
  private readonly net: Net;
  private readonly coloured: boolean;
  private readonly base: ReturnType<typeof timeBase>;
  private readonly names: Names;
  private readonly colours: ColourWriter;
  private readonly arcs: Map<string, { pre: ArcEntry[]; post: ArcEntry[] }>;
  private readonly inputs: Map<string, RateInput[]>;
  private readonly capacities: Map<string, number>;
  /** A place for each exported name. */
  private readonly placeNamed: Map<string, Place>;
  /** The net has more than ordinary arcs. */
  private extended = false;
  private readonly told = new Set<string>();

  constructor(
    net: Net,
    private readonly format: string,
    private readonly tell: Warn,
  ) {
    this.net = withModifierArcs(net);
    this.coloured = isColoured(net.netClass);
    this.base = timeBase(net.netClass);
    this.names = assignNames(this.net, undefined, KEYWORDS);
    this.colours = new ColourWriter(this.net, this.coloured, (w) => this.warn(w), {
      constant: (n) => this.names.constant.get(n) ?? n,
      any: (n) => this.names.byName.get(n) ?? n,
    });
    this.arcs = arcsOf(this.net, this.names, { modifiers: true });
    this.inputs = rateInputs(this.net);
    this.capacities = capacitiesOf(this.net, this.names);
    this.placeNamed = new Map(this.names.places.map((p) => [this.names.place.get(p.id)!, p]));
  }

  private warn(message: string) {
    if (this.told.has(message)) return;
    this.told.add(message);
    this.tell(message);
  }

  write(): string {
    // The transitions tell whether the net is an extended one, and the colour sets may need variables of their own.
    const transitions = this.transitions();
    const colours = this.coloured ? this.colourSections() : this.functions();
    const name = this.net.name.trim().replace(/[^\w-]+/g, "_") || "net";
    return [
      ...this.droppedNotes(),
      `${this.type()} [${name}]`,
      "{",
      ...this.constants(),
      ...colours,
      "places:",
      ...this.places(),
      "transitions:",
      ...transitions,
      ...this.observers(),
      "}",
      "",
    ].join("\n");
  }

  private type(): string {
    const kinds = new Set(this.names.transitions.map((t) => firingOf(this.net, t).kind));
    let type: string;
    if (this.base === "stochastic") type = kinds.has("deterministic") || kinds.has("scheduled") ? "xspn" : kinds.has("immediate") ? "gspn" : "spn";
    else if (this.base) type = this.base === "continuous" ? "cpn" : "hpn";
    else type = ["pt", "coloured"].includes(this.net.netClass) && !this.extended ? "pn" : "xpn";
    return this.coloured ? `col${type}` : type;
  }

  /** What timed and music nets lose, as comments: neither has a type of its own. */
  private droppedNotes(): string[] {
    const { netClass, transitions } = this.net;
    if (netClass === "timed" || netClass === "music") withoutTime(this.net, this.format, (w) => this.warn(w));
    const count = (n: number, one: string, none: string) => (n ? `the ${one} of ${n} transition${n === 1 ? "" : "s"} were dropped` : `it has no ${none}`);
    if (netClass === "timed") return [`// Timed net exported as an extended Petri net: ${count(transitions.filter((t) => t.interval).length, "firing intervals", "firing intervals")}.`];
    if (netClass === "music") return [`// Music net exported as an extended Petri net: ${count(transitions.filter((t) => t.sound).length, "sounds", "sounds")}.`];
    return [];
  }

  /** A number, a rate or the body of a function; `own` names its parameters. */
  private expression(src: string, what: string, own?: ReadonlySet<string>): string {
    parseExpr(src, what);
    return this.colours.value(src, what, { own });
  }

  /** An expression over colours. */
  private colour(src: string, own: string | undefined, what: string, scope = this.colours.scope): string {
    parseExpr(src, what);
    return candlText(this.colours.colours(src, own, what, scope));
  }

  private constants(): string[] {
    const groups = new Map<string, string[]>();
    for (const c of this.net.declarations.constants) {
      if (this.colours.constants.has(c.name)) continue; // Written as its value wherever it is used.
      const { type, value } = this.colours.constant(c);
      const what = `The value of constant "${c.name}"`;
      const group = (c.group?.trim() || "all").replace(/\W+/g, "_");
      const name = KEYWORDS.has(group) && group !== "all" ? `${group}_` : group;
      // Numbers may have an exponent here, unlike in rates.
      const text = /^[\d.eE+-]+$/.test(value) ? value : this.expression(/^T[FZ]N$/.test(type) ? c.value : value || "0", what);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name)!.push(`    ${type === "int" ? type : "double"} ${this.names.constant.get(c.name)} = ${text};`);
    }
    return ["constants:", ...[...groups].flatMap(([name, lines]) => [`  ${name}:`, ...lines])];
  }

  private functions(): string[] {
    const fns = this.net.declarations.functions ?? [];
    return fns.length ? ["functions:", ...fns.map((f) => `  ${f.name}(${f.params.join(",")}) = ${this.expression(f.body, `The body of function "${f.name}"`, new Set(f.params))};`)] : [];
  }

  private observers(): string[] {
    const out: string[] = [];
    for (const kind of ["place", "transition"] as const) {
      const list = (this.net.declarations.observers ?? []).filter((o) => o.kind === kind);
      if (list.length) out.push(`  ${kind}:`, ...list.map((o) => `    ${o.name} = ${this.expression(o.expression, `The observer "${o.name}"`)};`));
    }
    return out.length ? ["observers:", ...out] : [];
  }

  // -------------------------------------------------------------------------------------------
  // Colours

  private colourSections(): string[] {
    const { colourSets, functions = [] } = this.net.declarations;
    const sets = colourSets.map((c) => {
      // Aliases do not exist in CANDL. The comment lets the import here restore them.
      const note = c.type === "alias" ? ` // alias of ${this.colours.original(c.name)}` : "";
      return `  ${c.type === "enum" ? "enum " : ""}${c.name} = ${this.colourSet(c)};${note}`;
    });
    if (this.names.places.some((p) => !p.colourSet) && !colourSets.some((c) => c.name === "Dot")) sets.unshift("  Dot = {dot};");
    const fns = functions.map((f) => {
      const { returnType, params } = functionSignature(this.net, f);
      const body = this.colour(f.body, undefined, `The body of function "${f.name}"`, colourScope(this.net.declarations, params));
      return `  ${returnType} ${f.name}(${params.map((p) => `${p.type} ${p.name}`).join(", ")}) { ${body} };`;
    });
    return ["colorsets:", ...sets, "variables:", ...this.colours.variables.map((v) => `  ${v.colourSet} : ${v.name};`), "colorfunctions:", ...fns];
  }

  private colourSet(c: ColourSetDecl): string {
    const parts = (c.components ?? []).map((name) => this.colours.original(name));
    switch (c.type) {
      case "dot":
        return "{dot}";
      case "enum":
        return `{${(c.values ?? []).join(",")}}`;
      case "string":
        return `{${(c.values ?? []).map((v) => `"${v}"`).join(",")}}`;
      case "bool":
        return "{false,true}";
      case "int":
        if ((c.min ?? 0) < 0) this.warn(`Colours are never negative in CANDL: other tools may not read the colour set "${c.name}", which starts at ${c.min}.`);
        return `{${c.min ?? 0}..${c.max ?? c.min ?? 0}}`;
      case "product":
        return `PROD(${parts.join(",")})`;
      case "union":
        throw new ExportError(`CANDL has no union colour sets ("${c.name}"); Snoopy cannot export them either.`);
      case "alias":
        if (!this.net.declarations.colourSets.some((x) => x.name === parts[0])) throw new ExportError(`The alias colour set "${c.name}" refers to an unknown colour set.`);
        return `${this.colours.original(c.name)}[true]`;
      case "subset":
        if (!this.net.declarations.colourSets.some((x) => x.name === parts[0])) throw new ExportError(`The subset colour set "${c.name}" refers to an unknown colour set.`);
        return `${parts[0]}[${candlText(this.colours.condition(c) ?? this.listed(c, parts[0]))}]`;
    }
  }

  /** The condition that names the colours of a subset one by one, for one that variables cannot say otherwise. */
  private listed(c: ColourSetDecl, parent: string): string {
    const parts = productParts(parent, this.colours.scope);
    const count = new Map<string, number>();
    const variables = parts?.map((set) => {
      const n = (count.get(set) ?? 0) + 1;
      count.set(set, n);
      return this.colours.variablesOf(set, n)[n - 1];
    });
    const colour = (v: Value) => {
      const t = colourText(v);
      return this.colours.colours(t, undefined, `The colour set "${c.name}"`);
    };
    const terms = this.colours.coloursOf(c.name).map((v) =>
      variables && Array.isArray(v) ? v.map((x, i) => `${variables[i]} = ${colour(x)}`).join(" & ") : `${this.colours.variablesOf(parent, 1)[0]} = ${colour(v)}`,
    );
    return terms.join(" | ") || "false";
  }

  // -------------------------------------------------------------------------------------------
  // Places

  private places(): string[] {
    const discrete: string[] = [];
    const continuous: string[] = [];
    // Only these nets sort their places.
    const sorted = this.coloured || this.base === "hybrid" || this.base === "continuous";
    for (const p of this.names.places) {
      const name = `${this.names.place.get(p.id)}${p.fixed && this.base ? "{fix}" : ""}`;
      const line = this.coloured
        ? `${p.colourSet ?? "Dot"} ${name} = ${this.marking(p)};`
        : `${name} = ${this.expression(p.marking.trim() || "0", `The marking of "${p.name}"`)};`;
      (isContinuousPlace(this.net, p) ? continuous : discrete).push(sorted ? `    ${line}` : `  ${line}`);
    }
    if (!sorted) return discrete;
    return [...(discrete.length ? ["  discrete:", ...discrete] : []), ...(continuous.length ? ["  continuous:", ...continuous] : [])];
  }

  private marking(p: Place): string {
    if (p.marking.trim()) parseExpr(p.marking, `The marking of "${p.name}"`);
    const terms = this.colours.marking(p).map(({ colours, count }) => `${/^[\w.]+$/.test(count) ? count : `(${count})`}\`${colours}`);
    return candlText(terms.join("++")) || "0`all";
  }

  // -------------------------------------------------------------------------------------------
  // Transitions

  private transitions(): string[] {
    const byKind = new Map<TransitionKind | "plain", string[]>();
    if (this.capacities.size && this.coloured) this.warn("CANDL has no place capacities; they were dropped.");
    for (const t of this.names.transitions) {
      const { kind, rate } = firingOf(this.net, t);
      const group = this.base ? (kind ?? "stochastic") : "plain";
      if (this.base === "continuous" && group !== "continuous") throw new ExportError(`${this.format} continuous nets only have continuous transitions; "${t.name}" is ${group}.`);
      const indent = this.base ? "    " : "  ";
      const { conditions, updates } = this.conditionsAndUpdates(t, group === "continuous");
      const guard = this.coloured && t.guard?.trim() ? this.colour(t.guard, undefined, `The guard of "${t.name}"`) : "true";
      const lines = [`${this.names.transition.get(t.id)}${guard === "true" ? "" : ` {[${guard}]}`}`, `  : ${conditions.join(" & ")}`, `  : ${updates.join(" & ")}`];
      if (group !== "plain") lines.push(`  : ${this.rate(t, group, rate)}`);
      lines.push("  ;");
      if (!byKind.has(group)) byKind.set(group, []);
      byKind.get(group)!.push(...lines.map((l) => indent + l));
    }
    return byKind.get("plain") ?? KINDS.flatMap((k) => (byKind.has(k) ? [`  ${k}:`, ...byKind.get(k)!] : []));
  }

  private rate(t: Transition, kind: TransitionKind, rate: string): string {
    if (kind === "scheduled") return scheduleParts(rate).map((x) => this.expression(x, `The schedule of "${t.name}"`)).join(", ");
    const what = `The rate of "${t.name}"`;
    const src = rate || (kind === "immediate" || kind === "deterministic" ? "1" : "MassAction(1)");
    parseExpr(src, what);
    return this.colours
      .rate(src, what, this.inputs.get(t.id))
      .map((r) => `${r.condition === undefined ? "" : `[${candlText(r.condition)}] `}${r.value}`)
      .join(" ++ ");
  }

  private conditionsAndUpdates(t: Transition, flows: boolean): { conditions: string[]; updates: string[] } {
    const arcs = this.arcs.get(t.id)!;
    const conditions: string[] = [];
    const updates: string[] = [];
    const bounds = this.coloured || flows ? new Map<string, string>() : capacityBounds(this.capacities, arcs, (src) => this.constant(src));
    for (const place of new Set([...arcs.pre, ...arcs.post].map((e) => e.place))) {
      const p = this.placeNamed.get(place)!;
      const pre = (kind: ArcKind) => arcs.pre.filter((e) => e.place === place && e.arc.kind === kind).map((e) => e.arc);
      const post = arcs.post.filter((e) => e.place === place).map((e) => e.arc);
      let bound = bounds.get(place);
      if (bound !== undefined && isContinuousPlace(this.net, p)) {
        this.warn(`${this.format} has no place capacities; those of continuous places were dropped.`);
        bound = undefined;
      }
      const own = this.coloured ? this.colouredArcs(t, p, place, pre, post) : this.plainArcs(t, p, place, pre, post, bound, flows);
      conditions.push(...own.conditions);
      updates.push(...own.updates);
      if (own.conditions.length || pre("reset").length) this.extended = true;
    }
    return { conditions, updates };
  }

  private constant = (() => {
    let evaluate: ReturnType<typeof numberEvaluator> | undefined;
    return (src: string): number | undefined => {
      try {
        return (evaluate ??= numberEvaluator(this.net))(src, "A weight");
      } catch {
        return undefined;
      }
    };
  })();

  /** Several arcs of one kind between the same two nodes as one: other tools keep only one of them. */
  private merged(weights: string[], how: "+" | "max" | "min", what: string): string | undefined {
    if (weights.length < 2) return weights[0];
    if (weights.every((w) => /^\d+(\.\d+)?$/.test(w))) {
      const numbers = weights.map(Number);
      return String(how === "+" ? numbers.reduce((a, b) => a + b) : Math[how](...numbers));
    }
    const es = weights.map((w) => parseExpr(w, what));
    return printExpr(es.reduce((l, r) => (how === "+" ? { k: "bin", op: "+", l, r } : { k: "call", name: how, args: [l, r] })), PLAIN);
  }

  /** The conditions and updates of a transition on one place; `bound` comes from the capacity of the place. */
  private plainArcs(t: Transition, p: Place, place: string, pre: (kind: ArcKind) => Arc[], post: Arc[], bound: string | undefined, flows: boolean): { conditions: string[]; updates: string[] } {
    const what = `The weight of an arc between "${p.name}" and "${t.name}"`;
    const term = (sign: string, w: string) => `[${place} ${sign} ${this.expression(w, what)}]`;
    const conditions: string[] = [];
    const read = this.merged(pre("read").map(weightOf), "max", what);
    // An inhibitor arc of weight 0 has no effect here, but would block the transition for ever there.
    const inhibitors = pre("inhibitor").map(weightOf).filter((w) => this.constant(w) !== 0);
    const least = this.merged(bound === undefined ? inhibitors : [...inhibitors, bound], "min", what);
    if (read !== undefined) conditions.push(term(">=", read));
    if (least !== undefined) conditions.push(term("<", least));
    const equal = pre("equal").map(weightOf);
    // Snoopy makes a read and an inhibitor arc of the same weight from [P = n], and the transition never fires.
    if (equal.length === 1 && !conditions.length && !flows && !isContinuousPlace(this.net, p)) conditions.push(term(">=", equal[0]), term("<", printExpr(oneMore(parseExpr(equal[0], what)), PLAIN)));
    else conditions.push(...equal.map((w) => term("=", w)));
    const less = this.merged(pre("normal").map(weightOf), "+", what);
    const more = this.merged(post.map(weightOf), "+", what);
    const updates: string[] = [];
    if (less !== undefined) updates.push(term("-", less));
    if (pre("reset").length) updates.push(term("=", more ?? "0"));
    else if (more !== undefined) updates.push(term("+", more));
    if (!conditions.length && !updates.length && pre("modifier").length) conditions.push(`[${place}]`);
    return { conditions, updates };
  }

  private colouredArcs(t: Transition, p: Place, place: string, pre: (kind: ArcKind) => Arc[], post: Arc[]): { conditions: string[]; updates: string[] } {
    const set = p.colourSet ?? "Dot";
    const { scope } = this.colours;
    const what = `The inscription of an arc between "${p.name}" and "${t.name}"`;
    // What a reset or modifier arc without an inscription stands for.
    const every = (baseSet(set, scope)?.type ?? "dot") === "dot" ? "dot" : `all(${set})`;
    const inscription = (a: Arc) => withDots(a.inscription.trim() || (a.kind === "reset" || a.kind === "modifier" ? every : "1"), set, scope);
    const term = (sign: string, src: string) => `[${place} ${sign} {${this.colour(src, set, what)}}]`;
    const conditions = pre("read").map((a) => term(">=", inscription(a)));
    for (const a of pre("inhibitor")) {
      const count = this.single(inscription(a), what)?.count;
      if (!count || this.constant(printExpr(count, PLAIN)) !== 0) conditions.push(term("<", inscription(a)));
    }
    const equal = pre("equal").map(inscription);
    const one = equal.length === 1 && !conditions.length && !isContinuousPlace(this.net, p) ? this.single(equal[0], what) : undefined;
    if (one) conditions.push(term(">=", equal[0]), term("<", printExpr({ k: "bin", op: "`", l: oneMore(one.count), r: one.colour }, PLAIN)));
    else conditions.push(...equal.map((src) => term("=", src)));
    const updates: string[] = [];
    if (pre("normal").length) updates.push(term("-", pre("normal").map(inscription).join(" ++ ")));
    for (const a of pre("reset")) updates.push(term("=", inscription(a)));
    if (post.length) updates.push(term("+", post.map(inscription).join(" ++ ")));
    // Snoopy only keeps a modifier arc of a coloured net if it names colours. To ask for none of them does.
    if (!conditions.length && !updates.length) for (const a of pre("modifier")) conditions.push(term(">=", noneOf(parseExpr(inscription(a), what))));
    return { conditions, updates };
  }

  /** The count and the colour of an inscription that names only one colour, or all() of them. */
  private single(src: string, what: string): { count: Expr; colour: Expr } | undefined {
    const e = parseExpr(src, what);
    const [count, colour]: [Expr, Expr] = e.k === "bin" && e.op === "`" ? [e.l, e.r] : [{ k: "num", v: 1 }, e];
    const one = colour.k === "call" ? colour.name !== "when" && !this.colours.functions.has(colour.name) : colour.k !== "bin" && colour.k !== "un";
    return one ? { count, colour } : undefined;
  }
}

function oneMore(e: Expr): Expr {
  return e.k === "num" ? { k: "num", v: e.v + 1 } : { k: "bin", op: "+", l: e, r: { k: "num", v: 1 } };
}

/** An inscription with the same colours but no tokens. */
function noneOf(e: Expr): string {
  const zero = (x: Expr): Expr => {
    if (x.k === "bin" && x.op === "++") return { ...x, l: zero(x.l), r: zero(x.r) };
    if (x.k === "call" && x.name === "when" && x.args.length === 2) return { ...x, args: [x.args[0], zero(x.args[1])] };
    return { k: "bin", op: "`", l: { k: "num", v: 0 }, r: x.k === "bin" && x.op === "`" ? x.r : x };
  };
  return printExpr(zero(e), PLAIN);
}

/** Text of a Snoopy file as CANDL has it: all for all(), != for <>. */
function candlText(s: string): string {
  return s.replace(/"[^"]*"|\ball\(\)|<>/g, (m) => (m === "all()" ? "all" : m === "<>" ? "!=" : m));
}

// ---------------------------------------------------------------------------------------------
// Import

export interface AndlImportResult {
  net: Net;
  warnings: string[];
}

const TYPES: Record<string, NetClass> = {
  pn: "pt",
  xpn: "xpt",
  tpn: "timed",
  spn: "stochastic",
  xspn: "stochastic",
  gspn: "stochastic",
  xgspn: "stochastic",
  cpn: "continuous",
  hpn: "hybrid",
  colpn: "coloured",
  colxpn: "coloured",
  colspn: "colouredStochastic",
  colxspn: "colouredStochastic",
  colgspn: "colouredStochastic",
  colxgspn: "colouredStochastic",
  colcpn: "colouredContinuous",
  colhpn: "colouredHybrid",
};

/** The labels inside a section. In the sections of constants any word is one, the name of a group. */
const LABELS: Record<string, string[]> = {
  places: ["discrete", "continuous"],
  transitions: [...KINDS, "timed"],
  observers: ["place", "transition"],
};

/** What stands before a ";", with the label it stands under. */
interface Statement {
  text: string;
  label?: string;
  line: number;
}

/**
 * Reads ANDL and CANDL (see the head of this file). The nodes are laid out on a grid, as these files
 * have no positions. Throws an error with the number of the line for text that is neither.
 */
export function importAndl(text: string): AndlImportResult {
  return new AndlReader(text).read();
}

class AndlReader {
  private readonly src: string;
  private readonly warnings: string[] = [];
  /** Aliases that exportCandl wrote as subsets, from its comments. */
  private readonly aliases = new Map<string, string>();
  private pos = 0;
  private net = emptyNet("pt");
  private coloured = false;
  private base: ReturnType<typeof timeBase> = null;
  private reader!: ColourReader;
  private readonly placeNamed = new Map<string, Place>();
  private readonly variables = new Set<string>();
  private arcCount = 0;

  constructor(text: string) {
    for (const m of text.matchAll(/^[ \t]*(?:\w+[ \t]+)?([A-Za-z_]\w*)[ \t]*=[^\n]*;[ \t]*\/\/[ \t]*alias of[ \t]+([A-Za-z_]\w*)/gm)) this.aliases.set(m[1], m[2]);
    // Comments become blanks, so that the numbers of the lines stay right.
    this.src = text.replace(/"[^"\n]*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => (m[0] === '"' ? m : m.replace(/[^\n]/g, " ")));
  }

  private fail(message: string, line = this.line()): never {
    throw new Error(`ANDL, line ${line}: ${message}`);
  }

  private line(pos = this.pos): number {
    let n = 1;
    for (let i = this.src.indexOf("\n"); i >= 0 && i < pos; i = this.src.indexOf("\n", i + 1)) n++;
    return n;
  }

  private warn(message: string) {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  /** The match of a sticky pattern at the current position. */
  private peek(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.pos;
    return pattern.exec(this.src);
  }

  private take(pattern: RegExp): RegExpExecArray | null {
    const m = this.peek(pattern);
    if (m) this.pos += m[0].length;
    return m;
  }

  private expect(c: string) {
    this.take(/\s+/y);
    if (this.src[this.pos] !== c) this.fail(`expected "${c}"`);
    this.pos++;
  }

  /** The text up to a character outside all brackets and quotes. */
  private until(stop: string): string {
    const start = this.pos;
    let depth = 0;
    let quoted = false;
    for (; this.pos < this.src.length; this.pos++) {
      const c = this.src[this.pos];
      if (c === '"') quoted = !quoted;
      if (quoted) continue;
      if (depth === 0 && (c === stop || c === "}")) break;
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth--;
    }
    return this.src.slice(start, this.pos).trim();
  }

  read(): AndlImportResult {
    this.take(/\s+/y);
    const type = this.take(/[A-Za-z_]\w*/y)?.[0];
    if (!type) this.fail("expected the type of the net, such as pn, xpn, spn, cpn, hpn or colspn");
    const netClass = TYPES[type];
    if (!netClass) this.fail(`unknown net type "${type}"; expected one of ${Object.keys(TYPES).join(", ")}`);
    this.net = emptyNet(netClass);
    this.coloured = isColoured(netClass);
    this.base = timeBase(netClass);
    const { declarations: d } = this.net;
    d.colourSets.length = 0; // The file declares every colour set itself.
    this.reader = new ColourReader(this.net, (w) => this.warn(w));
    if (netClass === "timed") this.warn("ANDL has no firing intervals: every transition of the time net got the interval 0 to infinity.");
    this.take(/\s+/y);
    const name = this.take(/\[([^\]\n]*)\]/y)?.[1].trim();
    if (name) this.net.name = name;
    this.expect("{");

    const sections = this.sections();
    const statements = (...names: string[]) => names.flatMap((n) => sections.get(n) ?? []);
    for (const s of statements("constants", "parameters")) this.constant(s);
    for (const s of statements("variables")) this.variable(s);
    for (const s of statements("colorsets")) this.colourSet(s);
    this.reader.declared();
    for (const s of statements("functions", "colorfunctions")) this.function(s);
    for (const s of statements("places")) this.place(s);
    const transitions = new Set<string>();
    for (const s of statements("transitions")) this.transition(s, transitions);
    const declared = new Set((d.functions ?? []).map((f) => f.name));
    for (const s of statements("observers")) {
      const m = /^([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/.exec(s.text);
      if (!m) this.fail(`cannot read the observer "${s.text}"`, s.line);
      (d.observers ??= []).push({ name: m[1], kind: s.label === "transition" ? "transition" : "place", expression: fromSnoopyRate(m[2], { declared }) });
    }

    if (!this.coloured) {
      const inputs = rateInputs(this.net);
      for (const t of this.net.transitions) if (t.rate && t.kind !== "scheduled") t.rate = fromSnoopyRate(t.rate, { declared, inputs: inputs.get(t.id) });
    }
    if (this.net.netClass === "pt" && this.net.arcs.some((a) => a.kind !== "normal")) this.net.netClass = "xpt";
    if (this.net.places.some((p) => p.colourSet === "Dot") && !d.colourSets.some((c) => c.name === "Dot")) d.colourSets.unshift({ name: "Dot", type: "dot" });
    try {
      checkDeclarations(this.net);
    } catch (e) {
      throw new Error(`ANDL: ${(e as Error).message}`);
    }
    return { net: this.net, warnings: this.warnings };
  }

  /** The statements of each section. */
  private sections(): Map<string, Statement[]> {
    const out = new Map<string, Statement[]>();
    let section: string | undefined;
    let label: string | undefined;
    let line = this.line();
    let counted = this.pos;
    for (;;) {
      this.take(/\s+/y);
      if (this.take(/\}/y)) return out;
      // Transitions have their name on a line of its own, so the colon must follow a label at once.
      const word = this.peek(/([A-Za-z_]\w*)[ \t]*:(?!=)/y);
      if (word && SECTIONS.includes(word[1])) {
        section = word[1];
        label = undefined;
      } else if (!section) this.fail("expected a section such as constants:, places: or transitions:");
      else if (word && (section === "constants" || section === "parameters" || LABELS[section]?.includes(word[1]))) label = word[1];
      else if (word && section !== "variables" && section !== "transitions") this.fail(`unknown section "${word[1]}:"`);
      else {
        // The names of the sets of values, if the constants have more than one value.
        if (this.take(/valuesets\s*\[[^\]]*\]\s*;?/y)) continue;
        for (let i = this.src.indexOf("\n", counted); i >= 0 && i < this.pos; i = this.src.indexOf("\n", i + 1)) line++;
        counted = this.pos;
        const text = this.until(";");
        if (!text && this.pos >= this.src.length) this.fail('expected "}"');
        this.expect(";");
        if (!out.has(section)) out.set(section, []);
        if (text) out.get(section)!.push({ text, line, ...(label && { label }) });
        continue;
      }
      this.pos += word![0].length;
    }
  }

  private constant({ text, label, line }: Statement) {
    const m = /^([A-Za-z_]\w*)\s+([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/.exec(text);
    if (!m) this.fail(`cannot read the constant "${text}"`, line);
    let value = m[3].trim();
    const sets = /^\[([\s\S]*)\]$/.exec(value);
    if (sets) {
      const values = splitTop(sets[1], ":").map((v) => v.trim());
      if (values.slice(1).some((v) => v !== "")) this.warn("Constants with several values were imported with the first one only.");
      value = values.find((v) => v !== "") ?? "0";
    }
    this.net.declarations.constants.push({
      name: m[2],
      value: this.coloured ? this.reader.constantValue(value, m[1]) : value,
      ...(label && label !== "all" && { group: label }),
    });
  }

  private variable({ text, line }: Statement) {
    const m = /^([A-Za-z_]\w*)\s*:\s*([A-Za-z_][\w\s,]*)$/.exec(text);
    if (!m) this.fail(`cannot read the variable "${text}"`, line);
    for (const name of m[2].split(",").map((v) => v.trim()).filter(Boolean)) {
      this.net.declarations.variables.push({ name, colourSet: m[1] });
      this.variables.add(name);
    }
  }

  private colourSet({ text, line }: Statement) {
    const sets = this.net.declarations.colourSets;
    const m = /^(?:([A-Za-z_]\w*)\s+)?([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/.exec(text);
    if (!m) this.fail(`cannot read the colour set "${text}"`, line);
    const [, keyword = "", name, definition] = m;
    if (sets.some((c) => c.name === name)) this.fail(`the colour set "${name}" is declared twice.`, line);
    const known = (set: string) => sets.some((c) => c.name === set);
    const alias = this.aliases.get(name) ?? (/^[A-Za-z_]\w*$/.test(definition) ? definition : undefined);
    if (alias !== undefined && known(alias)) {
      sets.push({ name, type: "alias", components: [alias] });
      return;
    }
    const parts = /^(PROD|UNION)\s*\(([\s\S]*)\)$/i.exec(definition) ?? (/^\w+(\s*\+\s*\w+)+$/.test(definition) ? ["", "UNION", definition.replace(/\+/g, ",")] : undefined);
    if (parts) {
      this.reader.colourSet(name, parts[1].toUpperCase() === "PROD" ? "product" : "union", parts[2]);
      return;
    }
    const subset = /^([A-Za-z_]\w*)\s*\[([\s\S]*)\]$/.exec(definition);
    if (subset) {
      if (!known(subset[1])) this.fail(`the colour set "${name}" is taken from the unknown colour set "${subset[1]}"`, line);
      // Older versions of Donwinne wrote the condition as it is here.
      if (/\bcomponent\s*\(/.test(subset[2])) sets.push({ name, type: "subset", components: [subset[1]], predicate: subset[2].trim() });
      else this.reader.colourSet(name, subset[1], definition);
      return;
    }
    const colours = /^\{([\s\S]*)\}$/.exec(definition)?.[1].trim();
    if (colours === undefined) this.fail(`cannot read the definition of the colour set "${name}": ${definition}`, line);
    const listed = splitTop(colours, ",").map((v) => v.trim());
    const all = (pattern: RegExp) => listed.every((v) => pattern.test(v));
    const type = ["dot", "enum", "int", "bool", "string"].includes(keyword.toLowerCase())
      ? keyword.toLowerCase()
      : colours === "dot"
        ? "dot"
        : all(/^".*"$/)
          ? "string"
          : all(/^(true|false)$/)
            ? "bool"
            : all(/^[+-]?\d+$|\.\./)
              ? "int"
              : "enum";
    this.reader.colourSet(name, type, colours.replace(/\s*\.\.\s*/g, "-"));
  }

  private function({ text, line }: Statement) {
    const m = /^(?:([A-Za-z_]\w*)\s+)?([A-Za-z_]\w*)\s*\(([^()]*)\)\s*(?:=\s*([\s\S]+)|\{([\s\S]*)\})$/.exec(text);
    if (!m) this.fail(`cannot read the function "${text}"`, line);
    const [, type = "double", name, list] = m;
    const body = (m[4] ?? m[5]).trim().replace(/;$/, "");
    const fns = (this.net.declarations.functions ??= []);
    if (!this.coloured) {
      fns.push({ name, params: splitParams(list), body: fromSnoopyRate(body, { declared: new Set() }) });
      return;
    }
    const params = typedParams(list);
    const real = !/^(int|bool)$/.test(type) && !this.net.declarations.colourSets.some((c) => c.name === type);
    fns.push({ name, params: params.map((p) => p.name), body: this.reader.colours(body, { real }, `The function "${name}"`, colourScope(this.net.declarations, params)) });
  }

  private place({ text, label, line }: Statement) {
    const m = /^([A-Za-z_]\w*)(?:\s+([A-Za-z_]\w*))?\s*(\{[^{}]*\})?\s*(?:=\s*([\s\S]+))?$/.exec(text);
    if (!m) this.fail(`cannot read the place "${text}"`, line);
    if (!this.coloured && m[2]) this.fail(`"${m[1]}" looks like a coloured place ("ColourSet name = marking;"), but the net type is not coloured.`, line);
    if (this.coloured && !m[2]) this.fail(`the place "${m[1]}" has no colour set`, line);
    const name = m[2] ?? m[1];
    if (this.placeNamed.has(name)) this.fail(`the place "${name}" is declared twice.`, line);
    const { places } = this.net;
    const p: Place = { id: `p${places.length}`, name, ...gridPosition(places.length), marking: "" };
    if (label === "continuous" && this.base === "hybrid") p.continuous = true;
    if (m[3]?.includes("fix")) p.fixed = true;
    const marking = (m[4] ?? "").trim();
    if (this.coloured) {
      p.colourSet = m[1];
      const rows = splitTop(marking, "++").map((term) => {
        // [condition]count`(variables), or count`colour, or just a colour.
        const condition = /^\s*\[([\s\S]*)\]\s*([^\]]*)$/.exec(term);
        const parts = splitTop(condition ? condition[2] : term, "`").map((x) => x.trim());
        const [count, colour] = parts.length > 1 ? parts : ["1", parts[0]];
        return condition ? { colours: condition[1], count, tuple: colour } : { colours: colour, count, tuple: "" };
      });
      if (marking) p.marking = this.dots(this.reader.marking(name, m[1], isContinuousPlace(this.net, p), rows), m[1]);
    } else if (marking !== "0") p.marking = marking;
    places.push(p);
    this.placeNamed.set(name, p);
  }

  /** n`dot as n, for places that hold black tokens. */
  private dots(text: string, set: string): string {
    if ((baseSet(set, this.reader.scope)?.type ?? "dot") !== "dot") return text;
    const m = /^(?:([\w.]+)`)?dot$/.exec(text.trim());
    return m ? (m[1] ?? "1") : text;
  }

  private transition({ text, label, line }: Statement, known: Set<string>) {
    const [head, conditions = "", updates = "", ...rest] = splitTop(text, ":");
    const m = /^([A-Za-z_]\w*)\s*(?:\{([\s\S]*)\})?$/.exec(head.trim());
    if (!m) this.fail(`cannot read the transition "${head.trim()}"`, line);
    const name = m[1];
    if (known.has(name)) this.fail(`the transition "${name}" is declared twice.`, line);
    known.add(name);
    const { transitions } = this.net;
    const at = gridPosition(transitions.length);
    const t: Transition = { id: `t${transitions.length}`, name, x: at.x + 60, y: at.y + 60 };
    transitions.push(t);
    const kind: TransitionKind | undefined = !this.base ? undefined : this.base === "continuous" ? "continuous" : label === "timed" ? "deterministic" : ((label as TransitionKind) ?? "stochastic");
    if (kind && kind !== defaultTransitionKind(this.net.netClass)) t.kind = kind;
    const attributes = m[2] ?? "";
    const guards = [...splitTop(attributes, ",").flatMap((x) => /^\s*\[([\s\S]*)\]\s*$/.exec(x)?.[1] ?? [])];
    if (/\brev\b/.test(attributes.replace(/\[[\s\S]*\]/, ""))) this.warn("Reversible transitions ({rev}) were imported in their forward direction only.");
    const own: Arc[] = [];
    const arc = (p: Place, kind: ArcKind, inscription: string, output = false) => {
      own.push({ id: `a${this.arcCount++}`, source: output ? t.id : p.id, target: output ? p.id : t.id, kind, inscription });
    };
    const terms = (list: string, what: string) =>
      splitTop(list, "&").map((x) => x.trim()).filter(Boolean).map((x) => {
        const inside = /^\[([\s\S]*)\]$/.exec(x)?.[1];
        if (inside === undefined) this.fail(`cannot read the ${what} "${x}" of "${name}".`, line);
        return { text: x, inside: inside.trim() };
      });
    for (const c of terms(conditions, "condition")) {
      const test = /^([A-Za-z_]\w*)\s*(?:(>=|<=|<|=|>)\s*([\s\S]+))?$/.exec(c.inside);
      const p = test && !this.variables.has(test[1]) ? this.placeNamed.get(test[1]) : undefined;
      if (this.coloured && !p) guards.push(c.inside);
      else if (!test) this.fail(`cannot read the condition "${c.text}" of "${name}".`, line);
      else if (!p) this.fail(`the condition "${c.text}" of "${name}" uses the unknown place "${test[1]}".`, line);
      else this.condition(p, t, test[2], test[3] ?? "", arc);
    }
    for (const u of terms(updates, "update")) {
      const change = /^([A-Za-z_]\w*)\s*([-+=])\s*([\s\S]+)$/.exec(u.inside);
      if (!change) this.fail(`cannot read the update "${u.text}" of "${name}".`, line);
      const p = this.placeNamed.get(change[1]);
      if (!p) this.fail(`the update "${u.text}" of "${name}" uses the unknown place "${change[1]}".`, line);
      const w = change[3].trim();
      if (change[2] === "-") arc(p, "normal", this.weight(w, p, t));
      else if (change[2] === "+") arc(p, "normal", this.weight(w, p, t), true);
      else if (this.coloured) arc(p, "reset", this.colours(w, p, t));
      else {
        arc(p, "reset", "");
        if (w !== "0") arc(p, "normal", w, true);
      }
    }
    this.net.arcs.push(...this.withEqualArcs(own, kind));
    if (this.coloured) {
      const guard = guards.map((g) => this.reader.colours(g, {}, `The guard of "${name}"`)).filter((g) => g !== "" && g !== "true");
      if (guard.length) t.guard = guard.length === 1 ? guard[0] : guard.map((g) => `(${g})`).join(" & ");
    }
    const rate = rest.join(":").trim();
    if (!rate) return;
    if (!this.base) this.warn("Functions on transitions of an untimed net were ignored.");
    else t.rate = this.rate(rate, name, kind === "scheduled");
  }

  /** A condition as an arc; one without a comparison is a modifier arc. */
  private condition(p: Place, t: Transition, test: string | undefined, text: string, arc: (p: Place, kind: ArcKind, inscription: string) => void) {
    if (!test) return arc(p, "modifier", "");
    const w = this.weight(text, p, t);
    if (test === ">=" || test === "<" || test === "=") {
      const colours = this.coloured && test === ">=" && this.base ? someOf(w) : undefined;
      if (colours !== undefined) return arc(p, "modifier", this.dots(colours, p.colourSet!) === "1" || /^all\(\w*\)$/.test(colours) ? "" : colours);
      return arc(p, test === ">=" ? "read" : test === "<" ? "inhibitor" : "equal", w);
    }
    const more = /^\d+$/.test(w) ? String(Number(w) + 1) : `${w} + 1`;
    arc(p, test === ">" ? "read" : "inhibitor", more);
  }

  /** The weight or the inscription of an arc. */
  private weight(text: string, p: Place, t: Transition): string {
    if (!this.coloured) return text.trim();
    const inside = /^\{([\s\S]*)\}$/.exec(text.trim())?.[1] ?? text;
    return this.dots(this.reader.colours(inside, { own: p.colourSet, realAmounts: isContinuousPlace(this.net, p) }, `The inscription of an arc between "${p.name}" and "${t.name}"`), p.colourSet!);
  }

  /** The colours that a reset arc takes away; empty for all of them. */
  private colours(text: string, p: Place, t: Transition): string {
    if (text === "0") return "";
    const colours = this.weight(text, p, t);
    return colours === `all(${p.colourSet})` || (colours === "1" && this.dots("dot", p.colourSet!) === "1") ? "" : colours;
  }

  /** At least n and less than n + 1 tokens are exactly n on a discrete place. */
  private withEqualArcs(arcs: Arc[], kind: TransitionKind | undefined): Arc[] {
    if (kind === "continuous") return arcs;
    const tests = new Map<string, Arc[]>();
    for (const a of arcs) if (["read", "inhibitor", "equal"].includes(a.kind)) tests.set(a.source, [...(tests.get(a.source) ?? []), a]);
    const dropped = new Set<Arc>();
    for (const [place, own] of tests) {
      const [read, inhibitor] = [own.find((a) => a.kind === "read"), own.find((a) => a.kind === "inhibitor")];
      if (own.length !== 2 || !read || !inhibitor || isContinuousPlace(this.net, this.net.places.find((p) => p.id === place)!)) continue;
      if (!isOneMore(read.inscription, inhibitor.inscription)) continue;
      read.kind = "equal";
      dropped.add(inhibitor);
    }
    return arcs.filter((a) => !dropped.has(a));
  }

  private rate(text: string, transition: string, scheduled: boolean): string | undefined {
    const what = `the rate of "${transition}"`;
    const rows = (this.coloured ? splitTop(text, "++") : [text]).map((term) => {
      const m = this.coloured ? /^\s*\[/.test(term) && splitCondition(term.trim()) : undefined;
      return m || { condition: "", value: term };
    });
    // In uncoloured nets the arcs count too: see read().
    if (!scheduled) return this.coloured ? this.reader.rate(what, rows) : text.trim() || undefined;
    if (rows.length > 1) this.warn(`Only the first schedule of "${transition}" was imported: here all colours have the same one.`);
    const [begin, repetition = "0", end = "_SimEnd"] = splitTop(rows[0].value, ",");
    return scheduleText(begin, repetition, end);
  }
}

/** "[condition] value" in its two parts. */
function splitCondition(text: string): { condition: string; value: string } | undefined {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "[") depth++;
    else if (text[i] === "]" && --depth === 0) return { condition: text.slice(1, i), value: text.slice(i + 1) };
  }
  return undefined;
}

/** The colours of an inscription that asks for 0 of each; undefined for any other. */
function someOf(inscription: string): string | undefined {
  let zero = true;
  const colours = (e: Expr): Expr => {
    if (e.k === "bin" && e.op === "++") return { ...e, l: colours(e.l), r: colours(e.r) };
    if (e.k === "call" && e.name === "when" && e.args.length === 2) return { ...e, args: [e.args[0], colours(e.args[1])] };
    if (e.k === "bin" && e.op === "`" && e.l.k === "num" && e.l.v === 0) return e.r;
    zero = false;
    return e;
  };
  try {
    const e = parse(inscription);
    if (e.k === "num" && e.v === 0) return "dot";
    const out = printExpr(colours(e), PLAIN);
    return zero ? out : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `b` asks for one token more than `a` of the same colour. */
function isOneMore(a: string, b: string): boolean {
  const parts = (src: string): [Expr, string] => {
    const e = parse(src);
    return e.k === "bin" && e.op === "`" ? [e.l, printExpr(e.r, PLAIN)] : [e, ""];
  };
  try {
    const [n, colour] = parts(a);
    const [m, other] = parts(b);
    if (colour === other) return printExpr(oneMore(n), PLAIN) === printExpr(m, PLAIN);
    // A colour without a count is one of it.
    return !colour && m.k === "num" && m.v === 2 && printExpr(parse(a), PLAIN) === other;
  } catch {
    return false;
  }
}
