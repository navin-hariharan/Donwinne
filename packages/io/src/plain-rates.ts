// Rates, constants and observers as plain mathematics, for formats that know only some of this
// program's functions: what a format lacks is said with what it has, the rate functions are written
// out for their transition, and every name becomes the exported one. The result is an expression
// tree again. Two calls in it stand for things that each format spells in its own way:
//
//   ?:(c, a, b)    a if the condition c holds, else b
//   choose(n, k)   the number of ways to pick k out of n things (k is a whole number of 2 or more,
//                  and n is whole or greater than k - 1); `chosen` writes it out

import { Expr, Net } from "@pns/core";
import { PlainNet, PlainPlace, PlainTransition } from "./plain-net";
import { ExportError, Names, realPlaces } from "./text-common";

export const CHOICE = "?:";
export const CHOOSE = "choose";

/** The least and the greatest value that something can have. */
export type Range = readonly [least: number, greatest: number];

const ANY: Range = [-Infinity, Infinity];

export const number = (v: number): Expr => ({ k: "num", v });
export const named = (name: string): Expr => ({ k: "id", name });
export const op = (sign: string, l: Expr, r: Expr): Expr => ({ k: "bin", op: sign, l, r });
export const call = (name: string, ...args: Expr[]): Expr => ({ k: "call", name, args });
export const choice = (condition: Expr, a: Expr, b: Expr): Expr => call(CHOICE, condition, a, b);
const joined = (sign: string) => (parts: Expr[]) => parts.reduce((l, r) => op(sign, l, r));
export const product = joined("*");
export const every = joined("and");

/** choose(n, k) written out: n (n - 1) ... (n - k + 1) / k!. */
export function chosen(n: Expr, k: number): Expr {
  const factors = Array.from({ length: k }, (_, i) => (i ? op("-", n, number(i)) : n));
  // The factorial of a larger number is not a number that a computer holds.
  if (k > 20) return product(factors.map((f, i) => (i ? op("/", f, number(i + 1)) : f)));
  return op("/", product(factors), number(factors.reduce((x, _, i) => x * (i + 1), 1)));
}

/** Tokens at once beyond which mass action is not written out. */
const MOST_CHOSEN = 1000;

/** The exported names that the names in rates and observers stand for: constants, and else places. */
export function meanings(net: Net, names: Names): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of realPlaces(net)) if (p.name && !out.has(p.name)) out.set(p.name, names.place.get(p.id)!);
  for (const [name, id] of names.constant) out.set(name, id);
  return out;
}

/** What an expression is about. */
export interface Scope {
  /** For messages, such as: The rate of "t". */
  what: string;
  /** What each name stands for: an exported name, or an expression. */
  names: ReadonlyMap<string, string | Expr>;
  /** The transition, if this is a rate. */
  transition?: PlainTransition;
  /** The rate is a speed and not a frequency. */
  continuous?: boolean;
}

/** Expressions longer than this are not written out: what stands for a missing function repeats its numbers. */
const MOST_NODES = 100_000;

const COMPARISONS: ReadonlySet<string> = new Set(["=", "<>", "<", "<=", ">", ">="]);
const ARITHMETIC: ReadonlySet<string> = new Set(["+", "-", "*", "/", "^"]);

/** How many numbers each function needs; it passes over more, as in this program. */
const NEEDS: Record<string, number> = {
  min: 1, max: 1, abs: 1, pow: 2, sqrt: 1, exp: 1, log: 1, ln: 1, log10: 1, log2: 1, floor: 1, ceil: 1, round: 1, div: 2, sqr: 1, "%": 2,
  sin: 1, cos: 1, tan: 1, asin: 1, acos: 1, atan: 1, sinh: 1, cosh: 1, tanh: 1, sign: 1, binomial: 2, MichaelisMenten: 2,
  ImmediateFiring: 1, TimedFiring: 1, FixedTimedFiring_Single: 1, FixedTimedFiring_Periodic: 1,
};

/** Functions of one number that rise with it, wherever they have a value. */
const RISING: Record<string, (x: number) => number> = {
  floor: Math.floor, ceil: Math.ceil, round: Math.round, exp: Math.exp, sqrt: Math.sqrt, ln: Math.log, log10: Math.log10, log2: Math.log2,
  sinh: Math.sinh, tanh: Math.tanh, asin: Math.asin, atan: Math.atan,
};

