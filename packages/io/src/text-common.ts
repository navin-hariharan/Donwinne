// Helpers shared by the text exporters (ANDL, LoLA, TINA, APNN, PRISM, SBML, CSV, INA, PROD, Maria, PEP).

import {
  Arc,
  EvalEnv,
  Expr,
  Net,
  NetClass,
  NET_CLASS_LABELS,
  Place,
  Transition,
  TransitionKind,
  UserFunction,
  Value,
  defaultTransitionKind,
  evaluate,
  inlineFunctions,
  isColoured,
  isFaultTree,
  num,
  parse,
  timeBase,
} from "@pns/core";

/** Told about each thing that a format cannot hold, or that was written in another way. */
export type Warn = (message: string) => void;

/** Thrown when a net cannot be written in a format; the message says why, in plain language. */
export class ExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExportError";
  }
}

export function className(c: NetClass): string {
  return NET_CLASS_LABELS[c] ?? c;
}

const DISCRETE: NetClass[] = ["pt", "xpt", "timed", "stochastic", "music"];

/** The net classes that each format can hold. Snoopy files and PNML are not listed: they can hold every Petri net. */
const FORMAT_CLASSES: Record<string, NetClass[]> = {
  ANDL: ["pt", "xpt", "timed", "music", "stochastic", "continuous", "hybrid"],
  CANDL: ["coloured", "colouredStochastic", "colouredContinuous", "colouredHybrid"],
  APNN: DISCRETE,
  PRISM: ["stochastic"],
  SBML: ["pt", "xpt", "stochastic", "continuous", "hybrid"],
  TINA: DISCRETE,
  LoLA: DISCRETE,
  INA: DISCRETE,
  PROD: DISCRETE,
  Maria: DISCRETE,
  PEP: DISCRETE,
  "MC-Kit": DISCRETE,
};

/** Throws unless the format can hold nets of this class. */
export function requireClass(net: Net, format: string): void {
  const allowed = FORMAT_CLASSES[format];
  if (allowed.includes(net.netClass)) return;
  let hint = "";
  if (isFaultTree(net.netClass)) hint = " Fault trees can only be saved in the native, PNML and Snoopy formats.";
  else if (isColoured(net.netClass) && format === "ANDL") hint = " Use the CANDL export for coloured nets.";
  const name = className(net.netClass);
  throw new ExportError(`${format} cannot represent ${/^[AEIOU]/.test(name) ? "an" : "a"} ${name}. It supports: ${allowed.map(className).join(", ")}.${hint}`);
}

const ALL_FORMATS = ["Snoopy", "PNML", ...Object.keys(FORMAT_CLASSES)];

/**
 * Export formats that can write each arc kind, for error messages. Modifier arcs are left out
 * silently by the formats that lack them (they do not change the behaviour), so only formats that
 * keep them are listed.
 */
const ARC_KIND_FORMATS: Record<Arc["kind"], string[]> = {
  normal: ALL_FORMATS,
  read: ALL_FORMATS,
  inhibitor: ["Snoopy", "PNML", "ANDL", "CANDL", "APNN", "PRISM", "SBML", "TINA"],
  equal: ["Snoopy", "PNML", "ANDL", "CANDL", "APNN", "PRISM", "SBML", "TINA"],
  reset: ["Snoopy", "PNML", "ANDL", "CANDL", "APNN", "PRISM"],
  modifier: ["Snoopy", "PNML", "SBML"],
};

/** Throws if the net has arcs of a kind the format lacks, naming the arc and the formats that can write it. */
export function requireArcKinds(net: Net, format: string, allowed: Arc["kind"][]): void {
  const bad = net.arcs.find((a) => !allowed.includes(a.kind));
  if (!bad) return;
  // SBML only has inhibitor and equal arcs as part of a rate.
  const holds = (f: string) => f !== format && FORMAT_CLASSES[f]?.includes(net.netClass) !== false && (f !== "SBML" || !!timeBase(net.netClass));
  const others = ARC_KIND_FORMATS[bad.kind].filter(holds);
  const list = others.length > 1 ? `${others.slice(0, -1).join(", ")} or ${others[others.length - 1]}` : others[0];
  throw new ExportError(
    `${format} has no ${bad.kind} arcs (found one at ${describeArc(net, bad)}). ${bad.kind[0].toUpperCase()}${bad.kind.slice(1)} arcs can be exported as ${list}.`,
  );
}

