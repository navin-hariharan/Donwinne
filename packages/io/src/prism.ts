// PRISM CTMC model of a stochastic Petri net (https://www.prismmodelchecker.org/manual/):
//
//   ctmc
//   const int Max = 100;
//   const double k = 0.5;
//   formula total = P + Q;
//   module net
//     P : [0..Max] init 3;
//     [T] (P >= 1) & (Q <= Max - 1) -> k * P : (P' = P - 1) & (Q' = Q + 1);
//   endmodule
//
// Every place needs a finite range: its capacity, else the number of tokens that the net can hold, or
// a guess if that is not known. Transitions whose firing would exceed a bound are disabled.
// MassAction(k) is expanded to k times the binomial
// coefficients of the input places (stochastic mass action). User functions are expanded in place,
// modifier arcs are left out (they do not change the behaviour) and fixed places never change.
// Observers become formulas, which PRISM's properties can use.

import { Expr, Net, identifiers } from "@pns/core";
import { PlainNet, plainNet } from "./plain-net";
import { CHOICE, CHOOSE, Formulas, Scope, call, choice, chosen, every, markingRanges, meanings, named, number, op } from "./plain-rates";
import { ExportError, Warn, firingOf, numberEvaluator, parseInlined, printExpr, requireClass, sanitize } from "./text-common";

export interface PrismOptions {
  /** Upper bound of places without a capacity. By default what the net can hold, or if that is not known, a guess of at least 100. */
  bound?: number;
  warn?: Warn;
}

/** PRISM's own functions, under our names. Logarithms get their base in `print`. */
const FUNCTIONS: ReadonlySet<string> = new Set(["min", "max", "floor", "ceil", "round", "mod", "ln", "log10", "log2"]);

/** PRISM counts whole numbers in 32 bits. */
const isInt = (x: number) => Number.isInteger(x) && Math.abs(x) < 2 ** 31;

