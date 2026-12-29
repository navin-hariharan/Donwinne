// Colours as Snoopy writes them, in its own files and in CANDL: expressions over colours, and lists
// and ranges of colours. Both are read into the expression language of @pns/core and written back.
//
// The two expression languages look alike. They differ in this (Snoopy's grammar is
// sp_ds/extensions/Col_PN/FlexBison/SP_CPN_Parser.yy, its lists are read by
// sp_ds/extensions/Col_PN/SyntaxChecking/SP_CPN_ColorProcessing.cpp):
//
//   Snoopy         here
//   +x  -x         succ(x, CS)  pred(x, CS)   next and previous colour in the colour set CS of x,
//                                             where the first follows the last
//   x:2            component(x, 2)            second part of a colour of a product set
//   [p]e           when(p, e)                 e if p holds, nothing otherwise
//   x elemOf CS    elemOf(x, CS)
//   a/b            div(a, b)                  colours are whole numbers, and so is their quotient
//   all()          all(CS)                    CS is the colour set of the place
//   "abc"          abc                        a colour of a string set

import { ColourSetDecl, Declarations, Expr, ExprError, FunctionDecl, Net, Value, calls, parse } from "@pns/core";
import { PLAIN, printExpr, splitTop } from "./text-common";

// ---------------------------------------------------------------------------------------------
// What the names in an expression stand for

export interface ColourScope {
  sets: ReadonlyMap<string, ColourSetDecl>;
  /** Variables and parameters with their colour sets. */
  variables: ReadonlyMap<string, string>;
  /** The colour set of a variable, a parameter or a colour; undefined for any other name. */
  setOf(name: string): string | undefined;
}

export interface TypedParam {
  name: string;
  /** Name of a colour set, or a plain type such as int. */
  type: string;
}

export function colourScope(d: Pick<Declarations, "colourSets" | "variables">, params: TypedParam[] = []): ColourScope {
  const sets = new Map(d.colourSets.map((c) => [c.name, c]));
  const colours = new Map<string, string>();
  for (const c of d.colourSets) if (c.type === "enum" || c.type === "string") for (const v of c.values ?? []) if (!colours.has(v)) colours.set(v, c.name);
  const variables = new Map(d.variables.map((v) => [v.name, v.colourSet]));
  for (const p of params) {
    colours.delete(p.name);
    if (sets.has(p.type)) variables.set(p.name, p.type);
    else variables.delete(p.name);
  }
  return { sets, variables, setOf: (name) => variables.get(name) ?? colours.get(name) };
}

/** Calls `visit` for every part of an expression, itself first. */
export function walk(e: Expr, visit: (e: Expr) => void): void {
  visit(e);
  if (e.k === "bin") walk(e.l, visit), walk(e.r, visit);
  else if (e.k === "un") walk(e.e, visit);
  else if (e.k === "call") for (const a of e.args) walk(a, visit);
  else if (e.k === "tuple") for (const x of e.items) walk(x, visit);
}

/** The expression with `replace` applied to its parts, the outermost first; undefined keeps a part. */
export function replaced(e: Expr, replace: (e: Expr) => Expr | undefined): Expr {
  const r = replace(e);
  if (r) return r;
  const go = (x: Expr) => replaced(x, replace);
  switch (e.k) {
    case "bin":
      return { ...e, l: go(e.l), r: go(e.r) };
    case "un":
      return { ...e, e: go(e.e) };
    case "call":
      return { ...e, args: e.args.map(go) };
    case "tuple":
      return { ...e, items: e.items.map(go) };
    default:
      return e;
  }
}

/** The colour set an expression gives a colour of, as far as its names tell. */
function setOfExpr(e: Expr, scope: ColourScope): string | undefined {
  switch (e.k) {
    case "id":
      return scope.setOf(e.name);
    case "un":
      return e.op === "-" ? setOfExpr(e.e, scope) : undefined;
    case "bin":
      return ["+", "-", "*", "/", "%"].includes(e.op) ? (setOfExpr(e.l, scope) ?? setOfExpr(e.r, scope)) : undefined;
    case "call": {
      const [a, b] = e.args;
      if (e.name === "succ" || e.name === "pred") return b?.k === "id" ? b.name : a && setOfExpr(a, scope);
      if (e.name === "div") return a && (setOfExpr(a, scope) ?? (b && setOfExpr(b, scope)));
      if (e.name === "when") return b && setOfExpr(b, scope);
      if (e.name === "component" && a && b?.k === "num") return productParts(setOfExpr(a, scope), scope)?.[b.v - 1];
      return undefined;
    }
    default:
      return undefined;
  }
}

