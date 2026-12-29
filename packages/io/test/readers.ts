// Small readers for the formats that Donwinne only writes, each made from the format's published
// syntax and independent of the exporters. They give back a plain net, or for PRISM and SBML the model
// with its formulas, so that the tests can compare its behaviour with that of the exported net.
import { DOMParser } from "@xmldom/xmldom";
import { ArcKind } from "@pns/core";
import type { Arc, Plain } from "./behaviour";

// ---- text formats --------------------------------------------------------------------------------

/** LoLA 2: PLACE a, b; SAFE k: c;  MARKING a : 1;  TRANSITION t CONSUME a : 1; PRODUCE b : 1; */
export function readLola(text: string): Plain {
  const src = text.replace(/\{[^}]*\}/g, " ");
  const out: Plain = { places: new Map(), transitions: new Map() };
  const placeDecl = /PLACE([\s\S]*?);\s*MARKING/.exec(src)![1];
  for (const part of placeDecl.split(";")) {
    // "SAFE" only tells LoLA how much memory a place needs. It is no capacity.
    const m = /^\s*SAFE\s+(\d+)\s*:(.*)$/.exec(part);
    const names = (m ? m[2] : part).split(",").map((s) => s.trim()).filter(Boolean);
    for (const n of names) out.places.set(n, { m: 0, ...(m ? { safe: Number(m[1]) } : {}) });
  }
  const pairs = (s: string) =>
    s
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => {
        const [p, w] = x.split(":").map((y) => y.trim());
        return [p, Number(w)] as const;
      });
  for (const [p, w] of pairs(/MARKING([^;]*);/.exec(src)![1])) out.places.get(p)!.m = w;
  const tre = /TRANSITION\s+(\S+)\s+CONSUME([^;]*);\s*PRODUCE([^;]*);/g;
  let m: RegExpExecArray | null;
  while ((m = tre.exec(src)))
    out.transitions.set(m[1], {
      ins: pairs(m[2]).map(([place, w]) => ({ place, w, kind: "normal" })),
      outs: pairs(m[3]).map(([place, w]) => ({ place, w, kind: "normal" })),
    });
  return out;
}

/** TINA .net: tr t [I] p*2 q?1 r?-1 -> s*3 ;  pl p (2) */
export function readTina(text: string): Plain {
  const out: Plain = { places: new Map(), transitions: new Map() };
  for (const line of text.split("\n")) {
    const pl = /^pl\s+(\S+)(?:\s+\((\d+)\))?/.exec(line);
    if (pl) out.places.set(pl[1], { m: Number(pl[2] ?? 0) });
  }
  for (const line of text.split("\n")) {
    const tr = /^tr\s+(\S+)\s*(?:[[\]][^[\]]*[[\]])?\s*(.*?)\s*->\s*(.*)$/.exec(line);
    if (!tr) continue;
    const ins: Arc[] = [];
    for (const tok of tr[2].split(/\s+/).filter(Boolean)) {
      const x = /^([^*?]+)(?:\*(\d+)|\?(-?)(\d+))?$/.exec(tok)!;
      if (x[4] !== undefined) ins.push({ place: x[1], w: Number(x[4]), kind: x[3] ? "inhibitor" : "read" });
      else ins.push({ place: x[1], w: Number(x[2] ?? 1), kind: "normal" });
    }
    const outs: Arc[] = tr[3]
      .split(/\s+/)
      .filter(Boolean)
      .map((tok) => {
        const x = /^([^*]+)(?:\*(\d+))?$/.exec(tok)!;
        return { place: x[1], w: Number(x[2] ?? 1), kind: "normal" };
      });
    out.transitions.set(tr[1], { ins, outs });
  }
  return out;
}

