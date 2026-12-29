// A small expression language for markings, arc inscriptions, guards and arc weights.
//
//   multiset   :=  coeff ("++" coeff)*            2`a ++ b ++ (1,red)
//   coeff      :=  or ("`" or)?                  n`value
//   or         :=  and (("or" | "||" | "|") and)*
//   and        :=  not (("and" | "&&" | "&") not)*
//   not        :=  ("not" | "!") not | cmp
//   cmp        :=  sum (("=" | "==" | "<>" | "!=" | "<" | "<=" | ">" | ">=") sum)?
//   sum        :=  prod (("+" | "-") prod)*
//   prod       :=  unary (("*" | "/" | "%") unary)*
//   unary      :=  "-" unary | primary ("^" unary)?
//   primary    :=  number | ident | ident "(" args ")" | "(" expr ("," expr)* ")"

import { Multiset, NOTHING, colourKey } from "./multiset";

export type Value = number | boolean | string | Value[] | Multiset;

export type Expr =
  | { k: "num"; v: number }
  | { k: "bool"; v: boolean }
  | { k: "id"; name: string }
  | { k: "call"; name: string; args: Expr[] }
  | { k: "tuple"; items: Expr[] }
  | { k: "un"; op: string; e: Expr }
  | { k: "bin"; op: string; l: Expr; r: Expr };

export type Call = Extract<Expr, { k: "call" }>;

export class ExprError extends Error {
  constructor(message: string, public pos?: number) {
    super(message);
  }
}

interface Tok {
  t: "num" | "id" | "op" | "end";
  v: string;
  pos: number;
}

const OPS = ["++", "<>", "!=", "==", "<=", ">=", "&&", "||", "`", "=", "<", ">", "+", "-", "*", "/", "%", "^", "(", ")", ",", "!", "&", "|"];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(\d*\.?\d+|\d+\.)([eE][+-]?\d+)?/.exec(src.slice(i))!;
      out.push({ t: "num", v: m[0], pos: i });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_.]/.test(src[j])) j++;
      out.push({ t: "id", v: src.slice(i, j), pos: i });
      i = j;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExprError(`Unexpected character "${c}"`, i);
    out.push({ t: "op", v: op, pos: i });
    i += op.length;
  }
  out.push({ t: "end", v: "", pos: src.length });
  return out;
}

const KEYWORD_OPS: ReadonlySet<string> = new Set(["or", "and", "not"]);

/** Brackets, calls and prefix operators nested deeper than this are refused (the parser recurses). */
const MAX_NESTING = 200;
/** Expression trees deeper than this are refused: evaluation and compilation walk them recursively. */
const MAX_EXPR_DEPTH = 1000;

/** Depth of an expression tree, computed without recursion. */
function exprDepth(root: Expr): number {
  let max = 0;
  const stack: [Expr, number][] = [[root, 1]];
  while (stack.length) {
    const [e, d] = stack.pop()!;
    if (d > max) max = d;
    if (e.k === "bin") stack.push([e.l, d + 1], [e.r, d + 1]);
    else if (e.k === "un") stack.push([e.e, d + 1]);
    else if (e.k === "call") for (const a of e.args) stack.push([a, d + 1]);
    else if (e.k === "tuple") for (const a of e.items) stack.push([a, d + 1]);
  }
  return max;
}