/** The colour set itself, or the one a subset or an alias is taken from in the end. */
export function baseSet(name: string | undefined, scope: ColourScope): ColourSetDecl | undefined {
  for (let i = 0; name !== undefined && i <= scope.sets.size; i++) {
    const c = scope.sets.get(name);
    if (c?.type !== "subset" && c?.type !== "alias") return c;
    name = c.components?.[0];
  }
  return undefined;
}

/** The colour sets a product set is made of; also for a subset or an alias of a product. */
export function productParts(name: string | undefined, scope: ColourScope): string[] | undefined {
  const c = baseSet(name, scope);
  return c?.type === "product" ? (c.components ?? []) : undefined;
}

/**
 * The typed heading of a colour function, for Snoopy's FunctionList and for CANDL. Our functions
 * have no types: a parameter gets the colour set of what a guard, an arc or a marking puts there,
 * else that of a variable of the same name, else int. The result is bool for a condition, the
 * colour set of a colour, else a number.
 */
export function functionSignature(net: Net, f: FunctionDecl): { returnType: string; params: TypedParam[] } {
  const scope = colourScope(net.declarations);
  const types: (string | undefined)[] = f.params.map(() => undefined);
  const visit = (e: Expr): void => {
    if (e.k === "call" && e.name === f.name) e.args.forEach((a, i) => i < types.length && (types[i] ??= setOfExpr(a, scope)));
  };
  const texts = [...net.transitions.map((t) => t.guard ?? ""), ...net.arcs.map((a) => a.inscription), ...net.places.map((p) => p.marking)];
  for (const text of texts)
    if (text.includes(f.name))
      try {
        walk(parse(text), visit);
      } catch {
        // Reported when the net is checked.
      }
  const params = f.params.map((name, i) => ({ name, type: types[i] ?? scope.setOf(name) ?? "int" }));
  let returnType = "double";
  try {
    const e = parse(f.body);
    const condition =
      e.k === "bool" || (e.k === "un" && e.op === "not") || (e.k === "bin" && ["and", "or", "=", "<>", "<", "<=", ">", ">="].includes(e.op)) || (e.k === "call" && e.name === "elemOf");
    const colour = e.k === "id" || (e.k === "call" && ["succ", "pred", "component", "when"].includes(e.name));
    if (condition) returnType = "bool";
    else if (colour) returnType = setOfExpr(e, colourScope(net.declarations, params)) ?? "double";
    // A function in whole numbers, in which a/b is what div(a, b) is here.
    else if (calls(e).some((c) => c.name === "div")) returnType = "int";
  } catch {
    // Reported when the net is checked.
  }
  return { returnType, params };
}

// ---------------------------------------------------------------------------------------------
// Reading

interface Tok {
  t: "num" | "id" | "str" | "op" | "end";
  v: string;
}

const OPS = ["++", "--", "<>", "!=", "==", "<=", ">=", "&&", "||", "`", "=", "<", ">", "+", "-", "*", "/", "%", "^", "(", ")", "[", "]", ",", ":", "!", "&", "|", "@"];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i, i + 400);
    const space = /^\s+/.exec(rest);
    if (space) {
      i += space[0].length;
      continue;
    }
    const num = /^(\d*\.\d+|\d+\.?)([eE][+-]?\d+)?/.exec(rest);
    const id = num ? null : /^[A-Za-z_][A-Za-z0-9_.]*/.exec(rest);
    const str = num || id ? null : /^"([^"]*)"/.exec(rest);
    const op = num || id || str ? undefined : OPS.find((o) => rest.startsWith(o));
    if (num) out.push({ t: "num", v: num[0] });
    else if (id) out.push({ t: "id", v: id[0] });
    else if (str) out.push({ t: "str", v: str[1] });
    else if (op) out.push({ t: "op", v: op });
    else throw new ExprError(`Unexpected character "${src[i]}"`, i);
    i += num ? num[0].length : id ? id[0].length : str ? str[0].length : op!.length;
  }
  out.push({ t: "end", v: "" });
  return out;
}

/** Calls that stand for +x and -x until the colour set of x is looked up. No name can look like them. */
const NEXT = "+x";
const PREVIOUS = "-x";

const MAX_NESTING = 200;
const COMPARISONS = ["=", "==", "<>", "!=", "<", "<=", ">", ">="];

