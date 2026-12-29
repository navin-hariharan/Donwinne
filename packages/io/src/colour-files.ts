// What Snoopy files and CANDL have in common: constants, colour sets, coloured markings and rates that
// depend on the colours. The texts are the same in both (see snoopy-colours.ts for their language);
// Snoopy keeps them in the cells of its lists, CANDL puts them together on a line.

import {
  ColourSetDecl,
  CompiledNet,
  ConstantDecl,
  Expr,
  ExprError,
  Marking,
  Net,
  Place,
  Value,
  VariableDecl,
  calls,
  compile,
  initialMarking,
  parse,
} from "@pns/core";
import {
  ColourReadOptions,
  ColourScope,
  TypedParam,
  baseSet,
  colourNames,
  colourScope,
  colourText,
  fromSnoopyColours,
  fromSnoopyPredicate,
  listPredicate,
  rangesPredicate,
  toSnoopyColours,
  toSnoopyPredicate,
  wholeNumbers,
  withDots,
} from "./snoopy-colours";
import { RateInput, fromSnoopyRate, toSnoopyRate } from "./snoopy-rates";
import { PLAIN, Warn, evalNumber, printExpr, splitTop } from "./text-common";

/** The parameters of a colour function, "Row x,Column y". */
export function typedParams(s: string): TypedParam[] {
  return s
    .replace(/[()]/g, "")
    .split(",")
    .map((p) => p.trim().split(/\s+/))
    .filter((w) => w[0] !== "")
    .map((w) => ({ name: w[w.length - 1], type: w.length > 1 ? w[0] : "" }));
}

// ---------------------------------------------------------------------------------------------
// Reading

/** Adds the declarations of a file to `net`, and reads its expressions over colours. */
export class ColourReader {
  /** What the names in the expressions stand for: call `declared` once more names are known. */
  scope: ColourScope;

  constructor(
    private net: Net,
    private warn: Warn,
  ) {
    this.scope = colourScope(net.declarations);
  }

  declared(): void {
    this.scope = colourScope(this.net.declarations);
  }

  /** An expression over colours. If it cannot be read, its text is kept, so that it can be put right here. */
  colours(text: string, options: ColourReadOptions, what: string, scope = this.scope): string {
    try {
      return fromSnoopyColours(text, scope, options);
    } catch (e) {
      this.warn(`${what}, ${text.trim()}, could not be read: ${(e as Error).message}.`);
      return text.trim();
    }
  }

  /** The value of a constant of the file, for the ends of ranges of colours. */
  private constant = (name: string): number | undefined => {
    if (!this.net.declarations.constants.some((c) => c.name === name)) return undefined;
    try {
      return evalNumber(this.net, name, name);
    } catch {
      return undefined;
    }
  };

  /** A name that no colour set has yet. */
  private newColourSet(base: string): string {
    const used = new Set(this.net.declarations.colourSets.map((c) => c.name));
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
    return name;
  }

  /** The value of a constant. In coloured nets those of the type int are worked out in whole numbers, so 5/2 is 2. */
  constantValue(text: string, type: string): string {
    const v = text.trim();
    return type.trim() === "int" && v.includes("/") ? this.colours(v, {}, "The value of a constant") : v;
  }