export function exportPrism(net: Net, options: PrismOptions = {}): string {
  requireClass(net, "PRISM");
  const plain = plainNet(net, { reserved: PRISM_KEYWORDS });
  const holds = mostTokens(plain);
  const bound = options.bound ?? holds ?? guess(plain);
  if (!Number.isInteger(bound) || bound < 1) throw new ExportError("The PRISM place bound must be a whole number of at least 1.");
  for (const { transition: t } of plain.transitions) {
    const { kind } = firingOf(net, t);
    if (kind !== "stochastic" && kind !== "continuous") throw new ExportError(`PRISM CTMCs only have exponentially timed transitions; "${t.name}" is ${kind}.`);
  }
  const { names, places, transitions } = plain;
  const maxName = names.fresh("Max");
  /** The greatest number in the range of each place, and how it is written. */
  const most = new Map<string, number>();
  const upTo = new Map<string, Expr>();
  for (const p of places) {
    const own = p.fixed ? Math.max(p.marking, 1) : p.capacity;
    const n = Math.min(own === Infinity ? bound : own, 2 ** 31 - 1);
    if (p.marking > n) throw new ExportError(`The marking of "${p.name}" (${p.marking}) exceeds its bound ${n}.`);
    most.set(p.name, n);
    upTo.set(p.name, own === Infinity ? named(maxName) : number(n));
  }
  if (bound < (holds ?? Infinity) && places.some((p) => !p.fixed && p.capacity === Infinity))
    options.warn?.(`PRISM needs a limit for every place. Those without a capacity hold at most ${bound} tokens in the file, a constant that can be changed there (${maxName}).`);

  const evaluate = numberEvaluator(net);
  const values = new Map(net.declarations.constants.map((c) => [c.name, evaluate(c.value, `The constant "${c.name}"`)]));
  const meaning = meanings(net, names);
  const ranges = markingRanges(plain, (p) => most.get(p.name)!);
  for (const [c, v] of values) ranges.set(names.constant.get(c)!, [v, v]);
  const wholes = new Set(places.map((p) => p.name));
  for (const [c, v] of values) if (isInt(v)) wholes.add(names.constant.get(c)!);
  const formulas = new Formulas({ format: "PRISM", functions: FUNCTIONS, ranges, wholes });
  const text = (e: Expr) => print(typed(e, formulas).e);

  const lines: string[] = ["ctmc", "", `// Places without a capacity hold at most ${maxName} tokens here.`, `const int ${maxName} = ${bound};`];
  for (const c of net.declarations.constants) {
    const v = values.get(c.name)!;
    const what = `The constant "${c.name}"`;
    // A constant that depends on others goes on doing so, if PRISM can work it out.
    let value = number(v);
    if ([...identifiers(parseInlined(net, c.value.trim() || "0", what))].length) {
      try {
        const e = formulas.number(parseInlined(net, c.value, what), { what, names: meaning });
        if (typed(e, formulas).int === isInt(v)) value = e;
      } catch (e) {
        if (!(e instanceof ExportError)) throw e;
      }
    }
    lines.push(`const ${isInt(v) ? "int" : "double"} ${names.constant.get(c.name)} = ${text(value)};`);
  }

  const rates = new Map<string, Expr>();
  const placeNamed = new Map(places.map((p) => [p.name, p]));
  const commands = transitions.map((t) => {
    const guard: Expr[] = [];
    for (const p of new Set([...t.need.keys(), ...t.below.keys()])) {
      const [need, below, equal] = [t.need.get(p) ?? 0, t.below.get(p), t.equal.get(p)];
      if (equal !== undefined) guard.push(op("=", named(p), number(equal)));
      if (need > (equal ?? 0)) guard.push(op(">=", named(p), number(need)));
      if (below !== undefined && below <= (equal ?? Infinity)) guard.push(op("<", named(p), number(below)));
    }
    const updates: string[] = [];
    for (const p of new Set([...t.take.keys(), ...t.empties, ...t.give.keys()])) {
      const { fixed, capacity } = placeNamed.get(p)!;
      if (fixed) continue;
      const [take, give] = [t.take.get(p) ?? 0, t.give.get(p) ?? 0];
      if (t.empties.has(p)) {
        if (give > capacity) guard.push({ k: "bool", v: false });
        else if (give > most.get(p)!) throw new ExportError(`"${t.name}" puts more tokens on "${p}" than its bound.`);
        updates.push(`(${p}' = ${give})`);
      } else if (give !== take) {
        const change = give - take;
        if (change > 0) guard.push(op("<=", named(p), op("-", upTo.get(p)!, number(change))));
        updates.push(`(${p}' = ${p} ${change > 0 ? "+" : "-"} ${Math.abs(change)})`);
      }
    }
    const what = `The rate of "${t.transition.name}"`;
    const scope: Scope = { what, names: meaning, transition: t };
    const rate = formulas.atLeastZero(formulas.number(parseInlined(net, firingOf(net, t.transition).rate || "MassAction(1)", what), scope));
    if (t.transition.name) rates.set(t.transition.name, guard.length ? choice(every(guard), rate, number(0)) : rate);
    const when = guard.map((g) => `(${text(g)})`).join(" & ") || "true";
    return `  [${t.name}] ${when} -> ${text(rate)} : ${updates.join(" & ") || "true"};`;
  });

  for (const o of net.declarations.observers ?? []) {
    const what = `The observer "${o.name}"`;
    const e = formulas.number(parseInlined(net, o.expression, what), { what, names: o.kind === "transition" ? new Map<string, string | Expr>([...meaning, ...rates]) : meaning });
    lines.push(`formula ${names.fresh(sanitize(o.name, "observer"))} = ${text(e)};`);
  }
  lines.push("", `module ${names.fresh(sanitize(net.name, "net"))}`);
  for (const p of places) lines.push(`  ${p.name} : [0..${text(upTo.get(p.name)!)}] init ${p.marking};`);
  return [...lines, ...commands, "endmodule", ""].join("\n");
}

const sum = (xs: Iterable<number>) => [...xs].reduce((a, b) => a + b, 0);

/**
 * How many tokens a place of the net can hold at most, if tokens cannot come from nothing: then every
 * place has a weight so that no transition gives more than it takes. The weights are found by making
 * the tokens heavier that turn into too many others, such as a molecule that falls apart into two.
 */
function mostTokens({ places, transitions }: PlainNet): number | undefined {
  const weights = new Map(places.filter((p) => !p.fixed).map((p) => [p.name, 1]));
  const weigh = (tokens: Iterable<readonly [string, number]>) => sum([...tokens].map(([p, n]) => n * (weights.get(p) ?? 0)));
  for (let round = 0; round < 100; round++) {
    let balanced = true;
    for (const { take, give } of transitions) {
      const missing = weigh(give) - weigh(take);
      if (missing <= 0) continue;
      const loss = (p: string) => take.get(p)! - (give.get(p) ?? 0);
      const p = [...take.keys()].find((p) => weights.has(p) && loss(p) > 0);
      if (!p) return undefined;
      weights.set(p, weights.get(p)! + Math.ceil(missing / loss(p)));
      balanced = false;
    }
    if (!balanced) continue;
    const most = weigh(places.map((p) => [p.name, p.marking] as const));
    return most < 2 ** 31 ? Math.max(most, 1) : undefined;
  }
  return undefined;
}