export interface FormulaOptions {
  format: string;
  /** The functions that the format has, under our names. */
  functions: ReadonlySet<string>;
  /** The values that the exported names can have. */
  ranges: ReadonlyMap<string, Range>;
  /** The exported names that always stand for whole numbers. */
  wholes?: ReadonlySet<string>;
  /** User functions that the file defines, with the name that a call of them gets. The others have to be written out before. */
  defined?: ReadonlyMap<string, string>;
}

/** Turns expressions of this program into plain ones for a format, and says what is certain about their values. */
export class Formulas {
  private readonly sizes = new WeakMap<Expr, number>();
  constructor(private readonly options: FormulaOptions) {}

  /** An expression as a number; true counts as 1. */
  number(e: Expr, scope: Scope): Expr {
    switch (e.k) {
      case "num":
        if (!Number.isFinite(e.v)) throw new ExportError(`${scope.what} has a number that is too large.`);
        return e;
      case "id": {
        const x = scope.names.get(e.name);
        if (!x) throw new ExportError(`${scope.what} uses "${e.name}", which is neither a place nor a constant.`);
        return typeof x === "string" ? named(x) : x;
      }
      case "call":
        return this.call(e.name, e.args, scope);
      case "tuple":
        throw new ExportError(`${scope.what} is a list of values and not a number.`);
      case "un":
        if (e.op === "-") return { ...e, e: this.number(e.e, scope) };
        break;
      case "bin":
        if (e.op === "%") return this.builtin("%", [this.number(e.l, scope), this.number(e.r, scope)], scope);
        if (ARITHMETIC.has(e.op)) return op(e.op, this.number(e.l, scope), this.number(e.r, scope));
        if (e.op === "`" || e.op === "++") throw new ExportError(`${scope.what} is about colours and not a number.`);
        break;
    }
    return choice(this.truth(e, scope), number(1), number(0));
  }

  /** An expression as a condition; every number but 0 counts as true. */
  truth(e: Expr, scope: Scope): Expr {
    if (e.k === "bool") return e;
    if (e.k === "un" && e.op === "not") return { ...e, e: this.truth(e.e, scope) };
    if (e.k === "bin" && (e.op === "and" || e.op === "or")) return op(e.op, this.truth(e.l, scope), this.truth(e.r, scope));
    if (e.k === "bin" && COMPARISONS.has(e.op)) return op(e.op, this.number(e.l, scope), this.number(e.r, scope));
    return op("<>", this.number(e, scope), number(0));
  }

  /** The number, or 0 if it is negative. */
  atLeastZero(x: Expr): Expr {
    if (this.range(x)[0] >= 0) return x;
    return this.options.functions.has("max") ? call("max", number(0), x) : choice(op(">", x, number(0)), x, number(0));
  }

  private call(name: string, args: Expr[], scope: Scope): Expr {
    const own = this.options.defined?.get(name);
    if (own) return call(own, ...args.map((a) => this.number(a, scope)));
    if (name === "when" && args.length === 2) return choice(this.truth(args[0], scope), this.number(args[1], scope), number(0));
    const x = args.map((a) => this.number(a, scope));
    const out = this.rateFunction(name, x, scope) ?? this.builtin(name, x, scope);
    if (this.size(out) > MOST_NODES) throw new ExportError(`${scope.what} becomes too long when it is written out for ${this.options.format}.`);
    return out;
  }

  /** The length of an expression. Its parts can occur many times in it, but are looked at once. */
  private size(e: Expr): number {
    let n = this.sizes.get(e);
    if (n === undefined) {
      const parts = e.k === "bin" ? [e.l, e.r] : e.k === "un" ? [e.e] : e.k === "call" ? e.args : [];
      this.sizes.set(e, (n = parts.reduce((sum, x) => sum + this.size(x), 1)));
    }
    return n;
  }

