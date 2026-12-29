// Reads the sorts, variables and terms of high-level PNML nets (ISO/IEC 15909-2: symmetric nets, and
// the finite part of high-level Petri net graphs) as colour sets, variables and expressions.
//
// Names in PNML are free text and need not be unique, because everything refers to ids. Here they
// must be identifiers, so a name that is none, or that is taken, is changed.

import { ColourSetDecl, DOT, Expr, VariableDecl, calls, identifiers, parse } from "@pns/core";
import { PLAIN, Warn, printExpr } from "./text-common";
import { XNode, attr, kid, kids, local, path } from "./xml";

/** Something that has no counterpart here; the message names it. */
export class Unsupported extends Error {}

/** A part of a sum of tokens: how many of a colour, and the condition under which they are there. */
interface Part {
  count: Expr;
  colour: Expr;
  when?: Expr;
}

/** A colour, and the colour set it is known to be of. */
interface Colour {
  e: Expr;
  set?: string;
}

/** Sums with more parts than this are refused. */
const MAX_PARTS = 20_000;
/** Differences are worked out colour by colour, and each is compared with every other. */
const MAX_DIFFERENCE = 2000;
/** Operators that a file declares may use each other this deep. */
const MAX_CALLS = 50;

const number = (v: number): Expr => ({ k: "num", v });
const ident = (name: string): Expr => ({ k: "id", name });
const infix = (op: string, l: Expr, r: Expr): Expr => ({ k: "bin", op, l, r });
const call = (name: string, ...args: Expr[]): Expr => ({ k: "call", name, args });
const both = (a: Expr | undefined, b: Expr | undefined): Expr | undefined => (a && b ? infix("and", a, b) : a ?? b);
const times = (a: Expr, b: Expr): Expr => (a.k === "num" && b.k === "num" ? number(a.v * b.v) : a.k === "num" && a.v === 1 ? b : b.k === "num" && b.v === 1 ? a : infix("*", a, b));

function negated(e: Expr): Expr {
  if (e.k === "un" && e.op === "not") return e.e;
  if (e.k === "bin" && e.op === "=") return { ...e, op: "<>" };
  if (e.k === "bin" && (e.op === "and" || e.op === "or")) return infix(e.op === "and" ? "or" : "and", negated(e.l), negated(e.r));
  return { k: "un", op: "not", e };
}

/** Comparisons of colours, of colours of a range, of whole numbers, and of the classes of a partition. */
const COMPARISONS: Readonly<Record<string, string>> = {
  equality: "=",
  eq: "=",
  inequality: "<>",
  neq: "<>",
  lessthan: "<",
  lt: "<",
  lessthanorequal: "<=",
  leq: "<=",
  greaterthan: ">",
  gt: ">",
  greaterthanorequal: ">=",
  geq: ">=",
  ltp: "<",
  gtp: ">",
};

/** Functions that an expression in a file may call, besides the names it declares. */
const FUNCTIONS: ReadonlySet<string> = new Set(["all", "succ", "pred", "elemOf", "when", "component", "empty", "div"]);

/** Names for the colour sets of sorts that have none. */
const UNNAMED: Readonly<Record<string, string>> = { bool: "Bool", finiteintrange: "Range", productsort: "Product", cyclicenumeration: "Enumeration", finiteenumeration: "Enumeration" };

const nameOf = (n: XNode): string => (attr(n, "name") ?? attr(n, "id") ?? "").trim();
const idOf = (n: XNode): string => attr(n, "id") ?? nameOf(n);

/** A term without the <subterm> around it, which some files leave out and others write twice. */
export function bare(t: XNode): XNode {
  if (local(t) !== "subterm") return t;
  const inner = kids(t)[0];
  if (!inner) throw new Unsupported("an empty subterm");
  return bare(inner);
}

/** The terms a term is made of. */
const subterms = (t: XNode): XNode[] => kids(t).map(bare);

export class PnmlTerms {
  readonly colourSets: ColourSetDecl[] = [];
  readonly variables: VariableDecl[] = [];

