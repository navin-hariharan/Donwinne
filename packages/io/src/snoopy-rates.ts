// Rates as Snoopy writes them, in its own files and in ANDL.
//
// Snoopy (sp_ds/extensions/ext_SPN/SP_DS_StParser.cpp) looks for the operators + - * / ^ > < = & |
// one after the other, and splits a rate at the first one that stands outside all brackets. So + is
// the loosest and | the tightest: a > b + 1 is (a > b) + 1 there, -a^2 is (-a)^2, and 1e-7 is
// something minus 7. Rates are written with brackets, and numbers without an exponent, wherever that
// matters. Most functions are the same as here. These differ:
//
//   Snoopy                        here
//   geq(a,b)  leq(a,b)  neq(a,b)  a >= b  a <= b  a <> b; also gt, lt, eq, and, or, not
//   LevelInterpretation(k,N)      BioLevelInterpretation(k, N)
//   BinomialCoefficient(n,k)      binomial(n, k)
//   LigandBindingPotential(n,x)   (1 + x)^n
//   Multiplicity(P)               the weight of the arc from P
//   Summation(f(_PrePlaces))      the sum of f over the places joined to the transition; also Product
//   MichaelisMenten(v,k)          MichaelisMenten(v, k, S), where S is the product over these places

import { Expr, Net, parse } from "@pns/core";
import { replaced, snoopyOperators, walk } from "./snoopy-colours";
import { PLAIN, printExpr, splitTop, weightOf } from "./text-common";

/** A place with an arc into a transition. */
export interface RateInput {
  place: string;
  /** The tokens that the normal and read arcs ask for; undefined if only other arcs lead there. */
  weight?: Expr;
  /** At least one of the arcs is a normal one. */
  normal: boolean;
}

const number = (v: number): Expr => ({ k: "num", v });
const call = (name: string, ...args: Expr[]): Expr => ({ k: "call", name, args });
const bin = (op: string, l: Expr, r: Expr): Expr => ({ k: "bin", op, l, r });
const isOne = (e: Expr) => e.k === "num" && e.v === 1;

/** The places joined to each transition by its input arcs, by transition id. */
export function rateInputs(net: Net): Map<string, RateInput[]> {
  const nameOf = new Map(net.places.map((p) => [p.id, p.name]));
  const out = new Map<string, RateInput[]>(net.transitions.map((t) => [t.id, []]));
  const normal = new Map<RateInput, Expr>();
  const read = new Map<RateInput, Expr>();
  for (const a of net.arcs) {
    const place = nameOf.get(a.source);
    const inputs = out.get(a.target);
    if (place === undefined || !inputs) continue;
    let input = inputs.find((i) => i.place === place);
    if (!input) inputs.push((input = { place, normal: false }));
    if (a.kind !== "normal" && a.kind !== "read") continue;
    let w: Expr;
    try {
      w = parse(weightOf(a));
    } catch {
      w = number(1); // Reported when the net is checked.
    }
    const known = (a.kind === "normal" ? normal : read).get(input);
    if (a.kind === "normal") {
      input.normal = true;
      normal.set(input, known ? bin("+", known, w) : w);
    } else read.set(input, known ? call("max", known, w) : w);
    const [n, r] = [normal.get(input), read.get(input)];
    input.weight = n && r ? call("max", n, r) : (n ?? r);
  }
  return out;
}

/** The product of the markings of the places joined to a transition, each to the power of the weight of its arc. */
function markingProduct(inputs: readonly RateInput[]): Expr {
  const factors = inputs.flatMap((i): Expr[] => {
    const m: Expr = { k: "id", name: i.place };
    return !i.weight ? [] : isOne(i.weight) ? [m] : [bin("^", m, i.weight)];
  });
  return factors.length ? factors.reduce((l, r) => bin("*", l, r)) : number(1);
}