export function describeArc(net: Net, a: Arc): string {
  const n = (id: string) => net.places.find((p) => p.id === id)?.name || net.transitions.find((t) => t.id === id)?.name || id;
  return `"${n(a.source)}" -> "${n(a.target)}"`;
}

/** Places and transitions that take part in the behaviour (coarse nodes are only drawings). */
export function realPlaces(net: Net): Place[] {
  return net.places.filter((p) => !p.coarse);
}
export function realTransitions(net: Net): Transition[] {
  return net.transitions.filter((t) => !t.coarse);
}

const RESERVED = new Set([
  // LoLA / PRISM / ANDL / TINA keywords that cannot be names.
  "PLACE", "MARKING", "TRANSITION", "CONSUME", "PRODUCE", "SAFE", "STRONG", "WEAK", "FAIR",
  "module", "endmodule", "const", "int", "double", "bool", "init", "ctmc", "dtmc", "mdp", "rate", "formula", "label",
  "true", "false", "min", "max", "pow", "floor", "ceil", "mod", "log",
  "places", "transitions", "constants", "discrete", "continuous", "stochastic", "immediate", "deterministic", "scheduled",
  "net", "tr", "pl", "lb", "nt", "pr", "and", "or", "not",
]);

/** A safe identifier from a name: letters, digits and underscores, not starting with a digit. */
export function sanitize(name: string, fallback: string): string {
  let s = name.trim().replace(/[^A-Za-z0-9_]/g, "_");
  if (!s) s = fallback.replace(/[^A-Za-z0-9_]/g, "_");
  if (/^[0-9]/.test(s)) s = "_" + s;
  if (RESERVED.has(s)) s = s + "_";
  return s;
}

/**
 * Unique identifiers for every place, transition and constant. Logical places with the same
 * name share one identifier (they are one place drawn several times).
 */
export interface Names {
  place: Map<string, string>;
  transition: Map<string, string>;
  constant: Map<string, string>;
  /** Identifier in rate/marking expressions (a node name or constant) -> exported identifier. */
  byName: Map<string, string>;
  /** Distinct places (one per logical group). */
  places: Place[];
  transitions: Transition[];
  /** Another name that is not in use yet. */
  fresh: (base: string) => string;
}

export function assignNames(net: Net, prefix = { place: "P", transition: "T" }, reserved?: ReadonlySet<string>): Names {
  const used = new Set<string>();
  /** The number to try next for each name that was taken: many nodes can have the same name. */
  const next = new Map<string, number>();
  const unique = (raw: string) => {
    // Format-specific keywords (e.g. PRISM's single-letter property operators) get an underscore.
    const base = reserved?.has(raw) ? `${raw}_` : raw;
    let s = base;
    for (let i = next.get(base) ?? 2; used.has(s); i++) {
      s = `${base}_${i}`;
      next.set(base, i + 1);
    }
    used.add(s);
    return s;
  };
  const names: Names = { place: new Map(), transition: new Map(), constant: new Map(), byName: new Map(), places: [], transitions: [], fresh: unique };
  for (const c of net.declarations.constants) {
    const id = unique(sanitize(c.name, "c"));
    names.constant.set(c.name, id);
    names.byName.set(c.name, id);
  }
  const logical = new Map<string, string>();
  realPlaces(net).forEach((p, i) => {
    if (p.logical && p.name && logical.has(p.name)) {
      names.place.set(p.id, logical.get(p.name)!);
      return;
    }
    const id = unique(sanitize(p.name, `${prefix.place}${i}`));
    names.place.set(p.id, id);
    names.places.push(p);
    if (p.logical && p.name) logical.set(p.name, id);
    if (p.name && !names.byName.has(p.name)) names.byName.set(p.name, id);
  });
  realTransitions(net).forEach((t, i) => {
    const id = unique(sanitize(t.name, `${prefix.transition}${i}`));
    names.transition.set(t.id, id);
    names.transitions.push(t);
    if (t.name && !names.byName.has(t.name)) names.byName.set(t.name, id);
  });
  return names;
}