  /** Names in use, and those that had to be changed. */
  private taken = new Set<string>([DOT, "and", "or", "not", "true", "false"]);
  private changed: string[] = [];
  /** The elements that declare something, by id. */
  private sorts = new Map<string, XNode>();
  private operators = new Map<string, XNode>();
  /** What an id stands for, or why it stands for nothing here. */
  private setById = new Map<string, string>();
  private colourById = new Map<string, Colour>();
  private variableById = new Map<string, VariableDecl>();
  private partById = new Map<string, Colour[]>();
  private partitions = new Map<string, string[]>();
  private unreadable = new Map<string, string>();
  /** Sorts being read: one that is met again is made of itself. */
  private busy = new Set<string>();
  /** The place of each enumeration value in the first set that has it, and the sets that share values. */
  private position = new Map<string, number>();
  private sharing = new Set<string>();
  /** The arguments of the operators being written out. */
  private scopes: ReadonlyMap<string, Colour>[] = [];

  /** `declarations` are the <declaration> elements of the net and its pages. */
  constructor(declarations: XNode[], warn: Warn) {
    const found = declarations.flatMap((d) => kids(path(d, "structure", "declarations") ?? kid(d, "declarations") ?? kid(d, "structure") ?? d));
    const partitions: XNode[] = [];
    const variables: XNode[] = [];
    for (const d of found) {
      const kind = local(d);
      if (kind === "namedsort") this.sorts.set(idOf(d), d);
      else if (kind === "variabledecl") variables.push(d);
      else if (kind === "namedoperator") this.operators.set(idOf(d), d);
      else if (kind === "partition") partitions.push(d);
      else if (!["text", "name", "graphics", "toolspecific"].includes(kind)) warn(`The declaration <${kind}> is not supported and was ignored.`);
    }
    for (const id of this.sorts.keys()) this.attempt(id, () => this.named(id));
    for (const p of partitions) {
      const parts = kids(p, "partitionelement");
      for (const part of parts) this.attempt(idOf(part), () => this.partById.set(idOf(part), kids(part).map((c) => this.colour(c))));
      this.partitions.set(idOf(p), parts.map(idOf));
    }
    for (const v of variables) {
      const id = idOf(v);
      this.attempt(id, () => {
        const decl = { name: this.fresh(nameOf(v)), colourSet: this.sort(kids(v)[0], `the type of variable ${nameOf(v)}`) };
        this.variables.push(decl);
        this.variableById.set(id, decl);
      });
    }
    if (this.changed.length)
      warn(`Names here consist of letters, digits and _, and none has two meanings, so some were changed: ${this.changed.slice(0, 5).join(", ")}${this.changed.length > 5 ? ` and ${this.changed.length - 5} more` : ""}.`);
  }

  /** What cannot be read only matters where it is used. */
  private attempt(id: string, read: () => unknown): void {
    try {
      read();
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      this.unreadable.set(id, e.message);
    }
  }

  // ---- names -----------------------------------------------------------------------------------

  /** The name itself, or one with a number if it is taken. */
  private unused(name: string): string {
    let id = name;
    for (let i = 2; this.taken.has(id); i++) id = `${name}_${i}`;
    return id;
  }

  /** An identifier for a name of the file, as close to it as possible. */
  private fresh(name: string): string {
    const id = this.unused(identifier(name));
    this.taken.add(id);
    if (id !== name) this.changed.push(`"${name}" is ${id}`);
    return id;
  }

  // ---- sorts -----------------------------------------------------------------------------------

  /** The colour set of a sort, wherever it stands. */
  sort(n: XNode | undefined, what: string): string {
    if (n && local(n) === "usersort") return this.named(attr(n, "declaration") ?? "");
    if (n && local(n) === "dot") return this.dotSet();
    // A sort without a name gets a colour set of its own; equal ones share it.
    const key = n ? outline(n) : "";
    const known = this.setById.get(key);
    if (known !== undefined) return known;
    const set = this.declare(n, this.unused(UNNAMED[n ? local(n) : ""] ?? "Colours"), what);
    this.setById.set(key, set);
    return set;
  }

  private named(id: string): string {
    const known = this.setById.get(id);
    if (known !== undefined) return known;
    const n = this.sorts.get(id);
    // Several tools use the sort of black tokens without declaring it.
    if (!n && /^dot$/i.test(id)) return this.dotSet();
    const problem = this.unreadable.get(id) ?? (n ? "" : `the sort "${id}", which is not declared`);
    if (problem) throw new Unsupported(problem);
    if (this.busy.has(id)) throw new Unsupported(`the sort "${nameOf(n!)}", which is made of itself`);
    this.busy.add(id);
    try {
      const set = this.declare(kids(n!)[0], nameOf(n!), `the sort "${nameOf(n!)}"`);
      this.setById.set(id, set);
      return set;
    } finally {
      this.busy.delete(id);
    }
  }