export function parse(src: string): Expr {
  const toks = tokenize(src);
  let i = 0;
  let nesting = 0;
  /** Runs one nested level (a bracket, a call or a prefix operator), refusing absurd depths. */
  const nested = <T>(f: () => T): T => {
    if (++nesting > MAX_NESTING) throw new ExprError(`The expression is nested too deeply (more than ${MAX_NESTING} levels)`, peek().pos);
    try {
      return f();
    } finally {
      nesting--;
    }
  };
  const peek = () => toks[i];
  const isOp = (...vs: string[]) => {
    const t = toks[i];
    if (t.t === "op" && vs.includes(t.v)) return t.v;
    if (t.t === "id" && KEYWORD_OPS.has(t.v) && vs.includes(t.v)) return t.v;
    return null;
  };
  const expect = (v: string) => {
    if (!isOp(v)) throw new ExprError(`Expected "${v}"`, peek().pos);
    i++;
  };

  const multiset = (): Expr => {
    let l = coeff();
    while (isOp("++")) {
      i++;
      l = { k: "bin", op: "++", l, r: coeff() };
    }
    return l;
  };
  const coeff = (): Expr => {
    const l = or();
    if (isOp("`")) {
      i++;
      return { k: "bin", op: "`", l, r: or() };
    }
    return l;
  };
  const or = (): Expr => {
    let l = and();
    while (isOp("or", "||", "|")) {
      i++;
      l = { k: "bin", op: "or", l, r: and() };
    }
    return l;
  };
  const and = (): Expr => {
    let l = not();
    while (isOp("and", "&&", "&")) {
      i++;
      l = { k: "bin", op: "and", l, r: not() };
    }
    return l;
  };
  const not = (): Expr => {
    if (isOp("not", "!")) {
      i++;
      return { k: "un", op: "not", e: nested(not) };
    }
    return cmp();
  };
  const cmp = (): Expr => {
    const l = sum();
    const op = isOp("=", "==", "<>", "!=", "<", "<=", ">", ">=");
    if (op) {
      i++;
      const norm = op === "==" ? "=" : op === "!=" ? "<>" : op;
      return { k: "bin", op: norm, l, r: sum() };
    }
    return l;
  };
  const sum = (): Expr => {
    let l = prod();
    let op: string | null;
    while ((op = isOp("+", "-"))) {
      i++;
      l = { k: "bin", op, l, r: prod() };
    }
    return l;
  };
  const prod = (): Expr => {
    let l = unary();
    let op: string | null;
    while ((op = isOp("*", "/", "%"))) {
      i++;
      l = { k: "bin", op, l, r: unary() };
    }
    return l;
  };
  const unary = (): Expr => {
    if (isOp("-")) {
      i++;
      return { k: "un", op: "-", e: nested(unary) };
    }
    const base = primary();
    if (isOp("^")) {
      i++;
      return { k: "bin", op: "^", l: base, r: nested(unary) };
    }
    return base;
  };
  const primary = (): Expr => {
    const t = peek();
    if (t.t === "num") {
      i++;
      return { k: "num", v: Number(t.v) };
    }
    if (t.t === "id") {
      if (KEYWORD_OPS.has(t.v)) throw new ExprError(`Unexpected "${t.v}"`, t.pos);
      i++;
      if (t.v === "true" || t.v === "false") return { k: "bool", v: t.v === "true" };
      if (isOp("(")) {
        i++;
        const args: Expr[] = [];
        if (!isOp(")")) {
          args.push(nested(multiset));
          while (isOp(",")) {
            i++;
            args.push(nested(multiset));
          }
        }
        expect(")");
        return { k: "call", name: t.v, args };
      }
      return { k: "id", name: t.v };
    }
    if (isOp("(")) {
      i++;
      const items = [nested(multiset)];
      while (isOp(",")) {
        i++;
        items.push(nested(multiset));
      }
      expect(")");
      return items.length === 1 ? items[0] : { k: "tuple", items };
    }
    if (t.t === "end") throw new ExprError("Unexpected end of expression", t.pos);
    throw new ExprError(`Unexpected "${t.v}"`, t.pos);
  };

  const e = multiset();
  if (peek().t !== "end") throw new ExprError(`Unexpected "${peek().v}"`, peek().pos);
  if (exprDepth(e) > MAX_EXPR_DEPTH) throw new ExprError(`The expression is too long to evaluate safely (more than ${MAX_EXPR_DEPTH} operations in a chain); split it into functions`, 0);
  return e;
}

const cache = new Map<string, Expr>();
export function parseCached(src: string): Expr {
  let e = cache.get(src);
  if (!e) {
    e = parse(src);
    if (cache.size > 5000) cache.clear();
    cache.set(src, e);
  }
  return e;
}

/** Identifiers used in an expression (variables, constants, enum values, place names). */
export function identifiers(e: Expr, out = new Set<string>()): Set<string> {
  switch (e.k) {
    case "id":
      out.add(e.name);
      break;
    case "call":
      e.args.forEach((a) => identifiers(a, out));
      break;
    case "tuple":
      e.items.forEach((a) => identifiers(a, out));
      break;
    case "un":
      identifiers(e.e, out);
      break;
    case "bin":
      identifiers(e.l, out);
      identifiers(e.r, out);
      break;
  }
  return out;
}