export interface ArcEntry {
  place: string;
  arc: Arc;
}

/**
 * Input arcs (place -> transition) and output arcs (transition -> place) of each transition.
 * Modifier arcs only tell that a place may appear in the rate; they are left out unless
 * `modifiers` is set (formats without a modifier concept simply drop them).
 */
export function arcsOf(net: Net, names: Names, opts: { modifiers?: boolean } = {}): Map<string, { pre: ArcEntry[]; post: ArcEntry[] }> {
  const out = new Map<string, { pre: ArcEntry[]; post: ArcEntry[] }>();
  for (const t of realTransitions(net)) out.set(t.id, { pre: [], post: [] });
  for (const a of net.arcs) {
    if (a.kind === "modifier" && !opts.modifiers) continue;
    if (out.has(a.target) && names.place.has(a.source)) out.get(a.target)!.pre.push({ place: names.place.get(a.source)!, arc: a });
    else if (out.has(a.source) && names.place.has(a.target)) out.get(a.source)!.post.push({ place: names.place.get(a.target)!, arc: a });
  }
  return out;
}

/** The capacities of places by exported name; of logical copies the least one counts. */
export function capacitiesOf(net: Net, names: Names): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of realPlaces(net)) {
    if (!p.capacity || p.capacity <= 0 || p.fixed) continue;
    const name = names.place.get(p.id)!;
    out.set(name, Math.min(p.capacity, out.get(name) ?? Infinity));
  }
  return out;
}

/**
 * What the capacities ask of a transition, for formats without them: it may only fire while each of
 * these places (by exported name) holds fewer tokens than the bound, which is an expression.
 */
export function capacityBounds(capacities: ReadonlyMap<string, number>, { pre, post }: { pre: ArcEntry[]; post: ArcEntry[] }, constant: (src: string) => number | undefined): Map<string, string> {
  const bounds = new Map<string, string>();
  if (!capacities.size) return bounds;
  const weights = (entries: ArcEntry[], place: string) => entries.filter((e) => e.place === place && e.arc.kind === "normal").map((e) => weightOf(e.arc));
  for (const place of new Set(post.map((e) => e.place))) {
    const capacity = capacities.get(place);
    if (capacity === undefined) continue;
    const emptied = pre.some((e) => e.place === place && e.arc.kind === "reset");
    const [less, more] = [emptied ? [] : weights(pre, place), weights(post, place)];
    const sum = (ws: string[]) => ws.reduce<number | undefined>((a, w) => {
      const v = constant(w);
      return a === undefined || v === undefined ? undefined : a + v;
    }, 0);
    const [consumed, produced] = [sum(less), sum(more)];
    if (consumed !== undefined && produced !== undefined) {
      // Emptied first, the place holds in the end what the transition puts there.
      if (emptied) produced > capacity && bounds.set(place, "0");
      else if (produced > consumed) bounds.set(place, String(Math.max(0, capacity + 1 - produced + consumed)));
    } else if (!emptied) bounds.set(place, [String(capacity + 1), ...more.map((w) => `- (${w})`), ...less.map((w) => `+ (${w})`)].join(" "));
  }
  return bounds;
}

/**
 * The net with a modifier arc from each place that a rate names but that has no arc into the
 * transition. Snoopy, ANDL and SBML only let a rate use places that are joined to it.
 */
