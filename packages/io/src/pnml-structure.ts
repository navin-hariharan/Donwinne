// Writes the colour sets, variables and expressions of a coloured net as the sorts, variables and
// terms of symmetric nets (ISO/IEC 15909-2), for other tools: Donwinne reads the texts beside them.
//
// Symmetric nets have no arithmetic, and compare only colours of one sort. What has no term is put
// in other words where that is possible: a condition as a list of the colours that meet it, and a
// colour that an arc works out, such as x + 1, as a new variable with a condition for its value.

import { CArc, Call, ColourSetDecl, CompiledNet, Expr, ExprError, Multiset, Value, bool, calls, colouredTokens, envFor, evaluate, inlineFunctions, namesUsed, num, showValue, valueKey } from "@pns/core";
import { PLAIN, printExpr } from "./text-common";
import { XmlEl, el } from "./xml";

/** Something that symmetric nets have no words for; the message names it. */
export class Unwritable extends Error {}

/** Longest list of cases that a condition is written as. */
const MAX_CASES = 500;
/** Most combinations of colours tried to find them. */
const MAX_TRIED = 20_000;

/** So many tokens of a colour, or of each colour. */
export interface Tokens {
  n: number;
  colour: XmlEl;
}

/** New variables of a transition for the colours that its arcs work out, by colour set and expression. */
export type Computed = Map<string, { name: string; value: Expr }>;

/** Colours of some variables. */
type Colours = Record<string, Value>;

/** A condition, unless it is known to hold always or never. */
type Truth = boolean | XmlEl;

const COMPARISONS: Readonly<Record<string, [name: string, opposite: string]>> = {
  "=": ["equality", "<>"],
  "<>": ["inequality", "="],
  "<": ["lessthan", ">="],
  "<=": ["lessthanorequal", ">"],
  ">": ["greaterthan", "<="],
  ">=": ["greaterthanorequal", "<"],
};

const term = (name: string, ...subterms: XmlEl[]): XmlEl => el(name, {}, subterms.map((s) => el("subterm", {}, [s])));

/** The same tokens, if there are terms for them: those of continuous nets may be parts of tokens. */
function whole(tokens: Tokens[]): Tokens[] {
  if (tokens.some(({ n }) => !Number.isSafeInteger(n) || n < 1)) throw new Unwritable("an amount of tokens that is not a whole number");
  return tokens;
}

export class PnmlStructure {
  private sets = new Map<string, ColourSetDecl>();
  private ids = new Map<string, string>();
  /** The sets with a next and a previous colour: enumerations, and numbers that count in a circle. */
  private circles = new Set<string>();
  /** The ids of the colours of a set that is written as an enumeration. */
  private constants = new Map<string, Map<string, string>>();
  /** The variables of the net and the new ones, with their ids and colour sets. */
  private variables = new Map<string, { id: string; set: string }>();
  private inOrder = new Map<string, boolean>();
  private blackSort = "";

  /** `fresh` makes ids that are not in use. */
  constructor(
    private cn: CompiledNet,
    private fresh: (base: string) => string,
  ) {
    const { colourSets, variables } = cn.net.declarations;
    for (const cs of colourSets) if (!this.sets.has(cs.name)) this.sets.set(cs.name, cs);
    this.findCircles();
    for (const cs of this.sets.values()) {
      this.ids.set(cs.name, fresh(`cs_${cs.name}`));
      if (this.circles.has(cs.name) || ["string", "union", "subset"].includes(cs.type)) this.constants.set(cs.name, new Map(this.domain(cs.name).map((v) => [valueKey(v), fresh(`${cs.name}_${showValue(v)}`)])));
    }
    for (const v of variables) if (!this.variables.has(v.name)) this.variables.set(v.name, { id: fresh(`var_${v.name}`), set: v.colourSet });
  }