/** A user-declared function (Declarations.functions) with its body parsed. */
export interface UserFunction {
  name: string;
  params: string[];
  body: Expr;
}

export interface EvalEnv {
  /** Resolve an identifier, or return undefined if unknown. */
  lookup(name: string): Value | undefined;
  /** Built-in functions that need declarations, e.g. all(ColourSet), succ(x), elemOf(x, ColourSet). */
  call?(name: string, args: Value[]): Value | undefined;
  /** The place of a value in its enumeration. Names compare in this order, and by the alphabet without it. */
  position?(name: string): number | undefined;
  /**
   * User functions by name. A call binds the parameters to the argument values; any other name in
   * the body is resolved by this environment (constants, place markings, ...). User functions take
   * precedence over the built-in ones.
   */
  functions?: ReadonlyMap<string, UserFunction>;
  /** Set while a function body is evaluated: the environment that resolves the body's free names. */
  outer?: EvalEnv;
}

/** Deepest nesting of user function calls before a call is reported as (indirect) recursion. */
export const MAX_CALL_DEPTH = 64;
let callDepth = 0;

function callUserFunction(f: UserFunction, args: Value[], env: EvalEnv): Value {
  if (args.length !== f.params.length)
    throw new ExprError(`Function ${f.name} takes ${f.params.length} argument${f.params.length === 1 ? "" : "s"} but got ${args.length}`);
  if (callDepth >= MAX_CALL_DEPTH) throw new ExprError(`Function ${f.name} calls itself (recursion is not allowed)`);
  // A call from another function's body must not see that function's parameters.
  const outer = env.outer ?? env;
  const local: EvalEnv = {
    lookup: (name) => {
      const i = f.params.indexOf(name);
      return i >= 0 ? args[i] : outer.lookup(name);
    },
    call: outer.call ? (name, a) => outer.call!(name, a) : undefined,
    position: outer.position ? (name) => outer.position!(name) : undefined,
    functions: outer.functions,
    outer,
  };
  callDepth++;
  try {
    return evaluate(f.body, local);
  } finally {
    callDepth--;
  }
}

export function evaluate(e: Expr, env: EvalEnv): Value {
  switch (e.k) {
    case "num":
      return e.v;
    case "bool":
      return e.v;
    case "id": {
      const v = env.lookup(e.name);
      if (v === undefined) throw new ExprError(`Unknown name "${e.name}"`);
      return v;
    }
    case "tuple":
      return e.items.map((x) => evaluate(x, env));
    case "call": {
      const uf = env.functions?.get(e.name);
      // The value of `when` is worked out only if it is wanted: it may divide by a zero the condition rules out.
      if (e.name === "when" && e.args.length === 2 && !uf) return bool(evaluate(e.args[0], env)) ? evaluate(e.args[1], env) : NOTHING;
      const args = e.args.map((a) => evaluate(a, env));
      if (uf) return callUserFunction(uf, args, env);
      const builtin = callBuiltin(e.name, args);
      if (builtin !== undefined) return builtin;
      const v = env.call?.(e.name, args);
      if (v === undefined) throw new ExprError(`Unknown function "${e.name}"`);
      return v;
    }
    case "un": {
      const v = evaluate(e.e, env);
      if (e.op === "-") return -num(v);
      return !bool(v);
    }
    case "bin": {
      if (e.op === "and") return bool(evaluate(e.l, env)) && bool(evaluate(e.r, env));
      if (e.op === "or") return bool(evaluate(e.l, env)) || bool(evaluate(e.r, env));
      const l = evaluate(e.l, env);
      const r = evaluate(e.r, env);
      switch (e.op) {
        case "++":
          return toMultiset(l).plus(toMultiset(r));
        case "`": {
          const n = num(l);
          // Continuous places hold real amounts; whoever puts tokens on a discrete place checks for whole numbers.
          if (!Number.isFinite(n) || n < 0) throw new ExprError("A multiset coefficient must be a number of zero or more");
          return r instanceof Multiset ? r.scale(n) : Multiset.of(r, n);
        }
        case "+":
          return num(l) + num(r);
        case "-":
          return num(l) - num(r);
        case "*":
          return num(l) * num(r);
        case "/":
          return num(l) / divisor(r);
        case "^":
          return Math.pow(num(l), num(r));
        case "%":
          return num(l) % divisor(r);
        case "=":
          return valueKey(l) === valueKey(r);
        case "<>":
          return valueKey(l) !== valueKey(r);
        case "<":
          return compare(l, r, env) < 0;
        case "<=":
          return compare(l, r, env) <= 0;
        case ">":
          return compare(l, r, env) > 0;
        case ">=":
          return compare(l, r, env) >= 0;
      }
      throw new ExprError(`Unknown operator ${e.op}`);
    }
  }
}