export function withModifierArcs(net: Net): Net {
  if (!timeBase(net.netClass)) return net;
  const functions = new Map((net.declarations.functions ?? []).map((f) => [f.name, f]));
  const variables = new Set(net.declarations.variables.map((v) => v.name));
  const placeNamed = new Map<string, Place>();
  for (const p of realPlaces(net)) if (p.name && !placeNamed.has(p.name) && !variables.has(p.name)) placeNamed.set(p.name, p);
  /** Names of places in an expression and in the functions it calls. */
  const placesIn = (src: string, own: readonly string[] = [], seen = new Set<string>()): Set<string> => {
    const out = new Set<string>();
    const stack: Expr[] = [];
    try {
      stack.push(parse(src));
    } catch {
      return out; // Reported when the net is checked.
    }
    while (stack.length) {
      const e = stack.pop()!;
      if (e.k === "id" && placeNamed.has(e.name) && !own.includes(e.name)) out.add(e.name);
      else if (e.k === "bin") stack.push(e.l, e.r);
      else if (e.k === "un") stack.push(e.e);
      else if (e.k === "tuple") for (const x of e.items) stack.push(x);
      else if (e.k === "call") {
        for (const x of e.args) stack.push(x);
        const f = functions.get(e.name);
        if (!f || seen.has(f.name)) continue;
        seen.add(f.name);
        for (const p of placesIn(f.body, f.params, seen)) out.add(p);
      }
    }
    return out;
  };
  const nameOf = new Map(net.places.map((p) => [p.id, p.name]));
  const joined = new Map<string, Set<string>>();
  for (const a of net.arcs) {
    const place = nameOf.get(a.source);
    if (place !== undefined) joined.set(a.target, (joined.get(a.target) ?? new Set()).add(place));
  }
  const added: Arc[] = [];
  for (const t of realTransitions(net)) {
    if (!t.rate?.trim() || t.kind === "scheduled") continue;
    for (const place of placesIn(t.rate))
      if (!joined.get(t.id)?.has(place)) added.push({ id: `${t.id} ${place}`, source: placeNamed.get(place)!.id, target: t.id, kind: "modifier", inscription: "" });
  }
  return added.length ? { ...net, arcs: [...net.arcs, ...added] } : net;
}

// ---------------------------------------------------------------------------------------------
// Expressions

export function parseExpr(src: string, what: string): Expr {
  try {
    return parse(src);
  } catch (e) {
    throw new ExportError(`${what} "${src}" is not a valid expression: ${(e as Error).message}`);
  }
}

/** The net's user functions with parsed bodies (Declarations.functions). */
export function userFunctions(net: Net): Map<string, UserFunction> {
  return new Map(
    (net.declarations.functions ?? []).map((f) => [f.name, { name: f.name, params: f.params, body: parseExpr(f.body, `The body of function "${f.name}"`) }]),
  );
}

/** Parses an expression and expands calls of user functions (for formats without functions). */
export function parseInlined(net: Net, src: string, what: string): Expr {
  const e = parseExpr(src, what);
  try {
    return inlineFunctions(e, userFunctions(net));
  } catch (err) {
    throw new ExportError(`${what} "${src}": ${(err as Error).message}`);
  }
}

/** Evaluates numeric expressions over the net's constants and functions, or throws. */
export function numberEvaluator(net: Net): (src: string, what: string) => number {
  const declared = new Map(net.declarations.constants.map((c) => [c.name, c.value]));
  const values = new Map<string, Value>();
  const busy = new Set<string>();
  let functions: Map<string, UserFunction> | undefined;
  return (src, what) => {
    if (/^\s*\d+\s*$/.test(src)) return Number(src);
    const env: EvalEnv = {
      lookup(name) {
        const known = values.get(name);
        if (known !== undefined) return known;
        const text = declared.get(name);
        if (text === undefined) throw new ExportError(`${what} uses "${name}", which is not a constant.`);
        if (busy.has(name)) throw new ExportError(`The constant "${name}" is defined in terms of itself.`);
        busy.add(name);
        try {
          const v = evaluate(parseExpr(text, `The constant "${name}"`), env);
          values.set(name, v);
          return v;
        } finally {
          busy.delete(name);
        }
      },
      functions: (functions ??= userFunctions(net)),
    };
    let x: number;
    try {
      x = num(evaluate(parseExpr(src.trim() === "" ? "0" : src, what), env));
    } catch (e) {
      if (e instanceof ExportError) throw e;
      throw new ExportError(`${what} "${src}" is not a plain number: ${(e as Error).message}.`);
    }
    if (!Number.isFinite(x)) throw new ExportError(`${what} "${src}" is not a finite number.`);
    return x;
  };
}