function parseColours(src: string): Expr {
  const toks = tokenize(src);
  let i = 0;
  let nesting = 0;
  const nested = <T>(f: () => T): T => {
    if (++nesting > MAX_NESTING) throw new ExprError(`The expression is nested too deeply (more than ${MAX_NESTING} levels)`);
    try {
      return f();
    } finally {
      nesting--;
    }
  };
  const isOp = (...vs: string[]) => toks[i].t === "op" && vs.includes(toks[i].v);
  const isWord = (w: string) => toks[i].t === "id" && toks[i].v === w;
  const expect = (v: string) => {
    if (!isOp(v)) throw new ExprError(toks[i].t === "end" ? `Expected "${v}" at the end` : `Expected "${v}" before "${toks[i].v}"`);
    i++;
  };
  const list = (close: string): Expr[] => {
    const items = [nested(sum)];
    while (isOp(",")) {
      i++;
      items.push(nested(sum));
    }
    expect(close);
    return items;
  };

  /** Terms joined by ++. */
  function sum(): Expr {
    let l = term();
    while (isOp("++", "--")) {
      if (isOp("--")) throw new ExprError('The operator "--" is not supported');
      i++;
      l = { k: "bin", op: "++", l, r: term() };
    }
    return l;
  }
  function term(): Expr {
    if (isOp("[")) {
      i++;
      const p = nested(or);
      expect("]");
      return { k: "call", name: "when", args: [p, nested(term)] };
    }
    const l = or();
    if (!isOp("`")) return l;
    i++;
    return { k: "bin", op: "`", l, r: isOp("[") ? nested(term) : or() };
  }
  function or(): Expr {
    let l = and();
    while (isOp("|", "||") || isWord("or")) {
      i++;
      l = { k: "bin", op: "or", l, r: and() };
    }
    return l;
  }
  function and(): Expr {
    let l = not();
    while (isOp("&", "&&") || isWord("and")) {
      i++;
      l = { k: "bin", op: "and", l, r: not() };
    }
    return l;
  }
  function not(): Expr {
    if (!isOp("!") && !isWord("not")) return comparison();
    i++;
    return { k: "un", op: "not", e: nested(not) };
  }
  function comparison(): Expr {
    const l = addition();
    if (isWord("elemOf")) {
      i++;
      return { k: "call", name: "elemOf", args: [l, addition()] };
    }
    if (!isOp(...COMPARISONS)) return l;
    const op = toks[i++].v;
    return { k: "bin", op: op === "==" ? "=" : op === "!=" ? "<>" : op, l, r: addition() };
  }
  function addition(): Expr {
    let l = product();
    while (isOp("+", "-")) l = { k: "bin", op: toks[i++].v, l, r: product() };
    return l;
  }
  function product(): Expr {
    let l = unary();
    while (isOp("*", "/", "%")) l = { k: "bin", op: toks[i++].v, l, r: unary() };
    return l;
  }
  function unary(): Expr {
    if (isOp("+", "-")) return { k: "call", name: toks[i++].v === "+" ? NEXT : PREVIOUS, args: [nested(unary)] };
    if (isOp("!")) {
      i++;
      return { k: "un", op: "not", e: nested(unary) };
    }
    const base = part();
    if (!isOp("^")) return base;
    i++;
    return { k: "bin", op: "^", l: base, r: nested(unary) };
  }
  function part(): Expr {
    let e = primary();
    while (isOp(":")) {
      i++;
      if (toks[i].t !== "num") throw new ExprError('Expected a number after ":"');
      e = { k: "call", name: "component", args: [e, { k: "num", v: Number(toks[i++].v) }] };
    }
    if (isOp("[")) throw new ExprError("Index colour sets are not supported");
    return e;
  }
  function primary(): Expr {
    const t = toks[i++];
    if (t.t === "num") return { k: "num", v: Number(t.v) };
    if (t.t === "str") {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(t.v)) throw new ExprError(`The colour "${t.v}" cannot be used in an expression`);
      return { k: "id", name: t.v };
    }
    if (t.t === "id") {
      if (["and", "or", "not", "elemOf", "numOf"].includes(t.v)) throw new ExprError(`Unexpected "${t.v}"`);
      if (t.v === "true" || t.v === "false") return { k: "bool", v: t.v === "true" };
      if (!isOp("(")) return /^all$/i.test(t.v) ? { k: "call", name: "all", args: [] } : { k: "id", name: t.v };
      i++;
      const name = /^all$/i.test(t.v) ? "all" : t.v;
      if (!isOp(")")) return { k: "call", name, args: list(")") };
      i++;
      return { k: "call", name, args: [] };
    }
    if (t.t === "op" && t.v === "(") {
      const items = list(")");
      return items.length === 1 ? items[0] : { k: "tuple", items };
    }
    i--;
    if (t.t === "end") throw new ExprError("Unexpected end of expression");
    throw new ExprError(t.v === "@" ? 'The operator "@" is not supported' : `Unexpected "${t.v}"`);
  }

  const e = sum();
  if (toks[i].t !== "end") throw new ExprError(`Unexpected "${toks[i].v}"`);
  return e;
}