  /** Mass action and its relatives, written out for the transition that they belong to. */
  private rateFunction(name: string, x: Expr[], { transition, continuous }: Scope): Expr | undefined {
    if (!transition) return undefined;
    const reactants = [...transition.counts];
    switch (name) {
      case "MassAction":
      case "BioMassAction":
        return product([x[0] ?? number(1), ...reactants.map(([p, n]) => (continuous ? power(named(p), n) : ways(named(p), n)))]);
      case "BioLevelInterpretation": {
        const levels = x[1] ?? number(1);
        return product([x[0] ?? number(1), levels, ...reactants.map(([p, n]) => power(op("/", named(p), levels), n))]);
      }
      case "MichaelisMenten": {
        if (x.length < 2) return undefined;
        const first = reactants.find(([p]) => transition.take.has(p));
        const substrate = x[2] ?? (first ? named(first[0]) : number(0));
        const sum = op("+", x[1], substrate);
        const rate = op("/", op("*", x[0], substrate), sum);
        return this.range(sum)[0] > 0 ? rate : choice(op("=", sum, number(0)), number(0), rate);
      }
    }
    return undefined;
  }

  /** A built-in function, said in another way if the format does not have it. */
  private builtin(name: string, x: Expr[], scope: Scope): Expr {
    const { what } = scope;
    const { format, functions } = this.options;
    const needs = NEEDS[name];
    if (needs !== undefined && x.length < needs) throw new ExportError(`${what} calls ${name} without ${needs > 1 ? `${needs} numbers` : "a number"}.`);
    const f = (other: string, ...args: Expr[]) => this.builtin(other, args, scope);
    const [a, b] = x;
    if (name === "log") return f("ln", a);
    if ((name === "min" || name === "max") && x.length === 1) return a;
    if (functions.has(name)) return call(name, ...(name === "min" || name === "max" ? x : x.slice(0, needs)));
    switch (name) {
      case "pow":
        return op("^", a, b);
      case "sqr":
        return op("^", a, number(2));
      case "sqrt":
        return op("^", a, number(0.5));
      case "exp":
        return op("^", number(Math.E), a);
      case "log10":
        return op("/", f("ln", a), number(Math.LN10));
      case "log2":
        return op("/", f("ln", a), number(Math.LN2));
      case "abs":
        return choice(op("<", a, number(0)), { k: "un", op: "-", e: a }, a);
      case "sign":
        return choice(op(">", a, number(0)), number(1), choice(op("<", a, number(0)), number(-1), number(0)));
      case "min":
      case "max": {
        const rest = f(name, ...x.slice(1));
        return choice(every(x.slice(1).map((other) => op(name === "min" ? "<=" : ">=", a, other))), a, rest);
      }
      case "round":
        return f("floor", op("+", a, number(0.5)));
      case "div":
        return this.cutOff(op("/", a, b), scope);
      case "%":
        // For whole numbers from 0 on, the remainder is the same everywhere.
        if (functions.has("mod") && this.whole(a) && this.whole(b) && this.range(a)[0] >= 0 && this.range(b)[0] > 0) return call("mod", a, b);
        return op("-", a, op("*", b, this.cutOff(op("/", a, b), scope)));
      case "sinh":
        return op("/", op("-", f("exp", a), f("exp", { k: "un", op: "-", e: a })), number(2));
      case "cosh":
        return op("/", op("+", f("exp", a), f("exp", { k: "un", op: "-", e: a })), number(2));
      case "tanh":
        return op("-", number(1), op("/", number(2), op("+", f("exp", op("*", number(2), a)), number(1))));
      case "binomial": {
        const [k, most] = this.range(b);
        if (k !== most) throw new ExportError(`${format} has no function "binomial" for a number that can change, which ${lower(what)} uses.`);
        if (k <= 0) return number(1);
        const n = this.atLeastZero(a);
        if (!Number.isInteger(k) || k === 1) return power(n, k);
        const picked = ways(a, k);
        return this.whole(a) && this.range(a)[0] >= 0 ? picked : choice(op(">", a, number(k - 1)), picked, number(0));
      }
      // The kinds of firing are functions in Snoopy. Inside a rate they stand for their first number.
      case "ImmediateFiring":
      case "TimedFiring":
      case "FixedTimedFiring_Single":
      case "FixedTimedFiring_Periodic":
        return a;
    }
    throw new ExportError(`${format} has no function "${name}", which ${lower(what)} uses.`);
  }