  /**
   * Adds a colour set: `type` is one of Snoopy's words or the name of the parent set, and `text`
   * the colours, the parts or the condition.
   */
  colourSet(name: string, type: string, text: string): void {
    const sets = this.net.declarations.colourSets;
    const colours = text.replace(/[{}]/g, "");
    try {
      switch (type.toLowerCase()) {
        case "dot":
        case "bool":
          sets.push({ name, type: type.toLowerCase() as "dot" | "bool" });
          return;
        case "enum":
        case "string":
          sets.push({ name, type: type.toLowerCase() as "enum" | "string", values: colourNames(colours, this.constant) });
          return;
        case "int": {
          const values = wholeNumbers(colours, this.constant);
          if (!values.length) throw new ExprError("there are no colours");
          const [min, max] = [values[0], values[values.length - 1]];
          if (/[A-Za-z_]/.test(colours)) this.warn(`The colour set "${name}" (${colours}) has the fixed bounds ${min} and ${max} here: change them too if you change the constants.`);
          if (values.length === max - min + 1) sets.push({ name, type: "int", min, max });
          else {
            const range = this.newColourSet(`${name}_range`);
            sets.push({ name: range, type: "int", min, max }, { name, type: "subset", components: [range], predicate: rangesPredicate(values) });
          }
          return;
        }
        case "product":
        case "union":
          sets.push({ name, type: type.toLowerCase() as "product" | "union", components: colours.split(",").map((v) => v.trim()).filter((v) => v !== "") });
          return;
      }
      if (sets.some((c) => c.name === type)) {
        // A subset names its parent set as the type, and lists its colours or gives a condition.
        const scope = colourScope(this.net.declarations);
        const m = /^[A-Za-z_][A-Za-z0-9_]*\s*\[(.*)\]$/s.exec(text.trim()) ?? /^\{(.*)\}$/s.exec(text.trim());
        const t = (m ? m[1] : text).trim();
        const condition = t === "" || /[<>=!&|]|\b(true|false)\b|\w\s*\(/.test(t);
        const predicate = condition ? fromSnoopyPredicate(t, type, scope) : listPredicate(t, type, scope, this.constant);
        sets.push({ name, type: "subset", components: [type], predicate });
        return;
      }
    } catch (e) {
      this.warn(`The colour set "${name}" (${text}) was skipped: ${(e as Error).message}.`);
      return;
    }
    this.warn(`The ${type || "untyped"} colour set "${name}" is not supported and was skipped.`);
  }

  /**
   * The marking of a place, one row for each term: the colours, how many of each, and for a
   * condition on a product set a tuple of variables.
   */
  marking(place: string, set: string, continuous: boolean, rows: { colours: string; count: string; tuple: string }[]): string {
    const terms: string[] = [];
    for (const row of rows) {
      const count = this.colours(row.count, { real: continuous }, `The number of tokens in the marking of "${place}"`) || "0";
      if (Number(count) === 0) continue;
      for (const colour of this.markedColours(row.colours.trim(), row.tuple.trim(), set, place))
        terms.push(count === "1" ? colour : `${/^[\w.]+$/.test(count) ? count : `(${count})`}\`${colour}`);
    }
    return terms.join(" ++ ");
  }

  /** The colours that one row of a marking names: one, a list or range of them, all, or those that meet a condition. */
  private markedColours(text: string, tuple: string, set: string, place: string): string[] {
    const what = `The marking of "${place}"`;
    if (text === "" || /^all(\(\s*\))?$/i.test(text)) return [`all(${set})`];
    const type = baseSet(set, this.scope)?.type;
    const called = [...text.matchAll(/([A-Za-z_]\w*)\s*\(/g)].map((m) => m[1]);
    try {
      if (/[<>=!&|]/.test(text) || (this.net.declarations.functions ?? []).some((f) => called.includes(f.name))) {
        const start = this.newColourSet(`${place.replace(/\W/g, "_")}_start`);
        const predicate = fromSnoopyPredicate(text, set, this.scope, tuple);
        this.net.declarations.colourSets.push({ name: start, type: "subset", components: [set], predicate });
        this.warn(`${what} is given by a condition (${text}); the colours that meet it are the colour set "${start}" here.`);
        return [`all(${start})`];
      }
      if (type === "int" && (text.includes(",") || /^\d+\s*-\s*\d+$/.test(text))) return wholeNumbers(text, this.constant).map(String);
      if ((type === "enum" || type === "string") && /[,[-]/.test(text)) return colourNames(text, this.constant);
      return splitTop(text, ",").map((c) => fromSnoopyColours(c, this.scope, { own: set }));
    } catch (e) {
      this.warn(`${what}, ${text}, could not be read: ${(e as Error).message}.`);
      return [text];
    }
  }

  /** A rate with a value for each condition on the colours, as the sum of when(condition, value). */
  rate(what: string, rows: { condition: string; value: string }[], snoopy = false): string | undefined {
    const declared = new Set((this.net.declarations.functions ?? []).map((f) => f.name));
    const parts = rows
      .map((r) => ({ condition: r.condition.trim(), value: fromSnoopyRate(r.value, { declared, snoopy }) }))
      .filter((r) => r.value !== "")
      .map(({ condition, value }) => (/^(true)?$/i.test(condition) ? value : `when(${this.colours(condition, {}, `A condition in ${what}`)}, ${value})`));
    return parts.length ? parts.join(" + ") : undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Writing

/** The texts of a net's declarations, markings and conditions for a Snoopy or CANDL file. */
export class ColourWriter {
  readonly scope: ColourScope;
  /** Names of the user functions. */
  readonly functions: ReadonlySet<string>;
  /** The declared variables, and those the conditions of subsets need on top. */
  readonly variables: VariableDecl[];
  private compiled?: CompiledNet;
  private start?: Marking;
  private wholeTexts = new Map<string, string | undefined>();
  private notNumbers?: ReadonlyMap<string, Expr>;

  constructor(
    private net: Net,
    private coloured: boolean,
    private warn: Warn,
    /** New names: of the constants in expressions over colours, and of everything a rate can name. */
    private names: { constant?: (name: string) => string; any?: (name: string) => string } = {},
  ) {
    this.scope = colourScope(net.declarations);
    this.functions = new Set((net.declarations.functions ?? []).map((f) => f.name));
    this.variables = [...net.declarations.variables];
  }

  private get cn(): CompiledNet {
    return (this.compiled ??= compile(this.net));
  }

  /**
   * Constants that stand for a colour or a truth value. Snoopy's constants are numbers, so these
   * are replaced by what they stand for wherever they are used.
   */
  get constants(): ReadonlyMap<string, Expr> {
    if (!this.notNumbers) {
      const out = new Map<string, Expr>();
      const candidates = this.net.declarations.constants.filter((c) => !/^\s*[\d.]+\s*$/.test(c.value));
      if (candidates.length)
        for (const { name } of candidates) {
          const v = this.cn.constants.get(name);
          if (v !== undefined && typeof v !== "number") out.set(name, literal(v));
        }
      this.notNumbers = out;
      if (out.size) this.warn(`Snoopy and ${this.coloured ? "CANDL" : "ANDL"} only have numbers as constants. Instead of ${[...out.keys()].map((n) => `"${n}"`).join(", ")} the value was written wherever it is used.`);
    }
    return this.notNumbers;
  }

  /** An expression over colours; `own` is the colour set of the place that an arc or a marking belongs to. */
  colours(text: string, own: string | undefined, what: string, scope = this.scope): string {
    const r = toSnoopyColours(text, scope, this.functions, { own, rename: this.names.constant, constants: this.constants });
    if (r.lost) this.warn(`${what} uses ${r.lost}, which Snoopy does not know: ${r.text}`);
    return r.text;
  }

  /** The type and the value of a constant. */
  constant(c: ConstantDecl): { type: string; value: string } {
    const v = c.value.trim();
    const fuzzy = /^(TFN|TZN)\s*\((.*)\)$/i.exec(v);
    if (fuzzy) {
      const type = fuzzy[1].toUpperCase();
      if (type === "TZN") this.warn("Snoopy only has triangular fuzzy numbers (TFN): it cannot read a constant of the type TZN.");
      return { type, value: splitTop(fuzzy[2], ",").map((x) => x.trim()).join(",") };
    }
    const known = this.constants.get(c.name);
    if (known) return { type: known.k === "bool" ? "bool" : "string", value: v };
    // Colours, and the numbers of tokens on discrete places, have to be constants of the type int.
    const whole = this.wholeText(c.name);
    return whole === undefined ? { type: "double", value: v } : { type: "int", value: whole };
  }

  /** The text of a constant made of whole numbers with + - * and div, as far as Snoopy knows them; undefined for any other. */
  private wholeText(name: string): string | undefined {
    if (this.wholeTexts.has(name)) return this.wholeTexts.get(name);
    this.wholeTexts.set(name, undefined); // For constants that are defined in a circle.
    const text = this.net.declarations.constants.find((c) => c.name === name)?.value.trim() ?? "";
    let divides = false;
    const isWhole = (e: Expr): boolean => {
      switch (e.k) {
        case "num":
          return Number.isInteger(e.v);
        case "id":
          return this.wholeText(e.name) !== undefined;
        case "un":
          return e.op === "-" && isWhole(e.e);
        case "bin":
          return ["+", "-", "*"].includes(e.op) && isWhole(e.l) && isWhole(e.r);
        case "call":
          if (e.name !== "div" || e.args.length !== 2 || this.functions.has("div") || !this.coloured) return false;
          divides = true;
          return e.args.every(isWhole);
        default:
          return false;
      }
    };
    let whole: string | undefined;
    try {
      const e = parse(text);
      // Snoopy works out constants of the type int in whole numbers: its a/b is what div(a, b) is here.
      if (isWhole(e)) whole = divides ? printExpr(e, { ...PLAIN, call: (_, args, print) => `((${print(args[0])})/(${print(args[1])}))` }) : text;
    } catch {
      // Reported when the net is checked.
    }
    this.wholeTexts.set(name, whole);
    return whole;
  }

  /** The colour set itself, or the one it is another name for. */
  original(name: string): string {
    const { sets } = this.scope;
    for (let i = 0; i < sets.size && sets.get(name)?.type === "alias"; i++) name = sets.get(name)!.components?.[0] ?? name;
    return name;
  }

  /** The condition of a subset with variables for its colours; undefined if variables cannot say it. */
  condition(c: ColourSetDecl): string | undefined {
    const r = toSnoopyPredicate(c, this.scope, this.functions, (set, n) => this.variablesOf(set, n), { rename: this.names.constant, constants: this.constants });
    if (r?.lost) this.warn(`The colour set "${c.name}" uses ${r.lost}, which Snoopy does not know: ${r.text}`);
    return r?.text;
  }

  /** The colours of a set. */
  coloursOf(set: string): Value[] {
    return this.cn.colourSets.get(set) ?? [];
  }

  /** Variables of a colour set for the condition of a subset. If the net has too few, the file declares more. */
  variablesOf(set: string, n: number): string[] {
    const d = this.net.declarations;
    const own = this.variables.filter((v) => v.colourSet === set).map((v) => v.name);
    const used = new Set([
      ...this.variables.map((v) => v.name),
      ...d.constants.map((c) => c.name),
      ...d.colourSets.flatMap((c) => [c.name, ...(c.values ?? [])]),
      ...this.functions,
      ...[...this.net.places, ...this.net.transitions].map((x) => x.name),
    ]);
    for (let i = 1; own.length < n; i++) {
      const name = i === 1 ? "x" : `x_${i}`;
      if (used.has(name)) continue;
      this.variables.push({ name, colourSet: set });
      own.push(name);
    }
    return own.slice(0, n);
  }

  /** The terms of a marking: a colour, or all() of them, and how many there are. */
  marking(p: Place): { colours: string; count: string }[] {
    const set = p.colourSet ?? "Dot";
    const text = withDots(p.marking.trim(), set, this.scope);
    if (!text) return [];
    const what = `The marking of "${p.name}"`;
    let e: Expr;
    try {
      e = parse(text);
    } catch {
      return [{ colours: text, count: "1" }]; // Reported when the net is checked.
    }
    const terms: Expr[] = [];
    const split = (x: Expr): unknown => (x.k === "bin" && x.op === "++" ? [split(x.l), split(x.r)] : terms.push(x));
    split(e);
    const rows: { colours: string; count: string }[] = [];
    for (const t of terms) {
      const [count, colour] = t.k === "bin" && t.op === "`" ? [t.l, t.r] : [undefined, t];
      if (!this.isColour(colour, set)) return this.startTokens(p) ?? [{ colours: text, count: "1" }];
      rows.push({ colours: this.colours(printExpr(colour, PLAIN), set, what), count: count ? this.colours(printExpr(count, PLAIN), undefined, what) : "1" });
    }
    return rows;
  }

  /** Whether Snoopy takes an expression for a colour in a marking: a colour as such, a tuple of them, or all(). */
  private isColour(e: Expr, set: string, inTuple = false): boolean {
    switch (e.k) {
      case "num":
        return Number.isInteger(e.v) && e.v >= 0;
      case "bool":
      case "id":
        return true;
      case "tuple":
        return e.items.every((x) => this.isColour(x, set, true));
      case "call":
        return !inTuple && e.name === "all" && !this.functions.has("all") && (!e.args.length || (e.args[0].k === "id" && e.args[0].name === set));
      default:
        return false;
    }
  }

  /** The marking of a place, worked out colour by colour, for what Snoopy has no words for. */
  private startTokens(p: Place): { colours: string; count: string }[] | undefined {
    this.start ??= initialMarking(this.cn);
    if (this.cn.problems.some((x) => x.elementId === p.id && x.severity === "error")) return undefined;
    const slot = this.cn.places.find((x) => x.id === p.id)?.slot;
    if (slot === undefined) return undefined;
    return this.start[slot].entries().map(([colour, n]) => ({ colours: this.colours(colourText(colour), undefined, `The marking of "${p.name}"`), count: String(n) }));
  }

  /** A rate, a function of the net or an observer. */
  value(src: string, what: string, options: { own?: ReadonlySet<string>; inputs?: readonly RateInput[] } = {}): string {
    const r = toSnoopyRate(src, { declared: this.functions, rename: this.names.any, constants: this.constants, ...options });
    if (r.lost) this.warn(`${what} uses ${r.lost}, which Snoopy does not know: ${r.text}`);
    return r.text;
  }

  /**
   * A rate as values with conditions on the colours: a sum of when(condition, value) gives one for
   * each term, any other rate a single one without a condition. `inputs` are the places joined to
   * the transition.
   */
  rate(src: string, what: string, inputs?: readonly RateInput[]): { condition?: string; value: string }[] {
    if (!this.coloured) return [{ value: this.value(src, what, { inputs }) }];
    const own = new Set(this.net.declarations.variables.map((v) => v.name));
    const rows: { condition?: string; value: string }[] = [];
    const split = (x: Expr): boolean => {
      if (x.k === "bin" && x.op === "+") return split(x.l) && split(x.r);
      if (x.k !== "call" || x.name !== "when" || x.args.length !== 2 || calls(x.args[1]).some((c) => c.name === "when")) return false;
      rows.push({ condition: this.colours(printExpr(x.args[0], PLAIN), undefined, what), value: this.value(printExpr(x.args[1], PLAIN), what, { own }) });
      return true;
    };
    try {
      if (!this.functions.has("when") && split(parse(src))) return rows;
    } catch {
      // Reported when the net is checked.
    }
    return [{ value: this.value(src, what, { own }) }];
  }
}

function literal(v: Value): Expr {
  if (typeof v === "number") return { k: "num", v };
  if (typeof v === "boolean") return { k: "bool", v };
  if (Array.isArray(v)) return { k: "tuple", items: v.map(literal) };
  return { k: "id", name: String(v) };
}