/** Names of the math functions every expression understands (Snoopy's math functions and a few more). */
export const BUILTIN_FUNCTIONS = [
  "min", "max", "abs", "pow", "sqrt", "exp", "log", "ln", "log10", "log2", "floor", "ceil", "round", "div", "sqr",
  "sin", "cos", "tan", "asin", "acos", "atan", "sinh", "cosh", "tanh", "sign", "empty", "when", "component",
] as const;

function callBuiltin(name: string, args: Value[]): Value | undefined {
  switch (name) {
    case "min":
      return Math.min(...args.map(num));
    case "max":
      return Math.max(...args.map(num));
    case "abs":
      return Math.abs(num(args[0]));
    case "pow":
      return Math.pow(num(args[0]), num(args[1]));
    case "sqrt":
      return Math.sqrt(num(args[0]));
    case "exp":
      return Math.exp(num(args[0]));
    case "log":
      return Math.log(num(args[0]));
    case "ln":
      return Math.log(num(args[0]));
    case "log10":
      return Math.log10(num(args[0]));
    case "log2":
      return Math.log2(num(args[0]));
    case "sqr":
      return num(args[0]) ** 2;
    case "sin":
      return Math.sin(num(args[0]));
    case "cos":
      return Math.cos(num(args[0]));
    case "tan":
      return Math.tan(num(args[0]));
    case "asin":
      return Math.asin(num(args[0]));
    case "acos":
      return Math.acos(num(args[0]));
    case "atan":
      return Math.atan(num(args[0]));
    case "sinh":
      return Math.sinh(num(args[0]));
    case "cosh":
      return Math.cosh(num(args[0]));
    case "tanh":
      return Math.tanh(num(args[0]));
    case "sign":
      return Math.sign(num(args[0]));
    case "floor":
      return Math.floor(num(args[0]));
    case "ceil":
      return Math.ceil(num(args[0]));
    case "round":
      return Math.round(num(args[0]));
    case "div":
      return Math.trunc(num(args[0]) / divisor(args[1]));
    case "empty":
      return new Multiset();
    case "when":
      throw new ExprError("when takes a condition and a value");
    case "component": {
      const [v, i] = args;
      if (!Array.isArray(v)) throw new ExprError(`${v === undefined ? "component" : showValue(v)} is not a value of a product colour set`);
      const n = num(i);
      if (!Number.isInteger(n) || n < 1 || n > v.length) throw new ExprError(`${showValue(v)} has no component ${n}`);
      return v[n - 1];
    }
  }
  return undefined;
}

function compare(l: Value, r: Value, env: EvalEnv): number {
  if (l === NOTHING || r === NOTHING) return compare(l === NOTHING ? 0 : l, r === NOTHING ? 0 : r, env);
  if (typeof l === "number" && typeof r === "number") return l - r;
  if (typeof l === "string" && typeof r === "string") {
    const [i, j] = [env.position?.(l), env.position?.(r)];
    if (i !== undefined && j !== undefined) return i - j;
    return l < r ? -1 : l > r ? 1 : 0;
  }
  throw new ExprError("Only numbers or names can be compared with < or >");
}

export function num(v: Value): number {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v === NOTHING) return 0;
  throw new ExprError(`Expected a number but got ${showValue(v)}`);
}