  private findCircles(): void {
    const { net, functions, transitions } = this.cn;
    const add = (name: string) => {
      const base = this.base(name);
      if (["enum", "int"].includes(this.sets.get(base)?.type ?? "")) this.circles.add(base);
    };
    for (const cs of net.declarations.colourSets) if (cs.type === "enum") add(cs.name);
    const expressions = [...[...functions.values()].map((f) => f.body), ...transitions.flatMap((t) => [t.guard, ...[...t.inputs, ...t.outputs].map((a) => a.expr)])];
    for (const e of expressions) for (const c of e ? calls(e) : []) if (isNeighbour(c) && c.args[1]?.k === "id") add(c.args[1].name);
  }

  // ---- declarations ----------------------------------------------------------------------------

  /** Declares everything that the terms written so far use. */
  declarations(): XmlEl {
    const variables = [...this.variables].map(([name, { id, set }]) => el("variabledecl", { id, name }, [this.sort(set)]));
    const sorts = [...this.sets.values()].map((cs) => el("namedsort", { id: this.ids.get(cs.name), name: cs.name }, [this.definition(cs)]));
    if (this.blackSort) sorts.push(el("namedsort", { id: this.blackSort, name: "dot" }, [el("dot")]));
    return el("declaration", {}, [el("structure", {}, [el("declarations", {}, [...sorts, ...variables])])]);
  }

  /** The sort of a colour set, by name. Without a name it is that of black tokens. */
  sort(set: string | undefined): XmlEl {
    const id = this.ids.get(this.base(set ?? "Dot"));
    return el("usersort", { declaration: id ?? (this.blackSort ||= this.fresh("dot")) });
  }

  private definition(cs: ColourSetDecl): XmlEl {
    const constants = () => [...this.constants.get(cs.name)!.values()].map((id, i) => el("feconstant", { id, name: showValue(this.domain(cs.name)[i]) }));
    const reference = (name: string) => el("usersort", { declaration: this.ids.get(name) ?? `cs_${name}` });
    if (this.circles.has(cs.name)) return el("cyclicenumeration", {}, constants());
    switch (cs.type) {
      case "dot":
      case "bool":
        return el(cs.type);
      case "int":
        return el("finiteintrange", { start: cs.min ?? 0, end: cs.max ?? cs.min ?? 0 });
      case "product":
        return el("productsort", {}, (cs.components ?? []).map((c) => reference(this.base(c))));
      case "alias":
        return reference(cs.components?.[0] ?? "");
      default:
        // Other tools see the values of a union or a subset; the definition is in our own block.
        return el("finiteenumeration", {}, constants());
    }
  }

  /** The set that a set is another name for, however often it was renamed. */
  private base(set: string): string {
    let name = set;
    for (let cs = this.sets.get(name); cs?.type === "alias" && cs.components?.[0]; cs = this.sets.get(name)) name = cs.components[0];
    return name;
  }

  private domain(set: string): Value[] {
    return this.cn.colourSets.get(set) ?? [];
  }

  // ---- colours and tokens ----------------------------------------------------------------------

  /** A colour of a set. */
  private constant(v: Value, set: string): XmlEl {
    const name = this.base(set);
    const cs = this.sets.get(name);
    const id = this.constants.get(name)?.get(valueKey(v));
    if (id) return el("useroperator", { declaration: id });
    if (cs?.type === "product" && Array.isArray(v) && v.length === cs.components?.length) return term("tuple", ...v.map((x, i) => this.constant(x, cs.components![i])));
    if (cs?.type === "int" && typeof v === "number") return el("finiteintrangeconstant", { value: v }, [el("finiteintrange", { start: cs.min ?? 0, end: cs.max ?? cs.min ?? 0 })]);
    if (cs?.type === "bool" && typeof v === "boolean") return el("booleanconstant", { value: v });
    if (v === "dot") return el("dotconstant");
    throw new Unwritable(`the colour ${showValue(v)}, which is not in ${set}`);
  }

  /** The term for the tokens of a marking. */
  marking(tokens: Multiset, set: string): XmlEl {
    return this.sum(whole(this.known(tokens, set)), set);
  }