export interface ColourReadOptions {
  /** The colour set of the place an arc or a marking belongs to. */
  own?: string;
  /** Amounts of tokens are real numbers (continuous places), so `/` in them divides real numbers. */
  realAmounts?: boolean;
  /** The expression is a number that need not be whole: `/` divides real numbers. */
  real?: boolean;
}

/** Settles what depends on the colour sets: +x and -x, all() and the kind of division. */
function settle(e: Expr, scope: ColourScope, o: ColourReadOptions): Expr {
  const plain = { real: o.real, realAmounts: o.realAmounts };
  switch (e.k) {
    case "tuple": {
      const parts = productParts(o.own, scope);
      return { ...e, items: e.items.map((x, i) => settle(x, scope, { ...plain, own: parts?.[i] })) };
    }
    case "un":
      return { ...e, e: settle(e.e, scope, plain) };
    case "bin": {
      if (e.op === "++") return { ...e, l: settle(e.l, scope, o), r: settle(e.r, scope, o) };
      if (e.op === "`") return { ...e, l: settle(e.l, scope, { real: o.realAmounts ?? o.real }), r: settle(e.r, scope, o) };
      const l = settle(e.l, scope, plain);
      const r = settle(e.r, scope, plain);
      return e.op === "/" && !o.real ? { k: "call", name: "div", args: [l, r] } : { ...e, l, r };
    }
    case "call": {
      if (e.name === NEXT || e.name === PREVIOUS) return neighbour(e.name === NEXT, settle(e.args[0], scope, o), scope, o.own);
      if (e.name === "all" && !e.args.length) return o.own ? { ...e, args: [{ k: "id", name: o.own }] } : e;
      if (e.name === "when") return { ...e, args: [settle(e.args[0], scope, {}), settle(e.args[1], scope, o)] };
      return { ...e, args: e.args.map((a) => settle(a, scope, plain)) };
    }
    default:
      return e;
  }
}

function neighbour(next: boolean, e: Expr, scope: ColourScope, own: string | undefined): Expr {
  const set = setOfExpr(e, scope) ?? (e.k === "tuple" ? own : undefined);
  const type = set === undefined ? undefined : scope.sets.get(set)?.type;
  if (type === "bool") return { k: "un", op: "not", e };
  if (type === "dot") return e;
  // An enumeration value says itself which colour set it belongs to.
  if (type === "enum" || type === "string") return { k: "call", name: next ? "succ" : "pred", args: [e] };
  if (type) return { k: "call", name: next ? "succ" : "pred", args: [e, { k: "id", name: set! }] };
  return next ? e : { k: "un", op: "-", e };
}

/** The text of an expression, or `src` if that already says the same to @pns/core. */
function textOf(e: Expr, src: string): string {
  try {
    if (JSON.stringify(parse(src)) === JSON.stringify(e)) return src;
  } catch {
    // Only Snoopy can read it as it stands.
  }
  return printExpr(e, PLAIN);
}

/**
 * An expression over colours from a Snoopy file, in the language of @pns/core. Text that means the
 * same in both is returned as it stands. Throws ExprError if it cannot be read.
 */
export function fromSnoopyColours(src: string, scope: ColourScope, options: ColourReadOptions = {}): string {
  const text = src.trim();
  return text ? textOf(settle(parseColours(text), scope, options), text) : "";
}

const X: Expr = { k: "id", name: "x" };
const part = (e: Expr, i: number): Expr => ({ k: "call", name: "component", args: [e, { k: "num", v: i + 1 }] });

/**
 * A condition on the colours of a set, as a predicate of @pns/core, where `x` is the colour. In
 * Snoopy declared variables stand for the colour, or for the parts of a colour of a product set:
 * those of their own colour set, or those that a tuple such as (x,y) assigns to them.
 */