  /** A number without the digits after the point. */
  private cutOff(x: Expr, scope: Scope): Expr {
    const floor = this.builtin("floor", [x], scope);
    return this.range(x)[0] >= 0 ? floor : choice(op("<", x, number(0)), this.builtin("ceil", [x], scope), floor);
  }

  // What is certain about the value of a plain expression, whatever the marking is.

  /** Bounds of the value, where `known` says more about some of the names. */
  range(e: Expr, known?: ReadonlyMap<string, Range>): Range {
    const r = (x: Expr) => this.range(x, known);
    switch (e.k) {
      case "num":
        return [e.v, e.v];
      case "id":
        return known?.get(e.name) ?? this.options.ranges.get(e.name) ?? ANY;
      case "un": {
        const [a, b] = r(e.e);
        return [-b, -a];
      }
      case "bin":
        return combined(e.op, r(e.l), r(e.r));
      case "call":
        break;
      default:
        return ANY;
    }
    if (e.name === CHOICE) {
      const holds = this.certain(e.args[0], known);
      const [[a, b], [c, d]] = [r(e.args[1]), r(e.args[2])];
      return holds === undefined ? [Math.min(a, c), Math.max(b, d)] : holds ? [a, b] : [c, d];
    }
    const x = e.args.map(r);
    if (!x.length) return ANY;
    const [[a, b]] = x;
    const rising = RISING[e.name];
    if (rising) {
      const ends = [rising(a), rising(b)];
      return ends.some(Number.isNaN) ? ANY : [ends[0], ends[1]];
    }
    switch (e.name) {
      case "min":
        return [Math.min(...x.map((y) => y[0])), Math.min(...x.map((y) => y[1]))];
      case "max":
        return [Math.max(...x.map((y) => y[0])), Math.max(...x.map((y) => y[1]))];
      case "abs":
        return a >= 0 ? [a, b] : [b >= 0 ? 0 : -b, Math.max(-a, b)];
      case "mod":
        return [0, x[1][1]];
      case CHOOSE:
        return a < 0 ? ANY : [waysOf(a, x[1][0]), waysOf(b, x[1][0])];
      case "sin":
      case "cos":
        return [-1, 1];
      case "acos":
        return [0, Math.PI];
      case "cosh":
        return [1, Infinity];
    }
    return ANY;
  }

  /** Whether a condition holds, or undefined if that depends on the marking. */
  certain(e: Expr, known?: ReadonlyMap<string, Range>): boolean | undefined {
    if (e.k === "bool") return e.v;
    if (e.k === "un") {
      const x = this.certain(e.e, known);
      return x === undefined ? undefined : !x;
    }
    if (e.k !== "bin") return undefined;
    if (e.op === "and" || e.op === "or") {
      const sides = [this.certain(e.l, known), this.certain(e.r, known)];
      const decides = e.op === "or";
      return sides.includes(decides) ? decides : sides.includes(undefined) ? undefined : !decides;
    }
    const [a, b] = this.range(e.l, known);
    const [c, d] = this.range(e.r, known);
    const less = b < c ? true : a >= d ? false : undefined;
    const more = a > d ? true : b <= c ? false : undefined;
    const same = a === b && c === d && a === c ? true : b < c || a > d ? false : undefined;
    const not = (x: boolean | undefined) => (x === undefined ? undefined : !x);
    switch (e.op) {
      case "<":
        return less;
      case ">":
        return more;
      case "<=":
        return not(more);
      case ">=":
        return not(less);
      case "=":
        return same;
      case "<>":
        return not(same);
    }
    return undefined;
  }

  /** The value is a number in every marking: nothing is divided by 0, for example. */
  finite(e: Expr, known?: ReadonlyMap<string, Range>): boolean {
    const all = (...parts: Expr[]) => parts.every((x) => this.finite(x, known));
    if (e.k === "un") return all(e.e);
    if (e.k === "bin") {
      const [a] = this.range(e.l, known);
      const [c, d] = this.range(e.r, known);
      const defined = e.op === "/" ? c > 0 || d < 0 : e.op !== "^" || a > 0 || (c >= 0 && (a === 0 || this.whole(e.r)));
      return defined && all(e.l, e.r);
    }
    if (e.k !== "call") return true;
    if (e.name === CHOICE) {
      const holds = this.certain(e.args[0], known);
      return all(e.args[0]) && (holds === false || all(e.args[1])) && (holds === true || all(e.args[2]));
    }
    const [a, b] = e.args.length ? this.range(e.args[0], known) : ANY;
    if ((e.name === "ln" || e.name === "log10" || e.name === "log2") && a <= 0) return false;
    if (e.name === "sqrt" && a < 0) return false;
    if ((e.name === "asin" || e.name === "acos") && (a < -1 || b > 1)) return false;
    return all(...e.args);
  }