  /** Tokens whose colours are known. */
  private known(tokens: Multiset, set: string): Tokens[] {
    const entries = tokens.entries();
    const size = this.domain(set).length;
    if (size > 1 && entries.length === size && entries.every(([, n]) => n === entries[0][1])) return [{ n: entries[0][1], colour: el("all", {}, [this.sort(set)]) }];
    return entries.map(([c, n]) => ({ n, colour: this.constant(c, set) }));
  }

  /** One token of any colour of a set. */
  anyColour(set: string): Tokens {
    return { n: 1, colour: this.domain(set).length > 1 ? el("all", {}, [this.sort(set)]) : this.constant(this.domain(set)[0] ?? "dot", set) };
  }

  /** Tokens colour by colour, without <all>. */
  separate(tokens: Tokens[], set: string): Tokens[] {
    return tokens.flatMap((t) => (t.colour.name === "all" ? this.domain(set).map((v) => ({ n: t.n, colour: this.constant(v, set) })) : [t]));
  }

  /** The term for some tokens on a place of a colour set. */
  sum(tokens: Tokens[], set: string): XmlEl {
    const parts = tokens.map(({ n, colour }) => term("numberof", el("numberconstant", { value: n }, [el("positive")]), colour));
    return parts.length === 1 ? parts[0] : parts.length ? term("add", ...parts) : el("empty", {}, [this.sort(set)]);
  }

  /** The tokens that an arc names. */
  tokens(a: CArc, computed: Computed): Tokens[] {
    return a.expr ? whole(this.parts(inlineFunctions(a.expr, this.cn.functions), a, computed)) : [];
  }

  private parts(e: Expr, a: CArc, computed: Computed): Tokens[] {
    const set = a.place.colourSet!;
    if (!this.variablesOf(e).length) return this.known(colouredTokens(this.value(e), a.place), set);
    if (e.k === "bin" && e.op === "++") return [...this.parts(e.l, a, computed), ...this.parts(e.r, a, computed)];
    if (e.k === "bin" && e.op === "`") {
      if (this.variablesOf(e.l).length) throw new Unwritable("a number of tokens that depends on a variable");
      const n = num(this.value(e.l));
      return n === 0 ? [] : this.parts(e.r, a, computed).map((p) => ({ ...p, n: p.n * n }));
    }
    if (e.k === "call" && e.name === "when") throw new Unwritable("tokens under a condition");
    return [{ n: 1, colour: this.colour(e, set, computed) }];
  }

  /** The variables in an expression that has no calls of declared functions left. */
  private variablesOf(e: Expr): string[] {
    const names = [...namesUsed(e, this.cn.functions)];
    const { constants, enumValues, colourSets } = this.cn;
    const other = names.find((n) => !this.variables.has(n) && !constants.has(n) && !enumValues.has(n) && !colourSets.has(n) && n !== "dot");
    if (other !== undefined) throw new Unwritable(`the marking of ${other}`);
    return names.filter((n) => this.variables.has(n));
  }

  private value(e: Expr, binding: Colours = {}): Value {
    try {
      return evaluate(e, envFor(this.cn, binding));
    } catch (err) {
      throw err instanceof ExprError ? new Unwritable(`an expression without a value (${err.message})`) : err;
    }
  }

  /** The term of a colour, if there is one. */
  private direct(e: Expr, set: string): XmlEl | undefined {
    const base = this.base(set);
    const v = e.k === "id" ? this.variables.get(e.name) : undefined;
    if (v) return this.base(v.set) === base ? el("variable", { refvariable: v.id }) : undefined;
    if (!this.variablesOf(e).length) return this.constant(this.value(e), set);
    if (isNeighbour(e) && this.circles.has(base)) {
      // In its own order, and that of this set: an enumeration value belongs to the first set that has it.
      const [x, of] = e.args;
      if (of ? of.k !== "id" || this.base(of.name) !== base : !this.owns(base)) return undefined;
      const inner = this.direct(x, set);
      return inner && term(e.name === "succ" ? "successor" : "predecessor", inner);
    }
    const parts = this.sets.get(base)?.type === "product" ? this.sets.get(base)!.components! : [];
    if (e.k !== "tuple" || e.items.length !== parts.length) return undefined;
    const items = e.items.map((x, i) => this.direct(x, parts[i]));
    return items.includes(undefined) ? undefined : term("tuple", ...(items as XmlEl[]));
  }