export function fromSnoopyPredicate(src: string, set: string, scope: ColourScope, tuple = ""): string {
  const text = src.trim() || "true";
  const e = settle(parseColours(text), scope, {});
  const standsFor = new Map<string, Expr>();
  const also: Expr[] = [];
  const assign = (item: Expr, value: Expr): void => {
    if (item.k === "tuple") item.items.forEach((y, i) => assign(y, part(value, i)));
    else if (item.k === "id" && scope.variables.has(item.name) && !standsFor.has(item.name)) standsFor.set(item.name, value);
    else also.push({ k: "bin", op: "=", l: value, r: item });
  };
  const parts = productParts(set, scope);
  const assignment = parts && tuple.includes(",") ? settle(parseColours(tuple), scope, {}) : undefined;
  if (assignment) assign(assignment, X);
  // In the order in which the condition names them.
  const names = new Set<string>();
  walk(e, (y) => y.k === "id" && scope.variables.has(y.name) && !standsFor.has(y.name) && names.add(y.name));
  const bySet = new Map<string, string[]>();
  for (const v of names) {
    const own = scope.variables.get(v)!;
    if (!parts || own === set) standsFor.set(v, X);
    else bySet.set(own, [...(bySet.get(own) ?? []), v]);
  }
  for (const [own, vs] of bySet) {
    const places = parts!.flatMap((p, i) => (p === own ? [i] : []));
    if (vs.length > places.length) throw new ExprError(`the variable ${vs[places.length]} of the colour set ${own} does not fit into ${set}`);
    if (vs.length === 1) for (const i of places) assign({ k: "id", name: vs[0] }, part(X, i));
    else vs.forEach((v, k) => assign({ k: "id", name: v }, part(X, places[k])));
  }
  const resolve = (y: Expr) => replaced(y, (z) => (z.k === "id" ? standsFor.get(z.name) : undefined));
  const whole = also.reduce<Expr>((l, r) => ({ k: "bin", op: "and", l, r: resolve(r) }), resolve(e));
  return textOf(whole, text);
}

/** The predicate of @pns/core that holds for exactly these whole numbers (ascending). */
export function rangesPredicate(numbers: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < numbers.length; ) {
    let j = i;
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j] + 1) j++;
    out.push(i === j ? `x = ${numbers[i]}` : `x >= ${numbers[i]} & x <= ${numbers[j]}`);
    i = j + 1;
  }
  return out.join(" | ") || "false";
}