/** Whether both tools take the marking of the same single place for S in MichaelisMenten(v, k). */
function sameSubstrate(inputs: readonly RateInput[]): boolean {
  const all = inputs.filter((i) => i.weight);
  return all.length === 1 && all[0].normal && isOne(all[0].weight!);
}

// ---------------------------------------------------------------------------------------------
// Reading

const OPERATOR = new Map([["gt", ">"], ["lt", "<"], ["geq", ">="], ["leq", "<="], ["eq", "="], ["neq", "<>"], ["and_", "and"], ["or_", "or"]]);

export interface RateReadOptions {
  /** Names of the user functions. */
  declared: ReadonlySet<string>;
  /** The places joined to the transition. */
  inputs?: readonly RateInput[];
  /** The file is one of Snoopy, so its order of the operators counts. Other tools read ANDL as usual. */
  snoopy?: boolean;
}

/**
 * A rate, a function or an observer from a Snoopy or ANDL file. Text that means the same here is
 * returned as it stands, and so is text that cannot be read (the check of the net reports it).
 */
export function fromSnoopyRate(src: string, { declared, inputs, snoopy }: RateReadOptions): string {
  const text = src.trim();
  let e: Expr;
  let same = true;
  try {
    // Snoopy has the functions and(a,b), or(a,b) and not(a), which are operators here.
    const calls = text.replace(/(^|[(,+\-*/^<>=&|!])(\s*)(and|or|not)(\s*\()/g, "$1$2$3_$4");
    e = parse(calls);
    if (snoopy && !/[<>!=]=|<>|[!%`]|&&|\|\|/.test(text)) {
      const there = splitAsSnoopy(calls.replace(/\s+/g, ""));
      same = JSON.stringify(there) === JSON.stringify(e);
      if (!same) e = there;
    }
  } catch {
    return text;
  }
  const read = (x: Expr): Expr => replaced(x, translate);
  const translate = (x: Expr): Expr | undefined => {
    if (x.k !== "call" || declared.has(x.name)) return undefined;
    const r = readCall(x.name, x.args, read, inputs);
    if (r) same = false;
    return r;
  };
  const out = read(e);
  return same ? text : printExpr(out, PLAIN);
}

/** The tree that Snoopy makes of a rate. The levels + and - and the levels * and / are one here, which gives the same values. */
function splitAsSnoopy(s: string): Expr {
  for (const level of ["+-", "*/", "^", ">", "<", "=", "&", "|"]) {
    let at = 0;
    let depth = 0;
    for (let i = 0; i < s.length && !(at && level === "^"); i++) {
      if (s[i] === "(") depth++;
      else if (s[i] === ")") depth--;
      // An operator at the start or after another one belongs to what follows, the sign of an exponent to its number.
      else if (i && !depth && level.includes(s[i]) && !"+-*/^><=&|".includes(s[i - 1]) && !/(^|[^\w.])[\d.]+[eE]$/.test(s.slice(0, i))) at = i;
    }
    if (at) return bin(s[at] === "&" ? "and" : s[at] === "|" ? "or" : s[at], splitAsSnoopy(s.slice(0, at)), splitAsSnoopy(s.slice(at + 1)));
  }
  if (s[0] === "-") return { k: "un", op: "-", e: splitAsSnoopy(s.slice(1)) };
  if (s[0] === "+") return splitAsSnoopy(s.slice(1));
  const m = /^(\w*)\((.*)\)$/.exec(s);
  if (!m) return parse(s);
  const args = m[2] ? splitTop(m[2], ",").map(splitAsSnoopy) : [];
  return m[1] ? call(m[1], ...args) : args.length === 1 ? args[0] : { k: "tuple", items: args };
}

function readCall(name: string, args: Expr[], read: (e: Expr) => Expr, inputs?: readonly RateInput[]): Expr | undefined {
  const [a, b] = args;
  const operator = OPERATOR.get(name);
  if (operator && args.length === 2) return bin(operator, read(a), read(b));
  if (name === "not_" && args.length === 1) return { k: "un", op: "not", e: read(a) };
  switch (name) {
    case "LevelInterpretation":
      return call("BioLevelInterpretation", ...args.map(read));
    case "BinomialCoefficient":
      return call("binomial", ...args.map(read));
    case "LigandBindingPotential":
      return args.length === 2 ? bin("^", bin("+", number(1), read(b)), read(a)) : undefined;
    case "Multiplicity":
      return a?.k === "id" ? inputs?.find((i) => i.place === a.name)?.weight : undefined;
    case "Summation":
    case "Product": {
      if (args.length !== 1 || !inputs) return undefined;
      let overPlaces = false;
      walk(a, (x) => x.k === "id" && x.name === "_PrePlaces" && (overPlaces = true));
      if (!overPlaces) return read(a);
      const forPlace = (place: Expr) => read(replaced(a, (x) => (x.k === "id" && x.name === "_PrePlaces" ? place : undefined)));
      if (!inputs.length) return forPlace(number(1));
      return inputs.map((i) => forPlace({ k: "id", name: i.place })).reduce((l, r) => bin(name === "Product" ? "*" : "+", l, r));
    }
    case "MichaelisMenten":
      return args.length === 2 && inputs && !sameSubstrate(inputs) ? call(name, read(a), read(b), markingProduct(inputs)) : undefined;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Writing

export interface RateWriteOptions {
  /** Names of the user functions. */
  declared: ReadonlySet<string>;
  /** New names for places, constants and so on. */
  rename?: (name: string) => string;
  /** Names to replace by what they stand for. */
  constants?: ReadonlyMap<string, Expr>;
  /** Names that stay as they are: parameters of a function and variables. */
  own?: ReadonlySet<string>;
  /** The places joined to the transition. */
  inputs?: readonly RateInput[];
}

/** Functions that Snoopy knows by the same name. */
const SAME = new Set([
  "MassAction", "MichaelisMenten", "ImmediateFiring", "TimedFiring", "FixedTimedFiring_Single", "FixedTimedFiring_Periodic",
  "abs", "acos", "asin", "atan", "ceil", "cos", "exp", "floor", "log", "log10", "sin", "sqr", "sqrt", "tan", "pow",
]);

/**
 * A rate, a function or an observer for a Snoopy or ANDL file. Text that Snoopy reads as it is meant
 * stays as it stands. `lost` names a function that Snoopy does not have.
 */
export function toSnoopyRate(src: string, options: RateWriteOptions): { text: string; lost?: string } {
  let e: Expr;
  try {
    e = parse(src);
  } catch {
    return { text: snoopyOperators(src) }; // Reported when the net is checked.
  }
  const { declared, rename = (n: string) => n, constants, own, inputs } = options;
  let same = !/\d[eE][+-]/.test(src);
  let lost: string | undefined;
  const written = (x: Expr): Expr => replaced(x, translate);
  const translate = (x: Expr): Expr | undefined => {
    if (x.k === "id") {
      if (own?.has(x.name)) return undefined;
      const value = constants?.get(x.name);
      const name = rename(x.name);
      if (value || name !== x.name) same = false;
      return value ?? { ...x, name };
    }
    if (x.k === "un" || x.k === "bool" || (x.k === "bin" && !"+-*/^".includes(x.op))) same = false;
    if (x.k === "bin" && x.op === "%") {
      const [l, r] = [written(x.l), written(x.r)];
      return bin("-", l, bin("*", r, call("floor", bin("/", l, r))));
    }
    if (x.k !== "call" || declared.has(x.name)) return undefined;
    const r = writtenCall(x.name, x.args.map(written), inputs, rename);
    if (r) same = false;
    else if (!SAME.has(x.name)) lost ??= `${x.name}()`;
    return r;
  };
  const out = written(e);
  const text = same ? src.trim() : print(out, 0);
  return lost === undefined ? { text } : { text, lost };
}

/** What a function is in the words of Snoopy, if it has another name there or can be put in other words. */
function writtenCall(name: string, args: Expr[], inputs: readonly RateInput[] | undefined, rename: (name: string) => string): Expr | undefined {
  const [a, b] = args;
  const two = number(2);
  switch (name) {
    case "BioMassAction":
      return call("MassAction", ...args);
    case "BioLevelInterpretation":
      return call("LevelInterpretation", ...args);
    case "binomial":
      return call("BinomialCoefficient", ...args);
    case "min":
    case "max":
      // Of two numbers there.
      return args.length === 2 ? call(name, a, b) : args.length ? args.reduce((l, r) => call(name, l, r)) : undefined;
    case "ln":
      return call("log", ...args);
    case "log2":
      return a && bin("/", call("log", a), call("log", two));
    case "round":
      return a && call("floor", bin("+", a, number(0.5)));
    case "div":
      return b && call("floor", bin("/", a, b));
    case "sign":
      return a && bin("-", bin(">", a, number(0)), bin("<", a, number(0)));
    case "sinh":
    case "cosh":
      return a && bin("/", bin(name === "sinh" ? "-" : "+", call("exp", a), call("exp", { k: "un", op: "-", e: a })), two);
    case "tanh": {
      const square = a && call("exp", bin("*", two, a));
      return square && bin("/", bin("-", square, number(1)), bin("+", square, number(1)));
    }
    case "MichaelisMenten": {
      if (!b || (args.length === 2 && (!inputs || sameSubstrate(inputs)))) return undefined;
      const first = inputs?.find((i) => i.normal);
      const s = args[2] ?? (first ? ({ k: "id", name: rename(first.place) } as Expr) : number(0));
      return bin("/", bin("*", a, s), bin("+", b, s));
    }
  }
  return undefined;
}

/** A number without an exponent. */
function plainNumber(v: number): string {
  const s = String(v);
  const m = /^(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) return s;
  const digits = m[1] + (m[2] ?? "");
  const point = 1 + Number(m[3]);
  if (point <= 0) return `0.${"0".repeat(-point)}${digits}`;
  return digits.length <= point ? digits.padEnd(point, "0") : `${digits.slice(0, point)}.${digits.slice(point)}`;
}

const LEVEL = new Map([["+", 1], ["-", 1], ["*", 2], ["/", 2], ["^", 3]]);
const FUNCTION = new Map([[">=", "geq"], ["<=", "leq"], ["<>", "neq"]]);
const ATOM = 4;

/** `least` is the level an expression needs to stand without brackets; 0 is a place between brackets or commas. */
function print(e: Expr, least: number): string {
  const inBrackets = (s: string, level: number) => (level < least ? `(${s})` : s);
  switch (e.k) {
    case "num":
      return e.v < 0 ? inBrackets(`-${plainNumber(-e.v)}`, 0) : plainNumber(e.v);
    case "bool":
      return e.v ? "1" : "0";
    case "id":
      return e.name;
    case "tuple":
      return `(${e.items.map((x) => print(x, 0)).join(", ")})`;
    case "call":
      return `${e.name}(${e.args.map((x) => print(x, 0)).join(", ")})`;
    case "un":
      return e.op === "not" ? `not(${print(e.e, 0)})` : inBrackets(`-${print(e.e, ATOM)}`, 0);
    case "bin": {
      const name = FUNCTION.get(e.op);
      if (name) return `${name}(${print(e.l, 0)}, ${print(e.r, 0)})`;
      const level = LEVEL.get(e.op);
      if (level === undefined) {
        const op = e.op === "and" ? "&" : e.op === "or" ? "|" : e.op;
        return inBrackets(`${print(e.l, ATOM)} ${op} ${print(e.r, ATOM)}`, 0);
      }
      const [l, r] = e.op === "^" ? [level + 1, level] : [level, level + 1];
      return inBrackets(e.op === "^" ? `${print(e.l, l)}^${print(e.r, r)}` : `${print(e.l, l)} ${e.op} ${print(e.r, r)}`, level);
    }
  }
}