  /** The term of a colour that an arc works out, with a new variable where there is no other word for it. */
  private colour(e: Expr, set: string, computed: Computed): XmlEl {
    const known = this.direct(e, set);
    if (known) return known;
    const cs = this.sets.get(this.base(set));
    if (e.k === "tuple" && cs?.type === "product" && cs.components?.length === e.items.length) return term("tuple", ...e.items.map((x, i) => this.colour(x, cs.components![i], computed)));
    const key = `${this.base(set)} ${printExpr(e, PLAIN)}`;
    const name = computed.get(key)?.name ?? this.newVariable(set);
    computed.set(key, { name, value: e });
    return el("variable", { refvariable: this.variables.get(name)!.id });
  }

  private newVariable(set: string): string {
    const { constants, enumValues, colourSets } = this.cn;
    const taken = (name: string) => [this.variables, constants, enumValues, colourSets].some((names) => names.has(name));
    let name = "new";
    for (let i = this.variables.size; taken(name); i++) name = `new${i}`;
    this.variables.set(name, { id: this.fresh(`var_${name}`), set });
    return name;
  }

  /** Whether the values of an enumeration belong to it, not to a set before it that has them too. */
  private owns(set: string): boolean {
    return this.domain(set).every((v) => typeof v === "string" && this.cn.enumValues.get(v) === set);
  }

  // ---- conditions ------------------------------------------------------------------------------

  /** A guard, together with the values of the new variables; true if it always holds. */
  condition(guard: Expr | null, computed: Computed): XmlEl | true {
    const truth = join("and", [guard ? this.truth(inlineFunctions(guard, this.cn.functions), true) : true, ...[...computed.values()].map((c) => this.computed(c.name, c.value))]);
    if (truth !== false) return truth;
    // Never: some variable differs from itself.
    const v = this.variables.values().next().value;
    const x = v ? el("variable", { refvariable: v.id }) : el("dotconstant");
    return term("inequality", x, x);
  }

  /** When an expression is true, or when it is false. Not every tool knows <not>, so it is done without. */
  private truth(e: Expr, wanted: boolean): Truth {
    if (e.k === "un" && e.op === "not") return this.truth(e.e, !wanted);
    if (e.k === "bin" && (e.op === "and" || e.op === "or")) return join((e.op === "and") === wanted ? "and" : "or", [this.truth(e.l, wanted), this.truth(e.r, wanted)]);
    return this.comparison(e, wanted) ?? this.cases(e, wanted);
  }

  private comparison(e: Expr, wanted: boolean): XmlEl | undefined {
    if (e.k !== "bin" || !COMPARISONS[e.op]) return undefined;
    const set = this.setOf(e.l) ?? this.setOf(e.r);
    if (set === undefined || (e.op !== "=" && e.op !== "<>" && !this.ordered(set))) return undefined;
    try {
      const [l, r] = [this.direct(e.l, set), this.direct(e.r, set)];
      return l && r && term(COMPARISONS[wanted ? e.op : COMPARISONS[e.op][1]][0], l, r);
    } catch (err) {
      if (err instanceof Unwritable) return undefined; // Compared with a colour of another set.
      throw err;
    }
  }

  /** The colour set of a variable, or of its neighbour. */
  private setOf(e: Expr): string | undefined {
    if (isNeighbour(e)) return this.setOf(e.args[0]);
    return e.k === "id" ? this.variables.get(e.name)?.set : undefined;
  }