/** A list or range of colours of a set as a predicate of @pns/core. Throws ExprError. */
export function listPredicate(list: string, set: string, scope: ColourScope, constant: (name: string) => number | undefined): string {
  switch (baseSet(set, scope)?.type) {
    case "int":
      return rangesPredicate(wholeNumbers(list, constant));
    case "enum":
    case "string":
      return colourNames(list, constant).map((v) => `x = ${v}`).join(" | ") || "false";
    case "product":
      return splitTop(list, ",").map((v) => `x = ${fromSnoopyColours(v, scope, { own: set })}`).join(" | ");
    default:
      throw new ExprError(`"${list}" is no condition on the colours of ${set}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Writing

export interface ColourWriteOptions {
  /** The colour set of the place an arc or a marking belongs to. */
  own?: string;
  /** New names for places, constants and so on. */
  rename?: (name: string) => string;
  /** Constants to replace by what they stand for. */
  constants?: ReadonlyMap<string, Expr>;
}

/** Functions of @pns/core that Snoopy's colour expressions know too; the declared ones come on top. */
const SNOOPY_FUNCTIONS = new Set(["abs", "all", "succ", "pred", "component", "elemOf", "when", "div"]);

/** Comparisons that Snoopy only knows for whole numbers. */
const ORDER = new Set(["<", "<=", ">", ">="]);

/**
 * An expression over colours for a Snoopy or CANDL file. `lost` names what Snoopy has no words for,
 * in which case the text still needs work there.
 */
export function toSnoopyColours(src: string, scope: ColourScope, declared: ReadonlySet<string>, options: ColourWriteOptions = {}): { text: string; lost?: string } {
  let e: Expr;
  try {
    e = parse(src);
  } catch {
    return { text: snoopyOperators(src) }; // Reported when the net is checked.
  }
  let same = true;
  let lost: string | undefined;
  const { constants, rename } = options;
  if (constants?.size)
    e = replaced(e, (x) => {
      const value = x.k === "id" && !scope.variables.has(x.name) ? constants.get(x.name) : undefined;
      if (value) same = false;
      return value;
    });
  const isText = (name: string) => !scope.variables.has(name) && scope.sets.get(scope.setOf(name) ?? "")?.type === "string";
  const visit = (x: Expr): void => {
    switch (x.k) {
      case "id":
        if (isText(x.name) || id(x.name) !== x.name) same = false;
        break;
      case "call":
        if (declared.has(x.name)) break;
        same = false;
        if (!SNOOPY_FUNCTIONS.has(x.name)) lost ??= `${x.name}()`;
        break;
      case "un":
        if (x.op === "-") same = false;
        break;
      case "bin":
        if (x.op === "^") same = false;
        if (ORDER.has(x.op)) {
          const set = [x.l, x.r].map((y) => scope.sets.get(setOfExpr(y, scope) ?? "")).find((c) => c && c.type !== "int");
          if (set) lost ??= `an order of the colours of "${set.name}"`;
        }
        break;
    }
  };
  const id = (name: string) => (rename && !scope.variables.has(name) ? rename(name) : name);
  walk(e, visit);
  if (same) return { text: snoopyOperators(src), ...(lost && { lost }) };

  // Levels of Snoopy's grammar, from the loosest to the tightest.
  const [SUM, TERM, OR, AND, COMPARE, ADD, MUL, UNARY, PART, ATOM] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const print = (x: Expr, least: number): string => {
    const [text, level] = write(x);
    return level < least ? `(${text})` : text;
  };
  const binary = (op: string, l: Expr, r: Expr, level: number, left = level): [string, number] => [`${print(l, left)}${op}${print(r, level + 1)}`, level];
  const write = (x: Expr): [string, number] => {
    switch (x.k) {
      case "num":
        // A minus sign would mean the previous colour.
        return x.v < 0 ? [`0-${-x.v}`, ADD] : [String(x.v), ATOM];
      case "bool":
        return [String(x.v), ATOM];
      case "id":
        return [isText(x.name) ? `"${x.name}"` : id(x.name), ATOM];
      case "tuple":
        return [`(${x.items.map((y) => print(y, OR)).join(",")})`, ATOM];
      case "un":
        return x.op === "not" ? [`!${print(x.e, PART)}`, UNARY] : [`0-${print(x.e, UNARY)}`, ADD];
      case "bin":
        switch (x.op) {
          case "++":
            return [`${print(x.l, SUM)}++${print(x.r, TERM)}`, SUM];
          case "`":
            return [`${print(x.l, OR)}\`${print(x.r, OR)}`, TERM];
          case "or":
            return binary(" | ", x.l, x.r, OR);
          case "and":
            return binary(" & ", x.l, x.r, AND);
          case "+":
          case "-":
            return binary(x.op, x.l, x.r, ADD);
          case "*":
          case "/":
          case "%":
            return binary(x.op, x.l, x.r, MUL);
          case "^":
            // Snoopy's colour expressions give ^ no precedence over *.
            return [`${print(x.l, PART)}^${print(x.r, PART)}`, MUL - 0.5];
          default:
            return binary(x.op, x.l, x.r, COMPARE, COMPARE + 1);
        }
      case "call": {
        const [a, b] = x.args;
        const call = (): [string, number] => [`${x.name}(${x.args.map((y) => print(y, OR)).join(",")})`, ATOM];
        if (declared.has(x.name)) return call();
        switch (x.name) {
          case "all":
            if (!a || (a.k === "id" && a.name === options.own)) return ["all()", ATOM];
            lost ??= "all() of another colour set";
            return call();
          case "succ":
          case "pred": {
            if (!a) return call();
            const sign = x.name === "succ" ? "+" : "-";
            const set = setOfExpr(a, scope) ?? (a.k === "tuple" ? options.own : undefined);
            const type = set === undefined ? undefined : scope.sets.get(set)?.type;
            // Without a colour set the next whole number is just one more.
            if (!b && type !== "enum" && type !== "string") return [`${print(a, ADD)}${sign}1`, ADD];
            if (b && !(b.k === "id" && b.name === set)) lost ??= `${x.name}() in the colour set of another variable`;
            return [`${sign}${print(a, PART)}`, UNARY];
          }
          case "component":
            if (!a || b?.k !== "num") return call();
            return [`${print(a, PART)}:${b.v}`, PART];
          case "elemOf":
            if (!b) return call();
            return [`${print(a, ADD)} elemOf ${print(b, ADD)}`, COMPARE];
          case "when":
            if (!b) return call();
            return [`[${print(a, OR)}]${print(b, TERM)}`, TERM];
          case "div":
            if (!b) return call();
            return binary("/", a, b, MUL);
          default:
            return call();
        }
      }
    }
  };
  const text = print(e, SUM);
  return lost === undefined ? { text } : { text, lost };
}

