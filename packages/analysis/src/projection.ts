// The colour-blind projection of a coloured (or ambient) net: the net Snoopy would run if the
// colours were ignored. Every place counts its tokens regardless of colour, every coloured
// transition becomes one uncoloured transition, and an arc's weight is the number of tokens it
// moves in one firing. Konios (2015) analyses the case studies this way in chapter 7: Charlie
// prints uncoloured markings (Figs 7.44-7.49), and any user can take any database token.

import { emptyNet, isColoured, type Net } from "@pns/core";
import { toPTNet, type PTArcKind } from "./ptnet";

export interface ProjectionOptions {
  /**
   * How capacities carry over. "none" (default): dropped, as Snoopy's P/T nets have none and the
   * total bound of Konios (2015, §4.5.1) is not part of the model. "sum": a place's capacity per
   * colour times the number of its colours.
   */
  capacities?: "none" | "sum";
}

export interface Projection {
  /** The uncoloured net (class "pt", or "xpt" when it keeps inhibitor, read or reset arcs). */
  net: Net;
  /** Things the projection had to decide, one sentence each. */
  notes: string[];
}

/**
 * Colour-blind projection of a coloured net: places keep their names and hold the total number of
 * tokens of their initial marking; each transition keeps its name; each arc gets the number of
 * tokens one firing moves or reads along it (1 for an inscription such as `x`). An inhibitor arc
 * counts the tokens of all colours, so a colour-sensitive test "no token of my colour" becomes "no
 * token at all". Where the weight differs between bindings, the largest is taken (for inhibitor
 * arcs the smallest), with a note. Uncoloured nets are returned unchanged. Throws if the net has
 * errors, and for equal arcs and reset arcs of single colours, which mean nothing without colours.
 */
export function colourBlindProjection(net: Net, opts: ProjectionOptions = {}): Projection {
  if (!isColoured(net.netClass) && net.netClass !== "apn" && net.netClass !== "tapn") return { net, notes: [] };
  const pt = toPTNet(net);
  if (pt.errors.length) throw new Error(`The net has errors: ${pt.errors[0]}`);
  const notes: string[] = [];
  if (net.netClass === "tapn")
    notes.push("A T-APN's complement places hold the complementary colours; projected, they count tokens of every colour together.");

  const out = emptyNet("pt", `${net.name} (colour-blind)`);
  out.comment = `Colour-blind projection of ${net.name}: token counts summed over colours, one transition per coloured transition.`;
  // Places by base name (logical places already share one slot in the P/T view).
  const placeOf = new Map<string, number>();
  const placeBase = pt.places.map((p) => p.baseName ?? p.name);
  const original = new Map(net.places.map((p) => [p.name, p]));
  const colours = new Map<string, number>();
  placeBase.forEach((b) => {
    colours.set(b, (colours.get(b) ?? 0) + 1);
    if (!placeOf.has(b)) {
      placeOf.set(b, out.places.length);
      const o = original.get(b);
      out.places.push({ id: o?.id ?? b, name: b, x: o?.x ?? 0, y: o?.y ?? 0, marking: "0", ...(o?.comment ? { comment: o.comment } : {}) });
    }
  });
  const totals = new Map<string, number>();
  pt.m0.forEach((v, i) => totals.set(placeBase[i], (totals.get(placeBase[i]) ?? 0) + v));
  for (const p of out.places) p.marking = String(totals.get(p.name) ?? 0);
  if (opts.capacities === "sum") {
    for (const p of out.places) {
      const o = original.get(p.name);
      if (o?.capacity !== undefined) p.capacity = o.capacity * (colours.get(p.name) ?? 1);
    }
  } else if (net.places.some((p) => p.capacity !== undefined)) notes.push("Capacities are dropped, as in an uncoloured Snoopy net.");

  // Transitions by base name; arcs from the bindings.
  const transOf = new Map<string, string>();
  const origT = new Map(net.transitions.map((t) => [t.name, t]));
  const bindings = new Map<string, number[]>();
  pt.transitions.forEach((t, i) => {
    const b = t.baseName ?? t.name;
    if (!bindings.has(b)) bindings.set(b, []);
    bindings.get(b)!.push(i);
  });
  for (const [b] of bindings) {
    const o = origT.get(b);
    const id = o?.id ?? b;
    transOf.set(b, id);
    out.transitions.push({ id, name: b, x: o?.x ?? 0, y: o?.y ?? 0, ...(o?.comment ? { comment: o.comment } : {}) });
  }
  for (const t of net.transitions)
    if (!bindings.has(t.name)) notes.push(`${t.name} has no binding (its guard is never true) and is left out.`);

  // What a binding moves or tests on each colour, per (place, transition, kind, direction).
  type Key = string;
  const perBinding = new Map<Key, Map<number, Map<number, number>>>();
  for (const a of pt.arcs) {
    const key = `${placeBase[a.place]}\u0000${pt.transitions[a.transition].baseName ?? pt.transitions[a.transition].name}\u0000${a.kind}\u0000${a.dir}`;
    if (a.weight === null) throw new Error(`Arc ${a.label} has a marking-dependent weight, which the colour-blind projection does not support.`);
    let byBinding = perBinding.get(key);
    if (!byBinding) perBinding.set(key, (byBinding = new Map()));
    let byColour = byBinding.get(a.transition);
    if (!byColour) byBinding.set(a.transition, (byColour = new Map()));
    // Of several arcs for one colour, normal arcs add up; of tests, the strictest counts.
    const prev = byColour.get(a.place);
    byColour.set(a.place, prev === undefined ? a.weight : a.kind === "normal" ? prev + a.weight : a.kind === "inhibitor" ? Math.min(prev, a.weight) : Math.max(prev, a.weight));
  }
  let arcNo = 0;
  let extended = false;
  for (const [k, byBinding] of perBinding) {
    const [place, trans, kind, dir] = k.split("\u0000") as [string, string, PTArcKind, "in" | "out"];
    if (kind === "equal") throw new Error(`The equal arc between ${place} and ${trans} has no colour-blind reading.`);
    const all = bindings.get(trans)!.map((t) => [...(byBinding.get(t)?.values() ?? [])]);
    if (kind === "reset" && all.some((ws) => ws.length < colours.get(place)!))
      throw new Error(`The reset arc between ${place} and ${trans} empties single colours only, which has no colour-blind reading.`);
    // An inhibitor arc of weight 0 has no effect; the others stop the transition at the smallest weight.
    const weights = kind === "inhibitor" ? all.flat().filter((w) => w > 0) : all.map((ws) => ws.reduce((sum, w) => sum + w, 0));
    if (!weights.length) continue;
    const used = weights.reduce((x, w) => (kind === "inhibitor" ? Math.min(x, w) : Math.max(x, w)));
    if (weights.some((w) => w !== used))
      notes.push(
        kind === "inhibitor"
          ? `The inhibitor arc between ${place} and ${trans} has different weights in different bindings; the smallest, ${used}, is used.`
          : `The ${kind} arc between ${place} and ${trans} moves different numbers of tokens in different bindings; the largest, ${used}, is used.`,
      );
    const p = out.places[placeOf.get(place)!].id;
    const t = transOf.get(trans)!;
    if (kind !== "normal") extended = true;
    out.arcs.push({ id: `cb${arcNo++}`, source: dir === "in" ? p : t, target: dir === "in" ? t : p, kind, inscription: String(used) });
  }
  if (extended) out.netClass = "xpt";
  return { net: out, notes };
}