  /** Whether the colours of a set are compared in the order in which they are declared. */
  private ordered(set: string): boolean {
    const base = this.base(set);
    let yes = this.inOrder.get(base);
    if (yes === undefined) {
      const less: Expr = { k: "bin", op: "<", l: { k: "id", name: "a" }, r: { k: "id", name: "b" } };
      const domain = this.domain(base);
      try {
        yes = domain.every((v, i) => i === 0 || this.value(less, { a: domain[i - 1], b: v }) === true);
      } catch {
        yes = false; // Tuples and truth values have no order.
      }
      this.inOrder.set(base, yes);
    }
    return yes;
  }

  /** A condition as the list of the colours that meet it, or of those that do not. */
  private cases(e: Expr, wanted: boolean): Truth {
    const [met, others]: Colours[][] = [[], []];
    for (const colours of this.combinations(e)) {
      let holds = false;
      try {
        holds = bool(this.value(e, colours)) === wanted;
      } catch {
        // A binding for which a condition has no value does not enable the transition.
      }
      (holds ? met : others).push(colours);
    }
    if (met.length <= others.length) return this.anyOf(met, e);
    if (others.length > MAX_CASES) throw new Unwritable(`the condition ${printExpr(e, PLAIN)}, which has ${met.length} cases`);
    return join("and", others.map((colours) => join("or", Object.entries(colours).map(([name, v]) => this.test("inequality", name, v)))));
  }

  /** The value of a new variable, whatever colours the others have. */
  private computed(name: string, value: Expr): Truth {
    const colours = new Set(this.domain(this.variables.get(name)!.set).map(valueKey));
    const met: Colours[] = [];
    for (const others of this.combinations(value)) {
      try {
        const v = this.value(value, others);
        if (colours.has(valueKey(v))) met.push({ ...others, [name]: v });
      } catch {
        // No colour, so the arc finds no token.
      }
    }
    return this.anyOf(met, value);
  }

  /** The colours that the variables of an expression can have together. */
  private *combinations(e: Expr): Generator<Colours> {
    const names = this.variablesOf(e);
    const domains = names.map((n) => this.domain(this.variables.get(n)!.set));
    const total = domains.reduce((n, d) => n * d.length, 1);
    if (total > MAX_TRIED) throw new Unwritable(`the expression ${printExpr(e, PLAIN)} over ${total} combinations of colours`);
    for (let i = 0; i < total; i++) {
      let rest = i;
      const colours: Colours = {};
      names.forEach((n, k) => {
        colours[n] = domains[k][rest % domains[k].length];
        rest = Math.floor(rest / domains[k].length);
      });
      yield colours;
    }
  }

  private anyOf(cases: Colours[], e: Expr): Truth {
    if (cases.length > MAX_CASES) throw new Unwritable(`the expression ${printExpr(e, PLAIN)}, which has ${cases.length} cases`);
    return join("or", cases.map((colours) => join("and", Object.entries(colours).map(([name, v]) => this.test("equality", name, v)))));
  }

  private test(relation: string, name: string, v: Value): XmlEl {
    const { id, set } = this.variables.get(name)!;
    return term(relation, el("variable", { refvariable: id }), this.constant(v, set));
  }
}

/** Whether an expression is the next or the previous colour of another. */
function isNeighbour(e: Expr): e is Call {
  return e.k === "call" && (e.name === "succ" || e.name === "pred") && e.args.length > 0;
}

/** Conditions joined by "and" or "or", without those that are known. */
function join(op: "and" | "or", conditions: Truth[]): Truth {
  const decisive = op === "or";
  if (conditions.includes(decisive)) return decisive;
  const open = conditions.filter((c): c is XmlEl => typeof c !== "boolean").flatMap((c) => (c.name === op ? c.children!.map((s) => (s as XmlEl).children![0] as XmlEl) : [c]));
  return open.length > 1 ? term(op, ...open) : open[0] ?? !decisive;
}