/** A number to divide by: /, % and div all refuse zero. */
function divisor(v: Value): number {
  const d = num(v);
  if (d === 0) throw new ExprError("Division by zero");
  return d;
}

export function bool(v: Value): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  throw new ExprError(`Expected true or false but got ${showValue(v)}`);
}

export function toMultiset(v: Value): Multiset {
  return v instanceof Multiset ? v : Multiset.of(v, 1);
}

/** A text that is the same for equal values and different for different ones. */
export function valueKey(v: Value): string {
  if (v instanceof Multiset) return `{${v.key()}}`;
  return colourKey(v);
}

export function showValue(v: Value): string {
  if (v instanceof Multiset) return v.toString();
  if (Array.isArray(v)) return `(${v.map(showValue).join(",")})`;
  return String(v);
}

/** Every function call in an expression. */
export function calls(e: Expr, out: Call[] = []): Call[] {
  switch (e.k) {
    case "call":
      out.push(e);
      e.args.forEach((a) => calls(a, out));
      break;
    case "tuple":
      e.items.forEach((a) => calls(a, out));
      break;
    case "un":
      calls(e.e, out);
      break;
    case "bin":
      calls(e.l, out);
      calls(e.r, out);
      break;
  }
  return out;
}

/** The names an expression depends on: its own, and those in the bodies of the functions it calls. */
export function namesUsed(e: Expr, functions: ReadonlyMap<string, Pick<UserFunction, "params" | "body">>): Set<string> {
  const names = identifiers(e);
  const seen = new Set<string>();
  const open = calls(e);
  while (open.length) {
    const { name } = open.pop()!;
    const f = functions.get(name);
    if (!f || seen.has(name)) continue;
    seen.add(name);
    for (const n of identifiers(f.body)) if (!f.params.includes(n)) names.add(n);
    calls(f.body, open);
  }
  return names;
}

/** Expressions longer than this are not written out: nested calls can grow without end. */
const MAX_INLINED_NODES = 100_000;

/**
 * Replace calls of user functions by their bodies with the parameters substituted (macro expansion),
 * for formats that have no functions. Throws ExprError on a wrong number of arguments, on recursion
 * and when the result would be too long.
 */
export function inlineFunctions(e: Expr, functions: ReadonlyMap<string, UserFunction>): Expr {
  if (!functions.size) return e;
  /** An argument, already written out, and its number of nodes. */
  type Arg = { e: Expr; size: number };
  let size = 0;
  const grow = (n: number) => {
    size += n;
    if (size > MAX_INLINED_NODES) throw new ExprError("The expression becomes too long when its functions are written out");
  };
  // `scope` holds the arguments of the body being written out. They were expanded where the call
  // stands, so a name in them never means a parameter of the called function.
  const expand = (x: Expr, scope: ReadonlyMap<string, Arg>, depth: number): Expr => {
    switch (x.k) {
      case "id": {
        const arg = scope.get(x.name);
        grow(arg?.size ?? 1);
        return arg?.e ?? x;
      }
      case "call": {
        const before = size;
        const args = x.args.map((a): Arg => {
          const start = size;
          const out = expand(a, scope, depth);
          return { e: out, size: size - start };
        });
        const f = functions.get(x.name);
        if (!f) {
          grow(1);
          return { ...x, args: args.map((a) => a.e) };
        }
        if (args.length !== f.params.length)
          throw new ExprError(`Function ${f.name} takes ${f.params.length} argument${f.params.length === 1 ? "" : "s"} but got ${args.length}`);
        if (depth >= MAX_CALL_DEPTH) throw new ExprError(`Function ${f.name} calls itself (recursion is not allowed)`);
        // Arguments count where the body uses them, once for each use.
        size = before;
        return expand(f.body, new Map(f.params.map((p, i) => [p, args[i]])), depth + 1);
      }
      case "tuple":
        grow(1);
        return { ...x, items: x.items.map((a) => expand(a, scope, depth)) };
      case "un":
        grow(1);
        return { ...x, e: expand(x.e, scope, depth) };
      case "bin":
        grow(1);
        return { ...x, l: expand(x.l, scope, depth), r: expand(x.r, scope, depth) };
      default:
        grow(1);
        return x;
    }
  };
  return expand(e, new Map(), 0);
}