/** APNN: \place{P_0}{\name{a} \init{3}} \transition{T_0}{\name{t}} \arc{A}{\from{P_0} \to{T_0} \weight{1} \type{ordinary}} */
export function readApnn(text: string): Plain {
  const out: Plain = { places: new Map(), transitions: new Map() };
  const placeName = new Map<string, string>();
  const transName = new Map<string, string>();
  for (const m of text.matchAll(/\\place\{([^}]*)\}\{\\name\{([^}]*)\}\s*\\init\{(\d+)\}(?:\s*\\capacity\{(\d+)\})?\}/g)) {
    placeName.set(m[1], m[2]);
    out.places.set(m[2], { m: Number(m[3]), ...(m[4] ? { cap: Number(m[4]) } : {}) });
  }
  for (const m of text.matchAll(/\\transition\{([^}]*)\}\{\\name\{([^}]*)\}/g)) {
    transName.set(m[1], m[2]);
    out.transitions.set(m[2], { ins: [], outs: [] });
  }
  const KIND: Record<string, ArcKind> = { ordinary: "normal", readarc: "read", inhibitor: "inhibitor", resetarc: "reset", equalarc: "equal" };
  for (const m of text.matchAll(/\\arc\{[^}]*\}\{\\from\{([^}]*)\}\s*\\to\{([^}]*)\}\s*\\weight\{(\d+)\}\s*\\type\{(\w+)\}/g)) {
    const w = Number(m[3]);
    if (placeName.has(m[1])) out.transitions.get(transName.get(m[2])!)!.ins.push({ place: placeName.get(m[1])!, w, kind: KIND[m[4]] });
    else out.transitions.get(transName.get(m[1])!)!.outs.push({ place: placeName.get(m[2])!, w, kind: "normal" });
  }
  return out;
}

// ---- classic analysis tools ----------------------------------------------------------------------

function plain(): Plain {
  return { places: new Map(), transitions: new Map() };
}
function trans(p: Plain, t: string) {
  if (!p.transitions.has(t)) p.transitions.set(t, { ins: [], outs: [] });
  return p.transitions.get(t)!;
}
const arc = (place: string, w: number): Arc => ({ place, w, kind: "normal" });

// ---- INA (.pnt), from the EBNF of the INA manual, sec. 2.3.4 -----------------------------------

export function readIna(text: string): Plain {
  const lines = text.replace(/\n$/, "").split("\n");
  let i = 0;
  const header = /^P {3}M {3}PRE,POST {2}NETZ (\d+)(?::(\S+))?$/.exec(lines[i++]);
  if (!header) throw new Error(`bad header: ${lines[0]}`);
  const struct: { nr: number; tokens: number; pre: [number, number][]; post: [number, number][] }[] = [];
  const list = (s: string) => [...s.matchAll(/(\d+)(?:: (\d+))?/g)].map((m) => [Number(m[1]), m[2] ? Number(m[2]) : 1] as [number, number]);
  for (; lines[i] !== "@"; i++) {
    const m = /^ *(\d+) (\d+) {4}(.*)$/.exec(lines[i]);
    if (!m) throw new Error(`bad place line: ${lines[i]}`);
    const [pre, post = ""] = m[3].split(",");
    struct.push({ nr: Number(m[1]), tokens: Number(m[2]), pre: list(pre), post: list(post) });
  }
  i++;
  if (lines[i++] !== "place nr.             name capacity time") throw new Error("bad place header");
  const places = new Map<number, { name: string; cap?: number }>();
  for (; lines[i] !== "@"; i++) {
    const m = /^ *(\d+): (.{16}) +(oo|\d+) +(\d+)$/.exec(lines[i]);
    if (!m) throw new Error(`bad place data: ${lines[i]}`);
    places.set(Number(m[1]), { name: m[2].trim(), cap: m[3] === "oo" ? undefined : Number(m[3]) });
  }
  i++;
  if (lines[i++] !== "trans nr.             name priority time") throw new Error("bad transition header");
  const transNames = new Map<number, string>();
  for (; lines[i] !== "@"; i++) {
    const m = /^ *(\d+): (.{16}) +(\d+) +(\d+)$/.exec(lines[i]);
    if (!m) throw new Error(`bad transition data: ${lines[i]}`);
    transNames.set(Number(m[1]), m[2].trim());
  }
  if (i !== lines.length - 1) throw new Error("text after the last section");
  const p = plain();
  for (const t of transNames.values()) trans(p, t);
  for (const s of struct) {
    const info = places.get(s.nr)!;
    p.places.set(info.name, { m: s.tokens, cap: info.cap });
    for (const [t, w] of s.pre) trans(p, transNames.get(t)!).outs.push(arc(info.name, w));
    for (const [t, w] of s.post) trans(p, transNames.get(t)!).ins.push(arc(info.name, w));
  }
  return p;
}