/** Evaluates one numeric expression over the net's constants and functions, or throws. */
export function evalNumber(net: Net, src: string, what: string): number {
  return numberEvaluator(net)(src, what);
}

/** Evaluates to a whole number ≥ 0 (markings, arc weights of discrete formats). */
export function evalCount(net: Net, src: string, what: string): number {
  const x = evalNumber(net, src, what);
  if (!Number.isInteger(x) || x < 0) throw new ExportError(`${what} "${src}" is not a whole number of tokens (it is ${x}).`);
  return x;
}

/** Arc weight expression, "1" when blank. */
export function weightOf(a: Arc): string {
  return a.inscription.trim() === "" ? "1" : a.inscription.trim();
}

interface PrintStyle {
  and: string;
  or: string;
  not: string;
  eq: string;
  ne: string;
  /** How to print a ^ b; default "a^b". */
  pow?: (l: string, r: string) => string;
  /** Rename identifiers; default keeps them. */
  id?: (name: string) => string;
  /** Rewrite a function call; return undefined to print it as is. */
  call?: (name: string, args: Expr[], print: (e: Expr) => string) => string | undefined;
}

const PREC: Record<string, number> = { or: 1, and: 2, "=": 3, "<>": 3, "<": 3, "<=": 3, ">": 3, ">=": 3, "+": 4, "-": 4, "*": 5, "/": 5, "%": 5, "^": 7, "`": 0, "++": -1 };

/** Expressions of this program as they are, with Snoopy's signs for and, or and not. */
export const PLAIN: PrintStyle = { and: "&", or: "|", not: "!", eq: "=", ne: "<>" };

const COMPARISONS = new Set(["=", "<>", "<", "<=", ">", ">="]);

/** Prints an expression tree in infix with explicit parentheses where precedence requires them. */
export function printExpr(e: Expr, style: PrintStyle): string {
  const p = (e: Expr, ctx: number): string => {
    switch (e.k) {
      case "num":
        return e.v < 0 && ctx > 6 ? `(${e.v})` : String(e.v);
      case "bool":
        return String(e.v);
      case "id":
        return style.id ? style.id(e.name) : e.name;
      case "tuple":
        return `(${e.items.map((x) => p(x, -2)).join(", ")})`;
      case "call": {
        const custom = style.call?.(e.name, e.args, (x) => p(x, -2));
        if (custom !== undefined) return custom;
        return `${e.name}(${e.args.map((x) => p(x, -2)).join(", ")})`;
      }
      case "un": {
        // "not" is looser than a comparison, minus tighter than a product. What they apply to is set
        // off in brackets: the languages disagree about -a^b, and "--a" means something else.
        const not = e.op === "not";
        const s = `${not ? style.not : "-"}${p(e.e, 8)}`;
        return ctx > (not ? 3 : 6) ? `(${s})` : s;
      }
      case "bin": {
        const prec = PREC[e.op] ?? 0;
        let s: string;
        if (e.op === "^") {
          const l = p(e.l, 8);
          const r = p(e.r, 7);
          s = style.pow ? style.pow(l, r) : `${l}^${r}`;
          if (style.pow) return s;
        } else {
          const op =
            e.op === "and" ? style.and : e.op === "or" ? style.or : e.op === "=" ? style.eq : e.op === "<>" ? style.ne : e.op;
          // a < b < c is no comparison in most languages, so both sides of one are set off.
          const l = p(e.l, COMPARISONS.has(e.op) ? prec + 1 : prec);
          const r = p(e.r, prec + 1);
          s = e.op === "`" ? `${l}\`${r}` : `${l} ${op} ${r}`;
        }
        return prec < ctx ? `(${s})` : s;
      }
    }
  };
  return p(e, -2);
}