  /** The set of black tokens: the declared one, or a new one at the top of the list. */
  dotSet(): string {
    const known = this.colourSets.find((c) => c.type === "dot");
    if (known) return known.name;
    const name = this.unused("Dot");
    this.taken.add(name);
    this.colourSets.unshift({ name, type: "dot" });
    return name;
  }

  /** Whether the places of a colour set hold black tokens. */
  isBlack(set: string | undefined): boolean {
    return set !== undefined && this.original(set).type === "dot";
  }

  /** Declare the colour set of a sort. The sets it is made of come first in the list. */
  private declare(n: XNode | undefined, name: string, what: string): string {
    const kind = n ? local(n) : "";
    const add = (decl: Omit<ColourSetDecl, "name">): string => {
      const set = { name: this.fresh(name), ...decl };
      this.colourSets.push(set);
      return set.name;
    };
    switch (kind) {
      case "dot":
        return /^dot$/i.test(name) ? this.dotSet() : add({ type: "dot" });
      case "bool":
        return add({ type: "bool" });
      case "finiteintrange": {
        const [min, max] = [Number(attr(n, "start")), Number(attr(n, "end"))];
        if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || max < min) throw new Unsupported(`the range from ${attr(n, "start")} to ${attr(n, "end")} in ${what}`);
        return add({ type: "int", min, max });
      }
      case "cyclicenumeration":
      case "finiteenumeration":
        return this.enumeration(kids(n!, "feconstant"), add);
      case "productsort": {
        const components = kids(n!).map((c) => this.sort(c, what));
        if (!components.length) throw new Unsupported(`an empty product in ${what}`);
        return add(components.length > 1 ? { type: "product", components } : this.sameAs(components[0]));
      }
      case "usersort":
        return add(this.sameAs(this.sort(n, what)));
      case "":
        throw new Unsupported(what);
      default:
        throw new Unsupported(`the sort <${kind}> in ${what}`);
    }
  }

  /** Another name for a colour set. */
  private sameAs(set: string): Omit<ColourSetDecl, "name"> {
    return this.original(set).type === "dot" ? { type: "dot" } : { type: "alias", components: [set] };
  }

  private enumeration(constants: XNode[], add: (decl: Omit<ColourSetDecl, "name">) => string): string {
    // Constants that share a name (TAPAAL gives them that of the sort) differ by their ids.
    const uses = new Map<string, number>();
    for (const c of constants) uses.set(nameOf(c), (uses.get(nameOf(c)) ?? 0) + 1);
    const names = constants.map((c) => (uses.get(nameOf(c))! > 1 ? idOf(c) : nameOf(c)));
    const known = (set: string, colour: (i: number) => Expr) => {
      constants.forEach((c, i) => this.colourById.set(idOf(c), { e: colour(i), set }));
      return set;
    };
    // Constants called 1, 2, 3 are the colours of a range, and false and true those of bool.
    const first = Number(names[0]);
    if (Number.isSafeInteger(first) && names.every((n, i) => n === String(first + i))) return known(add({ type: "int", min: first, max: first + names.length - 1 }), (i) => number(first + i));
    if (names.length === 2 && names[0] === "false" && names[1] === "true") return known(add({ type: "bool" }), (i) => ({ k: "bool", v: i === 1 }));

    // Enumerations may share values if they stand in the same order in each: the first set that has a
    // value tells its place.
    const ids = names.map(identifier);
    const places = ids.map((v, i) => this.position.get(v) ?? i);
    const inOrder = new Set(ids).size === ids.length && places.every((p, i) => i === 0 || p > places[i - 1]);
    const values = names.map((name, i) => (inOrder && this.position.has(ids[i]) ? ids[i] : this.fresh(name)));
    const shares = values.some((v) => this.position.has(v));
    const set = add({ type: "enum", values });
    if (shares) this.sharing.add(set);
    values.forEach((v, i) => {
      if (!this.position.has(v)) this.position.set(v, i);
    });
    return known(set, (i) => ident(values[i]));
  }

  /** The declaration of a colour set, or of the one it is another name for. */
  private original(set: string): ColourSetDecl {
    let c = this.colourSets.find((x) => x.name === set)!;
    while (c.type === "alias") c = this.colourSets.find((x) => x.name === c.components![0])!;
    return c;
  }

  /** The parts of a product set. */
  private components(set: string | undefined): string[] | undefined {
    const c = set === undefined ? undefined : this.original(set);
    return c?.type === "product" ? c.components : undefined;
  }

  /** The colours of a set, one by one. */
  private colours(set: string): Expr[] {
    const c = this.original(set);
    const limited = (n: number) => {
      if (n > MAX_PARTS) throw new Unsupported(`a sum over the ${n} colours of ${set}`);
    };
    switch (c.type) {
      case "dot":
        return [ident(DOT)];
      case "bool":
        return [false, true].map((v) => ({ k: "bool", v }));
      case "int":
        limited(c.max! - c.min! + 1);
        return Array.from({ length: c.max! - c.min! + 1 }, (_, i) => number(c.min! + i));
      case "product": {
        const parts = c.components!.map((x) => this.colours(x));
        limited(parts.reduce((n, p) => n * p.length, 1));
        return parts.reduce<Expr[][]>((acc, p) => acc.flatMap((head) => p.map((v) => [...head, v])), [[]]).map((items) => ({ k: "tuple", items }));
      }
      default:
        return c.values!.map(ident);
    }
  }

  // ---- terms -----------------------------------------------------------------------------------

  /**
   * The tokens of a marking or an arc, as an expression; "" for none. `own` is the colour set of the
   * place. With `each`, there are so many of each colour, whatever the term says.
   */
  tokens(t: XNode, own: string | undefined, each?: number): string {
    const parts = this.sum(t, own).map(({ count, colour, when }) => {
      const term = infix("`", each === undefined ? count : number(each), colour);
      return printExpr(when ? call("when", when, term) : term, PLAIN);
    });
    // A long sum without brackets would be nested too deeply for the parser.
    const LINE = 500;
    if (parts.length <= LINE) return parts.join(" ++ ");
    const lines: string[] = [];
    for (let i = 0; i < parts.length; i += LINE) lines.push(`(${parts.slice(i, i + LINE).join(" ++ ")})`);
    return lines.join(" ++ ");
  }

  /** A condition, as an expression. */
  condition(t: XNode): string {
    return printExpr(this.truth(t), PLAIN);
  }

  /** Whether a text can be used as it is: an expression that only uses names of this file. */
  reads(text: string): boolean {
    try {
      const e = parse(text);
      const known = (name: string) => name === DOT || this.position.has(name) || this.colourSets.some((c) => c.name === name) || this.variables.some((v) => v.name === name);
      return [...identifiers(e)].every(known) && calls(e).every((c) => FUNCTIONS.has(c.name));
    } catch {
      return false;
    }
  }

  /** The number of tokens that a term stands for, for a net without colours. */
  size(t: XNode): number {
    try {
      return this.explicit(this.sum(t, undefined)).reduce((n, p) => n + (p.count.k === "num" ? p.count.v : 1), 0);
    } catch {
      return 1;
    }
  }

  private sum(t: XNode, own: string | undefined): Part[] {
    const kind = local(t);
    const limited = (parts: Part[]) => {
      if (parts.length > MAX_PARTS) throw new Unsupported(`a sum of ${parts.length} terms`);
      return parts;
    };
    switch (kind) {
      case "empty":
        return [];
      case "all":
        return [{ count: number(1), colour: this.every(this.sort(kids(t)[0], "an <all> term")) }];
      case "add":
        return limited(subterms(t).flatMap((s) => this.sum(s, own)));
      case "numberof":
      case "scalarproduct": {
        // The number may be missing, which means 1; of several colours there are as many of each.
        const subs = subterms(t);
        const n = this.constant(subs[0]) ?? 1;
        if (this.constant(subs[0]) !== undefined) subs.shift();
        if (!subs.length) throw new Unsupported(`an incomplete <${kind}> term`);
        return limited(subs.flatMap((s) => this.sum(s, own))).map((p) => ({ ...p, count: times(number(n), p.count) }));
      }
      case "subtract": {
        const [first, ...rest] = subterms(t).map((s) => this.explicit(this.sum(s, own)));
        return first ? this.difference(first, rest.flat()) : [];
      }
      case "tuple": {
        const subs = subterms(t);
        if (subs.length === 1) return this.sum(subs[0], own);
        const parts = this.components(own);
        const columns = subs.map((s, i) => this.sum(s, parts?.[i]));
        const whole = this.wholeProduct(columns, own);
        if (whole) return [{ count: number(1), colour: this.every(whole) }];
        const rows = columns.map((c) => this.explicit(c));
        const n = rows.reduce((k, r) => k * r.length, 1);
        if (n > MAX_PARTS) throw new Unsupported(`a sum of ${n} terms`);
        return rows
          .reduce<{ count: Expr; items: Expr[]; when?: Expr }[]>(
            (acc, r) => acc.flatMap((a) => r.map((p) => ({ count: times(a.count, p.count), items: [...a.items, p.colour], when: both(a.when, p.when) }))),
            [{ count: number(1), items: [] }],
          )
          .map(({ count, items, when }) => ({ count, colour: { k: "tuple", items }, when }));
      }
      case "useroperator": {
        const part = this.partById.get(attr(t, "declaration") ?? "");
        if (part) return part.map((c) => ({ count: number(1), colour: c.e }));
        const body = this.expanded(t, (b) => this.sum(b, own));
        if (body) return body;
      }
    }
    return [{ count: number(1), colour: this.colour(t, own).e }];
  }

  /** The value of a term that is a number, not a colour: a constant, or an operator that stands for one. */
  private constant(t: XNode | undefined): number | undefined {
    if (!t) return undefined;
    if (local(t) === "numberconstant") return wholeNumber(t);
    return local(t) === "useroperator" ? this.expanded(t, (body) => this.constant(body)) : undefined;
  }

  /** One token of each colour of a set. */
  private every(set: string): Expr {
    return this.original(set).type === "dot" ? ident(DOT) : call("all", ident(set));
  }

  /** The product set that a tuple of all colours of its parts covers. */
  private wholeProduct(columns: Part[][], own: string | undefined): string | undefined {
    const sets = columns.map((c) => {
      const [p] = c;
      if (c.length !== 1 || p.when || p.count.k !== "num" || p.count.v !== 1) return undefined;
      return p.colour.k === "call" && p.colour.name === "all" && p.colour.args[0].k === "id" ? this.original(p.colour.args[0].name).name : undefined;
    });
    if (sets.includes(undefined)) return undefined;
    const covers = (set: string) => {
      const parts = this.components(set);
      return parts?.length === sets.length && parts.every((p, i) => this.original(p).name === sets[i]);
    };
    if (own !== undefined && covers(own)) return own;
    return this.colourSets.find((c) => c.type === "product" && covers(c.name))?.name;
  }

  /** The parts with all(…) written out colour by colour. */
  private explicit(parts: Part[]): Part[] {
    if (!parts.some((p) => p.colour.k === "call" && p.colour.name === "all")) return parts;
    const out = parts.flatMap((p) => (p.colour.k === "call" && p.colour.name === "all" && p.colour.args[0].k === "id" ? this.colours(p.colour.args[0].name).map((colour) => ({ ...p, colour })) : [p]));
    if (out.length > MAX_PARTS) throw new Unsupported(`a sum of ${out.length} terms`);
    return out;
  }

  /** Whether an expression is a colour as such, not one that depends on the binding. */
  private isConstant(e: Expr): boolean {
    if (e.k === "tuple") return e.items.every((x) => this.isConstant(x));
    return e.k === "num" || e.k === "bool" || (e.k === "id" && (e.name === DOT || this.position.has(e.name)));
  }

  /** When two colours are the same: always, never, or under a condition. */
  private same(a: Expr, b: Expr): boolean | Expr {
    if (a.k === "tuple" && b.k === "tuple" && a.items.length === b.items.length) {
      let condition: Expr | undefined;
      for (let i = 0; i < a.items.length; i++) {
        const c = this.same(a.items[i], b.items[i]);
        if (c === false) return false;
        if (c !== true) condition = both(condition, c);
      }
      return condition ?? true;
    }
    if (a.k === "id" && b.k === "id" ? a.name === b.name : (a.k === "num" || a.k === "bool") && a.k === b.k && a.v === b.v) return true;
    return this.isConstant(a) && this.isConstant(b) ? false : infix("=", a, b);
  }

  /** The tokens that are left: here there is no minus for tokens, so each colour says when it stays. */
  private difference(all: Part[], taken: Part[]): Part[] {
    if (Math.max(all.length, taken.length) > MAX_DIFFERENCE) throw new Unsupported(`a difference of ${Math.max(all.length, taken.length)} terms`);
    const count = (p: Part) => {
      if (p.count.k !== "num") throw new Unsupported("a difference of terms that are differences themselves");
      return p.count.v;
    };
    // First each colour once, with all its tokens.
    const from: Part[] = [];
    for (const p of all) {
      const twin = from.findIndex((q) => this.same(p.colour, q.colour) !== false);
      if (twin < 0) from.push(p);
      else if (this.same(p.colour, from[twin].colour) === true && !p.when && !from[twin].when) from[twin] = { ...p, count: number(count(p) + count(from[twin])) };
      else throw new Unsupported("a difference with terms that may be the same colour");
    }
    return from.flatMap((p): Part[] => {
      let left = count(p);
      const removed: { n: number; when: Expr }[] = [];
      for (const q of taken) {
        const same = this.same(p.colour, q.colour);
        if (same === false) continue;
        const when = both(same === true ? undefined : same, q.when);
        if (when) removed.push({ n: count(q), when });
        else left -= count(q);
      }
      if (left <= 0) return [];
      if (removed.every((r) => r.n >= left)) return [{ count: number(left), colour: p.colour, when: removed.reduce((w, r) => both(w, negated(r.when)), p.when) }];
      return [{ ...p, count: removed.reduce<Expr>((n, r) => infix("-", n, call("when", r.when, number(r.n))), number(left)) }];
    });
  }

  private colour(t: XNode, own?: string): Colour {
    const kind = local(t);
    switch (kind) {
      case "variable": {
        const id = attr(t, "refvariable") ?? "";
        const argument = this.scopes[this.scopes.length - 1]?.get(id);
        if (argument) return argument;
        const v = this.variableById.get(id);
        if (!v) throw new Unsupported(this.unreadable.get(id) ?? `the variable "${id}", which is not declared`);
        return { e: ident(v.name), set: v.colourSet };
      }
      case "dotconstant":
        return { e: ident(DOT) };
      case "numberconstant":
        return { e: number(wholeNumber(t)), set: own };
      case "finiteintrangeconstant":
        return { e: number(wholeNumber(t)), set: own ?? this.setOf(t) };
      case "booleanconstant":
        return { e: { k: "bool", v: /^(true|1)$/i.test(attr(t, "value") ?? "") }, set: own };
      case "useroperator": {
        const id = attr(t, "declaration") ?? "";
        const c = this.colourById.get(id);
        if (c) return c;
        if (this.isDot(id)) return { e: ident(DOT) };
        const body = this.expanded(t, (b) => this.colour(b, own));
        if (!body) throw new Unsupported(`the operator "${id}"`);
        return body;
      }
      case "tuple": {
        const subs = subterms(t);
        if (subs.length === 1) return this.colour(subs[0], own);
        const parts = this.components(own);
        return { e: { k: "tuple", items: subs.map((s, i) => this.colour(s, parts?.[i]).e) }, set: own };
      }
      case "successor":
      case "predecessor": {
        const [sub] = subterms(t);
        if (!sub) throw new Unsupported(`an incomplete <${kind}> term`);
        const x = this.colour(sub, own);
        const set = x.set ?? own;
        if (set === undefined) throw new Unsupported(`a <${kind}> of a term without a known sort`);
        // An enumeration value tells its set, unless several sets have it.
        const plain = this.original(set).type === "enum" && ![...this.sharing].some((s) => this.sharesWith(s, set));
        return { e: call(kind === "successor" ? "succ" : "pred", x.e, ...(plain ? [] : [ident(set)])), set };
      }
      case "addition":
      case "subtraction":
      case "mult":
      case "mod":
      case "div": {
        const [l, r] = subterms(t).map((s) => this.colour(s, own).e);
        if (!l || !r) throw new Unsupported(`an incomplete <${kind}> term`);
        return { e: kind === "div" ? call("div", l, r) : infix({ addition: "+", subtraction: "-", mult: "*", mod: "%" }[kind], l, r), set: own };
      }
      case "partitionelementof": {
        // The position of the class that a colour is in, so that classes can be compared.
        const classes = this.partitions.get(attr(t, "refpartition") ?? "")?.map((id) => this.partById.get(id));
        const [x] = subterms(t).map((s) => this.colour(s).e);
        if (!x || !classes || classes.includes(undefined)) break;
        const position = classes.map((c, i) => call("when", c!.map((v) => infix("=", x, v.e)).reduce((l, r) => infix("or", l, r)), number(i)));
        return { e: position.slice(1).reduce((l, r) => infix("+", l, r), number(0)) };
      }
      case "numberof":
      case "add": {
        // A sum of a single token is as good as its colour.
        const parts = this.sum(t, own);
        const [p] = parts;
        if (parts.length === 1 && !p.when && p.count.k === "num" && p.count.v === 1) return { e: p.colour, set: own };
      }
    }
    throw new Unsupported(`the term <${kind}>`);
  }

  /** Whether two enumerations have a value in common. */
  private sharesWith(a: string, b: string): boolean {
    const other = new Set(this.original(b).values);
    return this.original(a).values?.some((v) => other.has(v)) ?? false;
  }

  /** Whether an id is that of the sort of black tokens, which some tools use for the token itself. */
  private isDot(id: string): boolean {
    const set = this.setById.get(id);
    return set !== undefined ? this.original(set).type === "dot" : /^dot$/i.test(id);
  }

  /** What an operator that the file declares stands for: its definition with the arguments put in. */
  private expanded<T>(t: XNode, read: (body: XNode) => T): T | undefined {
    const op = this.operators.get(attr(t, "declaration") ?? "");
    const body = op && kids(kid(op, "def") ?? op).filter((c) => local(c) !== "parameter")[0];
    if (!body) return undefined;
    if (this.scopes.length >= MAX_CALLS) throw new Unsupported(`the operator "${nameOf(op)}", which uses itself`);
    const args = subterms(t).map((s) => this.colour(s));
    const params = kids(kid(op, "parameter") ?? op, "variabledecl").map(idOf);
    this.scopes.push(new Map(params.flatMap((p, i) => (args[i] ? [[p, args[i]] as const] : []))));
    try {
      return read(body);
    } finally {
      this.scopes.pop();
    }
  }

  /** The colour set that a term is of, as far as the term itself tells. */
  private setOf(t: XNode): string | undefined {
    const kind = local(t);
    if (kind === "finiteintrangeconstant") {
      const [min, max] = ["start", "end"].map((a) => Number(attr(kid(t, "finiteintrange"), a)));
      return this.colourSets.find((c) => c.type === "int" && c.min === min && c.max === max)?.name;
    }
    if (kind === "successor" || kind === "predecessor") return subterms(t).map((s) => this.setOf(s))[0];
    return kind === "variable" || kind === "useroperator" ? this.colour(t).set : undefined;
  }

  private truth(t: XNode): Expr {
    const kind = local(t);
    const op = COMPARISONS[kind];
    if (!op && !["and", "or", "not", "imply"].includes(kind)) return this.colour(t).e;
    const subs = subterms(t);
    if (subs.length < (kind === "and" || kind === "or" || kind === "not" ? 1 : 2)) throw new Unsupported(`an incomplete <${kind}> term`);
    if (op) {
      const set = this.setOf(subs[0]) ?? this.setOf(subs[1]);
      return infix(op, this.colour(subs[0], set).e, this.colour(subs[1], set).e);
    }
    const [first, ...rest] = subs.map((s) => this.truth(s));
    if (kind === "not") return { k: "un", op: "not", e: first };
    if (kind === "imply") return infix("or", negated(first), rest[0]);
    return rest.reduce((l, r) => infix(kind, l, r), first);
  }
}

/** A name with only the characters that identifiers here consist of. */
export function identifier(name: string): string {
  const id = name.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[A-Za-z_]/.test(id) ? id : `_${id}`;
}

function wholeNumber(t: XNode): number {
  const v = Number(attr(t, "value"));
  if (!Number.isSafeInteger(v)) throw new Unsupported(`the number "${attr(t, "value") ?? ""}"`);
  return v;
}

/** What a sort consists of, to compare it with others. No id looks like this. */
function outline(n: XNode): string {
  return `<${[local(n), ...["declaration", "start", "end", "id"].map((a) => attr(n, a) ?? ""), ...kids(n).map(outline)].join(" ")}>`;
}
