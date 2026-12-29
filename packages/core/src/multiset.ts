import type { Value } from "./expr";

/** A text that is the same for equal colours and different for different ones. */
export function colourKey(v: Value): string {
  // JSON has no NaN or Infinity and would write both as null.
  return typeof v === "number" ? String(v) : JSON.stringify(v);
}

const DOT_KEY = colourKey("dot");

function show(v: Value): string {
  if (Array.isArray(v)) return `(${v.map(show).join(",")})`;
  return String(v);
}

/** A finite multiset of colour values with positive counts. Immutable. */
export class Multiset {
  private readonly m: Map<string, { v: Value; n: number }>;

  constructor(entries?: Iterable<[Value, number]>) {
    this.m = new Map();
    if (entries) for (const [v, n] of entries) this.addMut(v, n);
  }

  static of(v: Value, n = 1): Multiset {
    return new Multiset([[v, n]]);
  }

  private addMut(v: Value, n: number) {
    if (n === 0) return;
    const k = colourKey(v);
    const cur = this.m.get(k);
    const total = (cur?.n ?? 0) + n;
    if (total <= 0) this.m.delete(k);
    else this.m.set(k, { v, n: total });
  }

  count(v: Value): number {
    return this.m.get(colourKey(v))?.n ?? 0;
  }

  get size(): number {
    let s = 0;
    for (const e of this.m.values()) s += e.n;
    return s;
  }

  get isEmpty(): boolean {
    return this.m.size === 0;
  }

  entries(): [Value, number][] {
    return [...this.m.values()].map((e) => [e.v, e.n]);
  }

  plus(o: Multiset): Multiset {
    const r = new Multiset(this.entries());
    for (const [v, n] of o.entries()) r.addMut(v, n);
    return r;
  }

  /** this - o, clamped at zero. */
  minus(o: Multiset): Multiset {
    const r = new Multiset(this.entries());
    for (const [v, n] of o.entries()) r.addMut(v, -Math.min(n, r.count(v)));
    return r;
  }

  scale(k: number): Multiset {
    return new Multiset(this.entries().map(([v, n]) => [v, n * k]));
  }

  /** this ≤ o, pointwise. */
  leq(o: Multiset): boolean {
    for (const [v, n] of this.entries()) if (o.count(v) < n) return false;
    return true;
  }

  equals(o: Multiset): boolean {
    return this.leq(o) && o.leq(this);
  }

  private sorted(): [string, { v: Value; n: number }][] {
    return [...this.m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /**
   * Text that identifies the multiset: equal multisets have equal keys, different ones different
   * keys. (The display form is not enough: the text "1" and the number 1 look the same in it.)
   */
  key(): string {
    // Only plain tokens, the usual case in uncoloured nets: the count says it all.
    if (this.m.size === 1) for (const [k, e] of this.m) if (k === DOT_KEY) return String(e.n);
    return this.sorted()
      .map(([k, e]) => `${e.n}\`${k}`)
      .join("++");
  }

  /** For keys of values that contain a multiset, such as a tuple. */
  toJSON(): { multiset: string } {
    return { multiset: this.key() };
  }

  /** Canonical, sorted text form such as 2`a++b. Empty multiset is "". */
  toString(): string {
    return this.sorted()
      .map(([, e]) => (e.n === 1 ? show(e.v) : `${e.n}\`${show(e.v)}`))
      .join("++");
  }
}

/** What `when(condition, value)` gives if the condition does not hold: no tokens, and zero in a sum. */
export const NOTHING = new Multiset();