export function fmtNumber(x: number): string {
  return Number.isInteger(x) ? String(x) : String(Number(x.toPrecision(15)));
}

/** "a.b" style default layout for imported nets without coordinates. */
export function gridPosition(i: number, columns = 6, step = 120, offset = 80): { x: number; y: number } {
  return { x: offset + (i % columns) * step, y: offset + Math.floor(i / columns) * step };
}

/** Parameter names from a parameter list such as "S, K, n" or "int x, double y" (types are dropped). */
export function splitParams(text: string): string[] {
  return text
    .replace(/^\s*\(|\)\s*$/g, "")
    .split(",")
    .map((p) => p.trim().split(/\s+/).pop() ?? "")
    .filter((p) => p !== "");
}

/** The parts of a text between separators that stand outside all brackets and quotes. */
export function splitTop(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (depth === 0 && text.startsWith(separator, i)) {
      parts.push(text.slice(start, i));
      i += separator.length - 1;
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** What is inside the brackets if the text is one bracketed expression, else the text. */
function unwrapped(text: string): string {
  const s = text.trim();
  if (!s.startsWith("(") || !s.endsWith(")")) return s;
  let depth = 0;
  for (let i = 0; i < s.length - 1; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")" && --depth === 0) return s;
  }
  return s.slice(1, -1).trim();
}

/**
 * Begin, repetition and end of the firing times of a scheduled transition, as Snoopy and ANDL
 * write them. A single firing time has itself as begin and end, and the repetition 0.
 */
export function scheduleParts(rate: string): [string, string, string] {
  const call = /^FixedTimedFiring_(?:Single|Periodic)\s*(\([\s\S]*\))$/.exec(rate.trim());
  const parts = splitTop(unwrapped(call ? call[1] : rate), ",").map((x) => x.trim()).filter((x) => x !== "");
  if (!parts.length) return ["_SimStart", "1", "_SimEnd"];
  return parts.length === 1 ? [parts[0], "0", parts[0]] : [parts[0], parts[1], parts[2] ?? "_SimEnd"];
}

const FIRING: Record<string, TransitionKind> = {
  ImmediateFiring: "immediate",
  TimedFiring: "deterministic",
  FixedTimedFiring_Single: "scheduled",
  FixedTimedFiring_Periodic: "scheduled",
};

/**
 * The kind of a transition, and its rate, weight, delay or schedule. A function such as
 * TimedFiring(d) around the text sets the kind, whatever kind the transition is given.
 */
export function firingOf(net: Net, t: Transition): { kind: TransitionKind | undefined; rate: string } {
  const rate = t.rate?.trim() ?? "";
  const m = /^(ImmediateFiring|TimedFiring|FixedTimedFiring_Single|FixedTimedFiring_Periodic)\s*(\([\s\S]*\))$/.exec(rate);
  const inside = m && unwrapped(m[2]);
  if (m && inside !== m[2]) return { kind: FIRING[m[1]], rate: inside! };
  return { kind: t.kind ?? defaultTransitionKind(net.netClass), rate };
}

/** The rate text of a scheduled transition for begin, repetition and end as Snoopy and ANDL give them. */
export function scheduleText(begin: string, repetition: string, end: string): string {
  // Snoopy fires once, at the beginning, if the repetition is 0.
  return Number(repetition.trim() || "0") === 0 ? begin.trim() : [begin, repetition, end].map((x) => x.trim()).join(", ");
}