// ---- PEP low-level net, parsed the way PEP's reader (readpep.c) does ---------------------------

export function readPep(text: string): Plain {
  // "%" starts a comment that runs to the end of the line.
  const lines = text.split("\n").map((l) => l.replace(/%.*$/, "").trim()).filter(Boolean);
  if (lines[0] !== "PEP" || !["PTNet", "PetriBox"].includes(lines[1]) || !lines[2].startsWith("FORMAT_N")) throw new Error("bad header");
  const blocks = new Map<string, string[]>();
  let current = "";
  for (const l of lines.slice(3)) {
    if (/^[A-Z][A-Z]/.test(l)) {
      current = l;
      blocks.set(l, []);
    } else blocks.get(current)!.push(l);
  }
  for (const b of ["PL", "TR", "TP", "PT"]) if (!blocks.has(b)) throw new Error(`block ${b} missing`);
  const p = plain();
  const placeNames = new Map<number, string>();
  blocks.get("PL")!.forEach((l, k) => {
    const m = /^(\d+)"([^"]*)"(-?\d+)@(-?\d+)(.*)$/.exec(l);
    if (!m) throw new Error(`bad place: ${l}`);
    if (Number(m[1]) !== k + 1) throw new Error("places must be numbered 1, 2, ...");
    const marking = /M(\d+)/.exec(m[5]);
    const cap = /k(-?\d+)/.exec(m[5]);
    placeNames.set(Number(m[1]), m[2]);
    p.places.set(m[2], { m: marking ? Number(marking[1]) : 0, cap: cap && Number(cap[1]) >= 0 ? Number(cap[1]) : undefined });
  });
  const transNames = new Map<number, string>();
  blocks.get("TR")!.forEach((l, k) => {
    const m = /^(\d+)"([^"]*)"(-?\d+)@(-?\d+)$/.exec(l);
    if (!m || Number(m[1]) !== k + 1) throw new Error(`bad transition: ${l}`);
    transNames.set(Number(m[1]), m[2]);
    trans(p, m[2]);
  });
  for (const l of blocks.get("TP")!) {
    const m = /^(\d+)<(\d+)(?:w(\d+))?$/.exec(l);
    if (!m) throw new Error(`bad TP arc: ${l}`);
    trans(p, transNames.get(Number(m[1]))!).outs.push(arc(placeNames.get(Number(m[2]))!, m[3] ? Number(m[3]) : 1));
  }
  for (const l of blocks.get("PT")!) {
    const m = /^(\d+)>(\d+)(?:w(\d+))?$/.exec(l);
    if (!m) throw new Error(`bad PT arc: ${l}`);
    trans(p, transNames.get(Number(m[2]))!).ins.push(arc(placeNames.get(Number(m[1]))!, m[3] ? Number(m[3]) : 1));
  }
  return p;
}

// ---- Maria, from the net description language (Maria manual, ch. 1) ---------------------------

export function readMaria(text: string): Plain {
  const src = text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  if (!/typedef\s+struct\s*\{\s*\}\s*t\s*;/.test(src) || !/\bt\s+t\s*=\s*<t\s*;/.test(src)) throw new Error("black token type missing");
  const p = plain();
  for (const m of src.matchAll(/place\s+"([^"]+)"\s*(?:\(0\.\.(\d+)\)\s*)?t\s*(?::\s*(\d+)#t\s*)?;/g)) p.places.set(m[1], { m: m[3] ? Number(m[3]) : 0, cap: m[2] ? Number(m[2]) : undefined });
  const body = src.slice(src.search(/\btrans\b/) >= 0 ? src.search(/\btrans\b/) : src.length);
  for (const m of body.matchAll(/trans\s+"([^"]+)"\s*((?:(?:in|out)\s*\{[^}]*\}\s*)*);/g)) {
    const t = trans(p, m[1]);
    for (const part of m[2].matchAll(/(in|out)\s*\{([^}]*)\}/g))
      for (const a of part[2].matchAll(/place\s+"([^"]+)"\s*:\s*(\d+)#t\s*;/g)) (part[1] === "in" ? t.ins : t.outs).push(arc(a[1], Number(a[2])));
  }
  const left = body.replace(/trans\s+"([^"]+)"\s*((?:(?:in|out)\s*\{[^}]*\}\s*)*);/g, "").trim();
  if (left) throw new Error(`unparsed: ${left}`);
  return p;
}