/**
 * What an arc moves or a place holds, for a file in which the tokens of a {dot} place are written
 * n`dot: here a plain number on such a place means that many of them.
 */
export function withDots(src: string, set: string, scope: ColourScope): string {
  if (baseSet(set, scope)?.type !== "dot" && scope.sets.has(set)) return src;
  let e: Expr;
  try {
    e = parse(src);
  } catch {
    return src;
  }
  const tokens = (x: Expr): Expr => {
    if (x.k === "bin" && x.op === "++") return { ...x, l: tokens(x.l), r: tokens(x.r) };
    if (x.k === "call" && x.name === "when" && x.args.length === 2) return { ...x, args: [x.args[0], tokens(x.args[1])] };
    const isDot = (x.k === "bin" && x.op === "`") || (x.k === "call" && x.name === "all") || (x.k === "id" && (x.name === "dot" || baseSet(scope.setOf(x.name), scope)?.type === "dot"));
    return isDot ? x : { k: "bin", op: "`", l: x, r: { k: "id", name: "dot" } };
  };
  return textOf(tokens(e), src);
}

/**
 * The predicate of a subset with declared variables in the place of `x`, as Snoopy wants it.
 * `variables(set, n)` gives n variables of a colour set. Undefined if variables cannot say it, such
 * as a predicate on a colour of a product set as a whole.
 */
export function toSnoopyPredicate(
  c: ColourSetDecl,
  scope: ColourScope,
  declared: ReadonlySet<string>,
  variables: (set: string, n: number) => string[],
  options: ColourWriteOptions = {},
): { text: string; lost?: string } | undefined {
  const parent = c.components?.[0] ?? "";
  let e: Expr;
  try {
    e = parse(c.predicate?.trim() || "true");
  } catch {
    return { text: snoopyOperators(c.predicate ?? "") }; // Reported when the net is checked.
  }
  const parts = productParts(parent, scope);
  const names = new Map<number, string>();
  const known = new Map(scope.variables);
  const variable = (set: string, n: number) => {
    const out = variables(set, n);
    for (const v of out) known.set(v, set);
    return out;
  };
  const partOf = (y: Expr) => (y.k === "call" && y.name === "component" && y.args[0]?.k === "id" && y.args[0].name === "x" && y.args[1]?.k === "num" ? y.args[1].v - 1 : undefined);
  if (parts) {
    const used: number[] = [];
    walk(e, (y) => {
      const i = partOf(y);
      if (i !== undefined && !used.includes(i)) used.push(i);
    });
    for (const own of new Set(used.map((i) => parts[i]))) {
      if (own === undefined) return undefined;
      // Variables of the same colour set are assigned to the parts in the order in which they are named.
      const places = parts.flatMap((p, i) => (p === own ? [i] : []));
      const named = used.filter((i) => parts[i] === own);
      if (named.join() !== places.join()) return undefined;
      variable(own, places.length).forEach((v, k) => names.set(places[k], v));
    }
  }
  let whole = false;
  const e2 = replaced(e, (y) => {
    const i = parts && partOf(y);
    if (i !== undefined) return { k: "id", name: names.get(i)! };
    if (y.k !== "id" || y.name !== "x") return undefined;
    if (parts) whole = true;
    return parts ? undefined : { k: "id", name: variable(parent, 1)[0] };
  });
  if (whole) return undefined;
  const all: ColourScope = { sets: scope.sets, variables: known, setOf: (name) => known.get(name) ?? scope.setOf(name) };
  const r = toSnoopyColours(printExpr(e2, PLAIN), all, declared, options);
  // Without one of these Snoopy takes the text for a list of colours.
  return /[<>=]|\b(true|false)\b/.test(r.text) ? r : { ...r, text: `(${r.text})=true` };
}

