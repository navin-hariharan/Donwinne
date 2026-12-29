// A net without colours as the text formats and the classic analysis tools know it: names that they
// accept, and at most one number for each thing that a transition asks of a place or does to it,
// however many arcs say so. The copies of a logical place are one place; coarse nodes are left out.

import { Net, Place, Transition, timeBase } from "@pns/core";
import { ExportError, Names, Warn, arcsOf, assignNames, numberEvaluator, realPlaces, weightOf } from "./text-common";

export interface PlainPlace {
  name: string;
  marking: number;
  /** The most tokens it may hold; Infinity if there is no limit. */
  capacity: number;
  /** Simulations never change its marking. */
  fixed: boolean;
  /** It can hold parts of tokens. */
  continuous: boolean;
  x: number;
  y: number;
}

/** What a transition asks of the places and does to them: numbers of tokens by place name. */
export interface PlainTransition {
  name: string;
  transition: Transition;
  /** What it takes. */
  take: Map<string, number>;
  /** What read arcs ask for. */
  read: Map<string, number>;
  /** What equal arcs ask for: no more and no less. */
  equal: Map<string, number>;
  /** What has to be there, for all of these. */
  need: Map<string, number>;
  /** It can only fire while a place holds fewer tokens than this. */
  below: Map<string, number>;
  /** The places that it empties, after it has taken its tokens. */
  empties: Set<string>;
  /** What it gives, in the end. */
  give: Map<string, number>;
  /** What mass action counts: the tokens of normal and read arcs. */
  counts: Map<string, number>;
}

export interface PlainNet {
  names: Names;
  places: PlainPlace[];
  transitions: PlainTransition[];
}

/** `reserved`: words that cannot be names. `real`: amounts need not be whole numbers. */
export function plainNet(net: Net, { reserved, real = false }: { reserved?: ReadonlySet<string>; real?: boolean } = {}): PlainNet {
  const names = assignNames(net, undefined, reserved);
  const evaluate = numberEvaluator(net);
  const amount = (src: string, what: string): number => {
    const x = evaluate(src, what);
    if (x < 0 || (!real && !Number.isInteger(x))) throw new ExportError(`${what} "${src}" is not ${real ? "an amount" : "a whole number"} of tokens (it is ${x}).`);
    return x;
  };

  const base = timeBase(net.netClass);
  const places = names.places.map((p: Place): PlainPlace => ({
    name: names.place.get(p.id)!,
    marking: amount(p.marking, `The marking of "${p.name}"`),
    capacity: Infinity,
    fixed: false,
    continuous: base === "continuous",
    x: Math.round(p.x),
    y: Math.round(p.y),
  }));
  // What holds for one copy of a logical place holds for all of them.
  const byName = new Map(places.map((p) => [p.name, p]));
  for (const p of realPlaces(net)) {
    const place = byName.get(names.place.get(p.id)!)!;
    if (p.capacity && p.capacity > 0) place.capacity = Math.min(place.capacity, p.capacity);
    if (base && p.fixed) place.fixed = true;
    if (base === "hybrid" && p.continuous) place.continuous = true;
  }

  const arcs = arcsOf(net, names);
  const transitions = names.transitions.map((t): PlainTransition => {
    const none = () => new Map<string, number>();
    const out: PlainTransition = { name: names.transition.get(t.id)!, transition: t, take: none(), read: none(), equal: none(), need: none(), below: none(), empties: new Set(), give: none(), counts: none() };
    const add = (m: Map<string, number>, p: string, n: number) => n > 0 && m.set(p, (m.get(p) ?? 0) + n);
    const atLeast = (m: Map<string, number>, p: string, n: number) => n > (m.get(p) ?? 0) && m.set(p, n);
    const { pre, post } = arcs.get(t.id)!;
    for (const { place, arc } of pre) {
      if (arc.kind === "reset") {
        out.empties.add(place);
        continue;
      }
      const w = amount(weightOf(arc), `The weight of an arc of "${t.name}"`);
      const below = (n: number) => out.below.set(place, Math.min(n, out.below.get(place) ?? Infinity));
      if (arc.kind === "inhibitor") {
        if (w > 0) below(w);
        continue;
      }
      if (arc.kind === "normal") add(out.take, place, w);
      if (arc.kind === "read") atLeast(out.read, place, w);
      const n = arc.kind === "normal" ? out.take.get(place) ?? 0 : w;
      atLeast(out.need, place, n);
      if (arc.kind === "equal") {
        // Two different numbers are never there at once: the place would have to hold the larger one too.
        const other = out.equal.get(place) ?? w;
        if (other !== w) atLeast(out.read, place, Math.max(other, w));
        out.equal.set(place, Math.min(other, w));
        below(w + 1);
      } else atLeast(out.counts, place, n);
    }
    for (const { place, arc } of post) add(out.give, place, amount(weightOf(arc), `The weight of an arc of "${t.name}"`));
    return out;
  });
  return { names, places, transitions };
}

/**
 * The net with a place for the free room of each place that can be filled up: what fills the place
 * takes from there. For tools without capacities, and for those that only take them for a hint about
 * the memory they need. (Not for nets with reset arcs.)
 */
export function withFreePlaces({ names, places, transitions }: PlainNet): PlainNet {
  const gains = transitions.map(({ take, give }) => {
    const out = new Map(give);
    for (const [p, n] of take) out.set(p, (out.get(p) ?? 0) - n);
    return out;
  });
  const filled = new Set(gains.flatMap((g) => [...g].flatMap(([p, n]) => (n > 0 ? [p] : []))));
  const free = new Map<string, string>();
  const added: PlainPlace[] = [];
  for (const p of places) {
    if (p.marking > p.capacity) throw new ExportError(`The marking of "${p.name}" (${p.marking}) exceeds its capacity ${p.capacity}.`);
    if (p.capacity === Infinity || !filled.has(p.name)) continue;
    const name = names.fresh(`${p.name}_free`);
    free.set(p.name, name);
    added.push({ ...p, name, marking: p.capacity - p.marking, x: p.x + 30, y: p.y + 30 });
  }
  if (!free.size) return { names, places, transitions };
  return {
    names,
    places: [...places, ...added],
    transitions: transitions.map((t, i) => {
      const [take, need, give] = [new Map(t.take), new Map(t.need), new Map(t.give)];
      for (const [p, n] of gains[i]) {
        const room = free.get(p);
        if (!room) continue;
        if (n > 0) for (const m of [take, need]) m.set(room, n);
        if (n < 0) give.set(room, -n);
      }
      return { ...t, take, need, give };
    }),
  };
}

/** What a transition gives where arcs can only take and give: also what it only looked for. */
export function returned({ take, need, give }: PlainTransition): Map<string, number> {
  const out = new Map<string, number>();
  for (const [p, n] of need) if (n > (take.get(p) ?? 0)) out.set(p, n - (take.get(p) ?? 0));
  for (const [p, n] of give) out.set(p, (out.get(p) ?? 0) + n);
  return out;
}

/** Says that a format has no times, rates or sounds, if the net has any. */
export function withoutTime(net: Net, format: string, warn: Warn): void {
  const lost = net.transitions.some((t) => t.interval) && net.netClass === "timed" ? "firing intervals"
    : net.transitions.some((t) => t.sound) && net.netClass === "music" ? "sounds"
    : net.transitions.some((t) => t.rate?.trim() || t.kind) && timeBase(net.netClass) ? "rates"
    : undefined;
  if (lost) warn(`${format} has no ${lost}, so the file only holds the net without them.`);
}