// ---- PROD ------------------------------------------------------------------------------------------

export function readProd(text: string): Plain {
  const p = plain();
  let t: ReturnType<typeof trans> | null = null;
  let side: "in" | "out" | null = null;
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (!l) continue;
    let m: RegExpExecArray | null;
    if ((m = /^#place (\w+)\s+lo\(<\.1\.>\) hi\(<\.1\.>\)(?: mk\((\d+)<\.1\.>\))?$/.exec(l))) p.places.set(m[1], { m: m[2] ? Number(m[2]) : 0 });
    else if ((m = /^#trans (\w+)$/.exec(l))) t = trans(p, m[1]);
    else if (l === "in {" || l === "out {") side = l === "in {" ? "in" : "out";
    else if (l === "}") side = null;
    else if ((m = /^(\w+): (\d+) <\.d\.>;$/.exec(l)) && t && side) (side === "in" ? t.ins : t.outs).push(arc(m[1], Number(m[2])));
    else if (l === "#endtr") t = null;
    else throw new Error(`unparsed line: ${l}`);
  }
  return p;
}

// ---- PRISM (manual, "Expressions" and "The PRISM Language") -------------------------------------

/** Whole numbers of 32 bits, real numbers and truth values are different types in PRISM. */
interface PrismValue {
  type: "int" | "double" | "bool";
  v: number;
}
type PrismEnv = ReadonlyMap<string, PrismValue>;
type PrismExpr = (env: PrismEnv) => PrismValue;

const int = (v: number): PrismValue => {
  if (!Number.isInteger(v) || Math.abs(v) >= 2 ** 31) throw new Error(`${v} is no int`);
  return { type: "int", v };
};
const double = (v: number): PrismValue => ({ type: "double", v });
const bool = (b: boolean): PrismValue => ({ type: "bool", v: Number(b) });
const numeric = (x: PrismValue): PrismValue => {
  if (x.type === "bool") throw new Error("a number is needed, not a truth value");
  return x;
};
const truth = (x: PrismValue): boolean => {
  if (x.type !== "bool") throw new Error("a truth value is needed, not a number");
  return !!x.v;
};
/** The result of whole numbers is whole. */
const same = (xs: PrismValue[], v: number) => (xs.every((x) => numeric(x).type === "int") ? int(v) : double(v));

const PRISM_CALLS: Record<string, (...xs: PrismValue[]) => PrismValue> = {
  min: (...xs) => same(xs, Math.min(...xs.map((x) => x.v))),
  max: (...xs) => same(xs, Math.max(...xs.map((x) => x.v))),
  floor: (x) => int(Math.floor(numeric(x).v)),
  ceil: (x) => int(Math.ceil(numeric(x).v)),
  round: (x) => int(Math.round(numeric(x).v)),
  pow: (x, y) => {
    if (numeric(x).type === "int" && numeric(y).type === "int" && y.v < 0) throw new Error("a negative power of an int");
    return same([x, y], x.v ** y.v);
  },
  mod: (x, y) => {
    if (x.type !== "int" || y.type !== "int" || y.v <= 0) throw new Error("mod needs ints");
    return int(((x.v % y.v) + y.v) % y.v);
  },
  log: (x, y) => double(Math.log(numeric(x).v) / Math.log(numeric(y).v)),
};

class PrismParser {
  private i = 0;
  private readonly tokens: string[];
  constructor(text: string) {
    this.tokens = text.replace(/\/\/.*$/gm, "").match(/\d*\.?\d+(?:e[+-]?\d+)?|[A-Za-z_]\w*'?|->|\.\.|<=|>=|!=|[^\s\w]/g) ?? [];
  }
  get next(): string | undefined {
    return this.tokens[this.i];
  }
  has(t: string): boolean {
    if (this.next !== t) return false;
    this.i++;
    return true;
  }
  take(t?: string): string {
    if (this.next === undefined || (t !== undefined && this.next !== t)) throw new Error(`expected ${t ?? "more"} but got ${this.tokens.slice(this.i, this.i + 5).join(" ")}`);
    return this.tokens[this.i++];
  }

  expr(): PrismExpr {
    const condition = this.or();
    if (!this.has("?")) return condition;
    const a = this.expr();
    this.take(":");
    const b = this.expr();
    return (env) => (truth(condition(env)) ? a(env) : b(env));
  }
  private left(operand: () => PrismExpr, apply: Record<string, (x: PrismValue, y: () => PrismValue) => PrismValue>): PrismExpr {
    let l = operand();
    while (this.next !== undefined && Object.prototype.hasOwnProperty.call(apply, this.next)) {
      const f = apply[this.take()];
      const [x, y] = [l, operand()];
      l = (env) => f(x(env), () => y(env));
    }
    return l;
  }
  private or = () => this.left(this.and, { "|": (x, y) => bool(truth(x) || truth(y())) });
  private and = () => this.left(this.not, { "&": (x, y) => bool(truth(x) && truth(y())) });
  private not = (): PrismExpr => {
    if (!this.has("!")) return this.equality();
    const x = this.not();
    return (env) => bool(!truth(x(env)));
  };
  private equality = () =>
    this.left(this.comparison, { "=": (x, y) => bool(numeric(x).v === numeric(y()).v), "!=": (x, y) => bool(numeric(x).v !== numeric(y()).v) });
  private comparison = () =>
    this.left(this.sum, {
      "<": (x, y) => bool(numeric(x).v < numeric(y()).v),
      "<=": (x, y) => bool(numeric(x).v <= numeric(y()).v),
      ">": (x, y) => bool(numeric(x).v > numeric(y()).v),
      ">=": (x, y) => bool(numeric(x).v >= numeric(y()).v),
    });
  private sum = () =>
    this.left(this.product, {
      "+": (x, y) => ((r) => same([x, r], x.v + r.v))(y()),
      "-": (x, y) => ((r) => same([x, r], x.v - r.v))(y()),
    });
  private product = () =>
    this.left(this.minus, {
      "*": (x, y) => ((r) => same([x, r], x.v * r.v))(y()),
      "/": (x, y) => double(numeric(x).v / numeric(y()).v),
    });
  private minus = (): PrismExpr => {
    if (!this.has("-")) return this.atom();
    const x = this.minus();
    return (env) => ((r) => same([r], -r.v))(x(env));
  };
  private atom(): PrismExpr {
    const t = this.take();
    if (t === "(") {
      const x = this.expr();
      this.take(")");
      return x;
    }
    if (/^[\d.]/.test(t)) {
      const v = /^\d+$/.test(t) ? int(Number(t)) : double(Number(t));
      return () => v;
    }
    if (t === "true" || t === "false") return () => bool(t === "true");
    if (this.has("(")) {
      const f = PRISM_CALLS[t];
      if (!f) throw new Error(`PRISM has no function ${t}`);
      const args = [this.expr()];
      while (this.has(",")) args.push(this.expr());
      this.take(")");
      return (env) => f(...args.map((a) => a(env)));
    }
    return (env) => {
      const v = env.get(t);
      if (!v) throw new Error(`PRISM does not know ${t}`);
      return v;
    };
  }
}

export interface PrismModel {
  variables: { name: string; greatest: number; init: number }[];
  commands: { label: string; guard: (state: Record<string, number>) => boolean; rate: (state: Record<string, number>) => number; updates: [string, (state: Record<string, number>) => number][] }[];
  constants: Map<string, PrismValue>;
  formulas: Map<string, (state: Record<string, number>) => number>;
}

export function readPrism(text: string): PrismModel {
  const p = new PrismParser(text);
  const constants = new Map<string, PrismValue>();
  const formulas = new Map<string, PrismExpr>();
  const variables: PrismModel["variables"] = [];
  const env = (state: Record<string, number>): PrismEnv => {
    const all = new Map(constants);
    for (const [name, v] of Object.entries(state)) all.set(name, int(v));
    // Formulas are only worked out when they are used.
    return { get: (name: string) => all.get(name) ?? formulas.get(name)?.(all) } as PrismEnv;
  };
  const commands: PrismModel["commands"] = [];
  p.take("ctmc");
  while (p.has("const")) {
    const type = p.take();
    const name = p.take();
    p.take("=");
    const v = p.expr()(constants);
    if (type === "int" ? v.type !== "int" : v.type === "bool") throw new Error(`${name} is not of the type ${type}`);
    constants.set(name, type === "int" ? v : double(v.v));
    p.take(";");
  }
  while (p.has("formula")) {
    const name = p.take();
    p.take("=");
    formulas.set(name, p.expr());
    p.take(";");
  }
  p.take("module");
  p.take();
  while (p.next !== "[" && p.next !== "endmodule") {
    const name = p.take();
    for (const t of [":", "[", "0", ".."]) p.take(t);
    const greatest = p.expr()(constants);
    p.take("]");
    p.take("init");
    const init = Number(p.take());
    p.take(";");
    if (greatest.type !== "int" || greatest.v < 1 || init > greatest.v) throw new Error(`the range of ${name} is wrong`);
    variables.push({ name, greatest: greatest.v, init });
  }
  while (p.has("[")) {
    const label = p.take();
    p.take("]");
    const guard = p.expr();
    p.take("->");
    const rate = p.expr();
    p.take(":");
    const updates: [string, PrismExpr][] = [];
    if (!p.has("true"))
      do {
        p.take("(");
        const name = p.take();
        if (!name.endsWith("'")) throw new Error(`${name} is not an update`);
        p.take("=");
        updates.push([name.slice(0, -1), p.expr()]);
        p.take(")");
      } while (p.has("&"));
    p.take(";");
    commands.push({
      label,
      guard: (s) => truth(guard(env(s))),
      rate: (s) => numeric(rate(env(s))).v,
      updates: updates.map(([name, e]) => [name, (s) => numeric(e(env(s))).v]),
    });
  }
  p.take("endmodule");
  if (p.next !== undefined) throw new Error(`more text: ${p.next}`);
  const names = [...constants.keys(), ...formulas.keys(), ...variables.map((v) => v.name)];
  if (new Set(names).size < names.length) throw new Error("a name is used twice");
  return { variables, commands, constants, formulas: new Map([...formulas].map(([name, e]) => [name, (s) => numeric(e(env(s))).v])) };
}

/** The state graph of a PRISM model: a command can run if its guard holds, and its rate is not 0. */
export function prismLts(text: string): Lts {
  const { variables, commands } = readPrism(text);
  const greatest = new Map(variables.map((v) => [v.name, v.greatest]));
  return explore(Object.fromEntries(variables.map((v) => [v.name, v.init])), (s) =>
    commands.flatMap(({ label, guard, rate, updates }) => {
      if (!guard(s)) return [];
      const r = rate(s);
      if (!(r >= 0)) throw new Error(`the rate of ${label} is ${r}`);
      if (r === 0) return [];
      const next = { ...s };
      for (const [name, value] of updates) {
        const v = value(s);
        if (!Number.isInteger(v) || v < 0 || v > greatest.get(name)!) throw new Error(`${label} sets ${name} to ${v}`);
        next[name] = v;
      }
      return [[label, next] as const];
    }),
  );
}

// ---- SBML Level 2, with the MathML that it allows --------------------------------------------------

type SbmlValue = number | boolean;
type SbmlEnv = (id: string) => SbmlValue;

export interface SbmlModel {
  species: Map<string, { initial: number; boundary: boolean }>;
  parameters: Map<string, number | undefined>;
  reactions: { id: string; reactants: Map<string, number>; products: Map<string, number>; modifiers: string[]; law?: (state: Record<string, number>) => number }[];
  /** Values of parameters that follow from the state. */
  rules: Map<string, (state: Record<string, number>) => number>;
  definitions: string[];
}

const children = (e: Element, tag?: string) => Array.from(e.childNodes as unknown as ArrayLike<Element>).filter((c) => c.nodeType === 1 && (!tag || c.nodeName === tag));
const only = (e: Element, tag?: string) => {
  const all = children(e, tag);
  if (all.length !== 1) throw new Error(`<${e.nodeName}> needs one <${tag ?? "..."}>`);
  return all[0];
};

const MATH: Record<string, (...x: number[]) => SbmlValue> = {
  plus: (...x) => x.reduce((a, b) => a + b, 0),
  times: (...x) => x.reduce((a, b) => a * b, 1),
  minus: (x, y) => (y === undefined ? -x : x - y),
  divide: (x, y) => x / y,
  power: (x, y) => x ** y,
  root: Math.sqrt,
  abs: Math.abs,
  exp: Math.exp,
  ln: Math.log,
  floor: Math.floor,
  ceiling: Math.ceil,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  arcsin: Math.asin,
  arccos: Math.acos,
  arctan: Math.atan,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  eq: (x, y) => x === y,
  neq: (x, y) => x !== y,
  lt: (x, y) => x < y,
  leq: (x, y) => x <= y,
  gt: (x, y) => x > y,
  geq: (x, y) => x >= y,
};

function sbmlMath(e: Element, env: SbmlEnv, functions: ReadonlyMap<string, (x: SbmlValue[]) => SbmlValue>): SbmlValue {
  const value = (x: Element) => sbmlMath(x, env, functions);
  const n = (x: Element) => {
    const v = value(x);
    if (typeof v !== "number") throw new Error("a number is needed, not a truth value");
    return v;
  };
  const b = (x: Element) => {
    const v = value(x);
    if (typeof v !== "boolean") throw new Error("a truth value is needed, not a number");
    return v;
  };
  switch (e.nodeName) {
    case "cn": {
      const text = e.textContent!.trim();
      if (!/^-?\d+(\.\d+)?$/.test(text)) throw new Error(`${text} is not a decimal number`);
      return Number(text);
    }
    case "ci":
      return env(e.textContent!.trim());
    case "true":
    case "false":
      return e.nodeName === "true";
    case "piecewise": {
      for (const piece of children(e, "piece")) {
        const [v, condition] = children(piece);
        if (b(condition)) return value(v);
      }
      return value(only(only(e, "otherwise")));
    }
    case "apply": {
      const [f, ...args] = children(e);
      if (f.nodeName === "ci") {
        const own = functions.get(f.textContent!.trim());
        if (!own) throw new Error(`SBML does not know the function ${f.textContent}`);
        return own(args.map(value));
      }
      if (f.nodeName === "and") return args.every(b);
      if (f.nodeName === "or") return args.some(b);
      if (f.nodeName === "not") return !b(args[0]);
      if (f.nodeName === "log") return args.length > 1 ? Math.log(n(args[1])) / Math.log(n(only(args[0]))) : Math.log10(n(args[0]));
      if (!MATH[f.nodeName]) throw new Error(`SBML has no <${f.nodeName}>`);
      return MATH[f.nodeName](...args.map(n));
    }
  }
  throw new Error(`SBML has no <${e.nodeName}>`);
}

export function readSbml(text: string): SbmlModel {
  const problems: string[] = [];
  const doc = new DOMParser({ onError: (level, message) => problems.push(`${level}: ${message}`) }).parseFromString(text, "text/xml") as unknown as Document;
  if (problems.length) throw new Error(problems[0]);
  const model = only(doc.documentElement, "model");
  const list = (tag: string, of: string, inside = model) => children(inside, tag).flatMap((l) => children(l, of));
  const ids = new Set<string>();
  const id = (e: Element) => {
    const s = e.getAttribute("id") ?? "";
    if (!/^[A-Za-z_]\w*$/.test(s) || ids.has(s)) throw new Error(`the id "${s}" of <${e.nodeName}> is not valid or used twice`);
    ids.add(s);
    return s;
  };
  id(model);
  const math = (e: Element) => only(only(e, "math"));
  const functions = new Map<string, (x: SbmlValue[]) => SbmlValue>();
  for (const f of list("listOfFunctionDefinitions", "functionDefinition")) {
    const lambda = math(f);
    const params = children(lambda, "bvar").map((v) => only(v, "ci").textContent!.trim());
    const [body] = children(lambda).slice(params.length);
    // A definition can only use its parameters and what is defined before it.
    const before = new Map(functions);
    functions.set(id(f), (x) => {
      if (x.length !== params.length) throw new Error("wrong number of arguments");
      return sbmlMath(body, (name) => {
        const i = params.indexOf(name);
        if (i < 0) throw new Error(`a function uses ${name}`);
        return x[i];
      }, before);
    });
  }
  list("listOfCompartments", "compartment").forEach(id);
  const species: SbmlModel["species"] = new Map();
  for (const s of list("listOfSpecies", "species")) species.set(id(s), { initial: Number(s.getAttribute("initialAmount")), boundary: s.getAttribute("boundaryCondition") === "true" });
  const parameters: SbmlModel["parameters"] = new Map();
  for (const p of list("listOfParameters", "parameter")) parameters.set(id(p), p.hasAttribute("value") ? Number(p.getAttribute("value")) : undefined);
  const evaluator = (e: Element, allowed: (name: string) => boolean) => (state: Record<string, number>) => {
    const v = sbmlMath(e, (name) => {
      if (species.has(name) && !allowed(name)) throw new Error(`the law uses the species ${name}, which the reaction does not list`);
      const x = species.has(name) ? state[name] : parameters.get(name);
      if (x === undefined) throw new Error(`SBML does not know ${name}`);
      return x;
    }, functions);
    if (typeof v !== "number") throw new Error("a formula is no number");
    return v;
  };
  const reactions = list("listOfReactions", "reaction").map((r) => {
    const refs = (tag: string) => new Map(list(tag, "speciesReference", r).map((x) => [x.getAttribute("species")!, Number(x.getAttribute("stoichiometry") ?? 1)]));
    const [reactants, products] = [refs("listOfReactants"), refs("listOfProducts")];
    const modifiers = list("listOfModifiers", "modifierSpeciesReference", r).map((x) => x.getAttribute("species")!);
    for (const s of [...reactants.keys(), ...products.keys(), ...modifiers]) if (!species.has(s)) throw new Error(`${s} is no species`);
    const [law] = children(r, "kineticLaw");
    return { id: id(r), reactants, products, modifiers, law: law && evaluator(math(law), (s) => reactants.has(s) || products.has(s) || modifiers.includes(s)) };
  });
  const rules = new Map(list("listOfRules", "assignmentRule").map((r) => [r.getAttribute("variable")!, evaluator(math(r), () => true)]));
  return { species, parameters, reactions, rules, definitions: [...functions.keys()] };
}

/** The state graph of an SBML model that is simulated in single steps: a reaction can run if its law is not 0. */
export function sbmlLts(text: string): Lts {
  const { species, reactions } = readSbml(text);
  return explore(Object.fromEntries([...species].map(([s, { initial }]) => [s, initial])), (state) =>
    reactions.flatMap(({ id, reactants, products, law }) => {
      const runs = law ? law(state) : [...reactants].every(([s, n]) => state[s] >= n) ? 1 : 0;
      if (!(runs >= 0)) throw new Error(`the law of ${id} is ${runs}`);
      if (!runs) return [];
      const next = { ...state };
      for (const [m, sign] of [[reactants, -1], [products, 1]] as const) for (const [s, n] of m) if (!species.get(s)!.boundary) next[s] += sign * n;
      for (const [s, n] of Object.entries(next)) if (n < 0) throw new Error(`${id} leaves ${n} of ${s}`);
      return [[id, next] as const];
    }),
  );
}

// ---- state graphs -----------------------------------------------------------------------------------

type Lts = { states: string[]; edges: string[] };

/** All states that can be reached, in the notation of `lts`. An underscore at the end of a name is left out: it tells it from a word of the format. */
function explore(initial: Record<string, number>, steps: (state: Record<string, number>) => (readonly [string, Record<string, number>])[]): Lts {
  const key = (s: Record<string, number>) =>
    Object.entries(s)
      .map(([name, n]) => [name.replace(/_$/, ""), n] as const)
      .filter(([, n]) => n)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, n]) => `${name}=${n}`)
      .join(",");
  const seen = new Set([key(initial)]);
  const queue = [initial];
  const edges: string[] = [];
  for (let state = queue.shift(); state; state = queue.shift())
    for (const [label, next] of steps(state)) {
      const to = key(next);
      if (!seen.has(to)) {
        if (seen.size > 5000) throw new Error("too many states");
        seen.add(to);
        queue.push(next);
      }
      edges.push(`${key(state)} -${label.replace(/_$/, "")}-> ${to}`);
    }
  return { states: [...seen].sort(), edges: edges.sort() };
}