/** Room for twice the tokens that are there at the start, or that one transition gives. */
function guess({ places, transitions }: PlainNet): number {
  const tokens = Math.max(sum(places.map((p) => p.marking)), ...transitions.map((t) => sum(t.give.values())));
  return Math.min(Math.max(100, 2 * tokens), 2 ** 31 - 1);
}

/**
 * An expression as PRISM can work it out, and whether it has the type int there. Whole numbers that
 * may leave the 32 bits of an int are worked out as real ones, and so are powers that may have a
 * negative exponent, which PRISM only allows for real numbers.
 */
function typed(e: Expr, formulas: Formulas): { e: Expr; int: boolean } {
  const real = (x: Expr): Expr => (x.k === "num" && Number.isInteger(x.v) ? named(decimal(x.v)) : op("*", named("1.0"), x));
  const go = (x: Expr): { e: Expr; int: boolean } => {
    switch (x.k) {
      case "num":
        return isInt(x.v) || !Number.isInteger(x.v) ? { e: x, int: isInt(x.v) } : { e: named(decimal(x.v)), int: false };
      case "id":
        return { e: x, int: formulas.whole(x) };
      case "un": {
        const { e, int } = go(x.e);
        return { e: { ...x, e }, int };
      }
      case "bin": {
        const [l, r] = [go(x.l), go(x.r)];
        const ints = l.int && r.int && "+-*^".includes(x.op);
        const [least, greatest] = formulas.range(x);
        const fits = least > -(2 ** 31) && greatest < 2 ** 31 && (x.op !== "^" || formulas.range(x.r)[0] >= 0);
        return { e: { ...x, l: ints && !fits ? real(l.e) : l.e, r: r.e }, int: ints && fits };
      }
      case "call": {
        if (x.name === CHOOSE) return go(chosen(x.args[0], (x.args[1] as Extract<Expr, { k: "num" }>).v));
        const parts = x.args.map(go);
        const args = parts.map((part) => part.e);
        const ints = parts.every((part) => part.int);
        if (x.name === "mod" && !ints) {
          const [a, b] = x.args; // Neither of them is negative.
          return go(op("-", a, op("*", b, call("floor", op("/", a, b)))));
        }
        const int = x.name === CHOICE ? parts[1].int && parts[2].int : x.name === "min" || x.name === "max" || x.name === "mod" ? ints : ["floor", "ceil", "round"].includes(x.name);
        return { e: { ...x, args }, int };
      }
      default:
        return { e: x, int: false };
    }
  };
  return go(e);
}

/** A whole number written as a real one. */
const decimal = (x: number) => (/[.e]/.test(String(x)) ? String(x) : `${x}.0`);

function print(e: Expr): string {
  return printExpr(e, {
    and: "&",
    or: "|",
    not: "!",
    eq: "=",
    ne: "!=",
    pow: (l, r) => `pow(${l}, ${r})`,
    call: (name, args, p) => {
      if (name === CHOICE) return `(${p(args[0])} ? ${p(args[1])} : ${p(args[2])})`;
      // PRISM's log takes the base as a second number.
      const base: Record<string, string> = { ln: String(Math.E), log10: "10", log2: "2" };
      return base[name] && `log(${p(args[0])}, ${base[name]})`;
    },
  });
}

/**
 * PRISM's reserved words (manual, "Reserved keywords"), including the single letters of its property
 * operators: places named S, I, R, P or E (common in epidemic and chemical models) must be renamed.
 */
const PRISM_KEYWORDS: ReadonlySet<string> = new Set([
  "A", "bool", "clock", "const", "ctmc", "C", "double", "dtmc", "E", "endinit", "endinvariant", "endmodule",
  "endobservables", "endrewards", "endsystem", "false", "formula", "filter", "func", "F", "global", "G", "init",
  "invariant", "I", "int", "label", "max", "mdp", "min", "module", "X", "nondeterministic", "observable",
  "observables", "of", "Pmax", "Pmin", "P", "pomdp", "popta", "probabilistic", "prob", "pta", "rate", "rewards",
  "Rmax", "Rmin", "R", "S", "stochastic", "system", "true", "U", "W",
]);