  /** The value is a whole number, and is made up of whole numbers only. */
  whole(e: Expr): boolean {
    switch (e.k) {
      case "num":
        return Number.isInteger(e.v);
      case "id":
        return !!this.options.wholes?.has(e.name);
      case "un":
        return e.op === "-" && this.whole(e.e);
      case "bin":
        if (e.op === "^") return this.whole(e.l) && this.whole(e.r) && this.range(e.r)[0] >= 0;
        return (e.op === "+" || e.op === "-" || e.op === "*") && this.whole(e.l) && this.whole(e.r);
      case "call":
        if (e.name === "floor" || e.name === "ceil" || e.name === "round" || e.name === "mod") return true;
        return (e.name === "min" || e.name === "max" || e.name === "abs" ? e.args : e.name === CHOICE ? e.args.slice(1) : [undefined]).every((x) => !!x && this.whole(x));
    }
    return false;
  }
}

/** The number of ways to pick n of the tokens of a place that holds enough of them. */
function ways(tokens: Expr, n: number): Expr {
  if (n > MOST_CHOSEN) throw new ExportError(`Mass action over ${n} tokens at once is too long to write out.`);
  return Number.isInteger(n) && n > 1 ? call(CHOOSE, tokens, number(n)) : power(tokens, n);
}

function waysOf(n: number, k: number): number {
  if (n <= k - 1) return 0;
  let out = 1;
  for (let i = 0; i < k; i++) out *= (n - i) / (i + 1);
  return out;
}

function power(x: Expr, n: number): Expr {
  return n === 1 ? x : op("^", x, number(n));
}

const lower = (what: string) => what[0].toLowerCase() + what.slice(1);

/** The range of x op y. */
function combined(sign: string, x: Range, y: Range): Range {
  const [a, b] = x;
  const [c, d] = y;
  switch (sign) {
    case "+":
      return [a + c, b + d];
    case "-":
      return [a - d, b - c];
    case "*":
      return corners((p, q) => (p === 0 || q === 0 ? 0 : p * q), x, y);
    case "/":
      if (c > 0 || d < 0) return combined("*", x, [1 / d, 1 / c]);
      return a >= 0 && c >= 0 ? [0, Infinity] : ANY;
    case "^":
      if (a >= 0) return corners(Math.pow, x, y) === ANY ? [0, Infinity] : corners(Math.pow, x, y);
      if (c !== d || !Number.isInteger(c) || c < 0) return ANY;
      return c % 2 ? [a ** c, b ** c] : [b < 0 ? b ** c : 0, Math.max(a ** c, b ** c)];
  }
  return ANY;
}

/** The range of something that rises or falls with each of two numbers, whatever the other one is. */
function corners(f: (p: number, q: number) => number, [a, b]: Range, [c, d]: Range): Range {
  const ends = [f(a, c), f(a, d), f(b, c), f(b, d)];
  return ends.some(Number.isNaN) ? ANY : [Math.min(...ends), Math.max(...ends)];
}

/** The numbers of tokens that each place can hold, as far as single transitions show. */
export function markingRanges({ places, transitions }: PlainNet, most: (p: PlainPlace) => number): Map<string, Range> {
  const falls = new Set<string>();
  const rises = new Set<string>();
  for (const { take, empties, give } of transitions) {
    for (const p of new Set([...take.keys(), ...give.keys(), ...empties])) {
      const change = (give.get(p) ?? 0) - (take.get(p) ?? 0);
      if (change < 0 || empties.has(p)) falls.add(p);
      if (change > 0 || (empties.has(p) && give.has(p))) rises.add(p);
    }
  }
  return new Map(places.map((p): [string, Range] => [p.name, p.fixed ? [p.marking, p.marking] : [falls.has(p.name) ? 0 : p.marking, rises.has(p.name) ? most(p) : p.marking]]));
}