/** Snoopy's operators & | ! = <> for and, or, not, == and !=. The rest of the text stays as it is. */
export function snoopyOperators(s: string): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'") {
      const j = s.indexOf(c, i + 1);
      const end = j < 0 ? s.length : j + 1;
      out += s.slice(i, end);
      i = end;
      continue;
    }
    if (s.startsWith("&&", i)) (out += "&"), (i += 2);
    else if (s.startsWith("||", i)) (out += "|"), (i += 2);
    else if (s.startsWith("==", i)) (out += "="), (i += 2);
    else if (s.startsWith("!=", i)) (out += "<>"), (i += 2);
    else if (/[A-Za-z_]/.test(c) && !/[A-Za-z0-9_.]/.test(s[i - 1] ?? "")) {
      const m = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(s.slice(i))![0];
      out += m === "and" ? "&" : m === "or" ? "|" : m === "not" ? "!" : m;
      i += m.length;
    } else (out += c), i++;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Lists and ranges of colours

const MAX_COLOURS = 100_000;
/** The characters a range of texts runs through, in their order. */
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * The whole numbers of a list such as "1-5, 8" in ascending order, each once. A range may run
 * either way and its ends may be constants. Throws ExprError.
 */
export function wholeNumbers(list: string, constant: (name: string) => number | undefined): number[] {
  const out = new Set<number>();
  const one = (s: string): number => {
    const v = /^[+-]?\d+$/.test(s) ? Number(s) : /^[A-Za-z_]\w*$/.test(s) ? constant(s) : undefined;
    if (v === undefined || !Number.isSafeInteger(v)) throw new ExprError(`"${s}" is not a whole number`);
    return v;
  };
  for (const item of list.split(",").map((s) => s.trim())) {
    if (!item) continue;
    const range = /^([+-]?\w+)\s*-\s*([+-]?\w+)$/.exec(item);
    const a = one(range ? range[1] : item);
    const b = range ? one(range[2]) : a;
    if (out.size + Math.abs(b - a) >= MAX_COLOURS) throw new ExprError("there are too many colours");
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.add(i);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * The colours of an enumeration or string set: single ones, ranges such as g1-g9 or a-f, and
 * groups that are combined with each other, such as [g][1-3][a,b]. Throws ExprError.
 */
export function colourNames(list: string, constant: (name: string) => number | undefined): string[] {
  if (!list.includes("[")) return nameList(list, constant);
  const groups = [...list.matchAll(/\[([^[\]]*)\]/g)];
  if (list.replace(/\[[^[\]]*\]/g, "").trim() !== "") throw new ExprError("the brackets do not match");
  let out = [""];
  for (const g of groups) {
    const part = nameList(g[1], constant);
    if (out.length * part.length > MAX_COLOURS) throw new ExprError("there are too many colours");
    out = out.flatMap((a) => part.map((b) => a + b));
  }
  return out;
}

function nameList(list: string, constant: (name: string) => number | undefined): string[] {
  const out: string[] = [];
  for (const item of splitTop(list, ",").map((s) => s.trim().replace(/^"(.*)"$/, "$1"))) {
    if (!item) continue;
    const range = /^(\w+)\s*-\s*(\w+)$/.exec(item);
    if (!range) {
      out.push(item);
      continue;
    }
    const from = range[1];
    const c = constant(range[2]);
    const to = c === undefined ? range[2] : String(c);
    const part = /^\d+$/.test(from) && /^\d+$/.test(to) ? wholeNumbers(`${from}-${to}`, constant).map(String) : textRange(from, to);
    if (out.length + part.length > MAX_COLOURS) throw new ExprError("there are too many colours");
    for (const p of part) out.push(p);
  }
  return out;
}

/** All texts between two of the same length, counting up through the alphabet from the last character on. */
function textRange(a: string, b: string): string[] {
  if (a.length !== b.length) throw new ExprError(`the ends of the range ${a}-${b} differ in length`);
  const [from, to] = a < b ? [a, b] : [b, a];
  const digits = [...from].map((c) => ALPHABET.indexOf(c));
  if (digits.includes(-1)) throw new ExprError(`the range ${a}-${b} cannot be read`);
  const out: string[] = [];
  for (;;) {
    const s = digits.map((d) => ALPHABET[d]).join("");
    if (s > to) break;
    out.push(s);
    if (out.length > MAX_COLOURS) throw new ExprError("there are too many colours");
    let i = digits.length - 1;
    while (i >= 0 && digits[i] === ALPHABET.length - 1) digits[i--] = 0;
    if (i < 0) break;
    digits[i]++;
  }
  return out;
}

/** The text of a colour in an expression. */
export function colourText(v: Value): string {
  return Array.isArray(v) ? `(${v.map(colourText).join(",")})` : String(v);
}
