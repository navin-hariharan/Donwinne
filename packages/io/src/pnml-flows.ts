// The arcs of a net as other tools can understand them. The standard only has arcs that take and
// give tokens, and other tools do not agree on what several arcs between two nodes mean. So there is
// at most one arc in each direction here, and as far as possible it says what all of them say:
//
// - what a read arc asks for is taken and given back;
// - an equal arc is a read arc and an inhibitor arc of one token more;
// - a capacity is a place that holds the free room;
// - inhibitor and reset arcs stay what they are, because nothing else has their meaning.

import { Arc, CArc, CompiledNet, Place, envFor, evaluate, initialMarking } from "@pns/core";
import { Computed, PnmlStructure, Tokens, Unwritable } from "./pnml-structure";
import { Warn } from "./text-common";
import { XmlEl } from "./xml";

/** An arc for other tools. */
export interface Flow {
  /** Ids of nodes of the net (of a logical place, its first copy) or of a helper place. */
  source: string;
  target: string;
  kind: "normal" | "inhibitor" | "reset";
  /** How many tokens: of the colour of the term, in a coloured net. */
  weight: number;
  /** In a coloured net: the inscription, and the term for it if there is one. */
  text?: string;
  term?: XmlEl;
  /** The arc of the net that it stands for. Without one it only helps others. */
  arc?: Arc;
}

/** A place that holds the free room of a place with a capacity. */
export interface HelperPlace {
  id: string;
  of: Place;
  tokens: number;
}

interface Flows {
  flows: Flow[];
  helpers: HelperPlace[];
  /** In a coloured net: the variables that its arcs need besides those of the net, by transition. */
  computed?: Map<string, Computed>;
}

type Slots = Map<number, { inputs: CArc[]; outputs: CArc[] }>;

/** The arcs of a transition by the place they belong to. The copies of a logical place are one place. */
function bySlot(t: CompiledNet["transitions"][number]): Slots {
  const out: Slots = new Map();
  const at = ({ place }: CArc) => {
    let arcs = out.get(place.slot);
    if (!arcs) out.set(place.slot, (arcs = { inputs: [], outputs: [] }));
    return arcs;
  };
  for (const a of t.inputs) if (a.arc.kind !== "modifier") at(a).inputs.push(a);
  for (const a of t.outputs) at(a).outputs.push(a);
  return out;
}

const ofKind = (arcs: CArc[], ...kinds: Arc["kind"][]) => arcs.filter((a) => kinds.includes(a.arc.kind));
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);

/** The arcs of a net without colours, and the helper places for its capacities. */
export function plainFlows(cn: CompiledNet, fresh: (base: string) => string, warn: Warn): Flows {
  const flows: Flow[] = [];
  /** How many tokens each transition adds to each place. */
  const changes: Map<string, number>[] = cn.slotPlaces.map(() => new Map());
  /** Places for which that depends on the marking. */
  const unclear = new Set<number>();

  const weightOf = (a: CArc): number => {
    if (!a.expr) return 1;
    let w: unknown;
    try {
      w = evaluate(a.expr, envFor(cn, {}));
    } catch {
      unclear.add(a.place.slot);
      warn("Weights that depend on the marking are 1 for other tools.");
      return 1;
    }
    if (Number.isSafeInteger(w) && (w as number) >= 0) return w as number;
    unclear.add(a.place.slot);
    warn("Weights that are not whole numbers are 1 for other tools.");
    return 1;
  };

  for (const t of cn.transitions)
    for (const [slot, { inputs, outputs }] of bySlot(t)) {
      const place = cn.slotPlaces[slot][0].id;
      const weights = new Map(inputs.map((a) => [a, a.arc.kind === "reset" ? 0 : weightOf(a)]));
      const w = (...kinds: Arc["kind"][]) => ofKind(inputs, ...kinds).map((a) => weights.get(a)!);
      const taken = sum(w("normal"));
      const needed = [...w("read", "equal")].reduce((a, b) => Math.max(a, b), taken);
      const limit = [...w("inhibitor").filter((n) => n > 0), ...w("equal").map((n) => n + 1)].reduce((a, b) => Math.min(a, b), Infinity);
      const [reset] = ofKind(inputs, "reset");
      // Emptied afterwards, a place gets nothing back.
      const given = sum(outputs.map(weightOf)) + (reset ? 0 : needed - taken);

      const testing = needed > 0 ? ofKind(inputs, "normal", "read", "equal").filter((a) => weights.get(a)! > 0)[0] : undefined;
      if (needed > 0) flows.push({ source: place, target: t.id, kind: "normal", weight: needed, arc: testing?.arc });
      if (limit < Infinity) flows.push({ source: place, target: t.id, kind: "inhibitor", weight: limit, arc: ofKind(inputs, "inhibitor", "equal").find((a) => a !== testing && (a.arc.kind === "equal" || weights.get(a)! > 0))?.arc });
      if (reset) flows.push({ source: place, target: t.id, kind: "reset", weight: 1, arc: reset.arc });
      if (given > 0) flows.push({ source: t.id, target: place, kind: "normal", weight: given, arc: outputs[0]?.arc });
      if (reset) unclear.add(slot);
      changes[slot].set(t.id, given - needed);
    }

  const helpers: HelperPlace[] = [];
  const marking = initialMarking(cn);
  const placeOf = new Map(cn.net.places.map((p) => [p.id, p]));
  cn.slotPlaces.forEach((copies, slot) => {
    const capacity = copies.reduce((c, p) => Math.min(c, p.capacity ?? Infinity), Infinity);
    if (capacity === Infinity || copies[0].continuous || ![...changes[slot].values()].some((n) => n > 0)) return;
    if (unclear.has(slot) || cn.modulus) {
      warn(`The capacity of ${copies[0].name} is not known to other tools.`);
      return;
    }
    const of = placeOf.get(copies[0].id)!;
    const id = fresh(`${of.name}_free`);
    helpers.push({ id, of, tokens: Math.max(0, capacity - marking[slot].size) });
    for (const [t, n] of changes[slot]) if (n !== 0) flows.push({ source: n > 0 ? id : t, target: n > 0 ? t : id, kind: "normal", weight: Math.abs(n) });
  });
  return { flows, helpers };
}

/** The arcs of a coloured net. */
export function colouredFlows(cn: CompiledNet, structure: PnmlStructure, warn: Warn): Flows {
  const flows: Flow[] = [];
  const computed = new Map<string, Computed>();
  const names = new Map([...cn.net.places, ...cn.net.transitions].map((n) => [n.id, n.name]));
  const textOf = (a: CArc) => a.arc.inscription.trim() || (a.arc.kind === "reset" ? "" : "1");

  for (const t of cn.transitions) {
    const made: Computed = new Map();
    computed.set(t.id, made);
    for (const { inputs, outputs } of bySlot(t).values()) {
      const [place] = cn.slotPlaces[(inputs[0] ?? outputs[0]).place.slot];
      const set = place.colourSet!;
      const tokens = new Map<CArc, Tokens[] | undefined>();
      for (const a of [...inputs, ...outputs])
        try {
          tokens.set(a, structure.tokens(a, made));
        } catch (e) {
          if (!(e instanceof Unwritable)) throw e;
          tokens.set(a, undefined);
          warn(`The inscription of the arc from ${names.get(a.arc.source)} to ${names.get(a.arc.target)} uses ${e.message}. PNML has no term for that, so other tools may refuse the file: give them the unfolded net.`);
        }
      const moves = (a: CArc) => tokens.get(a) === undefined || tokens.get(a)!.length > 0;
      const add = (arcs: CArc[], from: string, to: string, carrier: CArc | undefined) => {
        if (!arcs.length) return;
        const parts = arcs.map((a) => tokens.get(a));
        flows.push({ source: from, target: to, kind: "normal", weight: 1, text: arcs.map(textOf).join(" ++ "), term: parts.includes(undefined) ? undefined : structure.sum(parts.flatMap((p) => p!), set), arc: carrier?.arc });
      };

      const [taken, given] = [ofKind(inputs, "normal"), outputs].map((arcs) => arcs.filter(moves));
      // An arc that only looks for tokens that another one takes, or looks for too, says nothing new.
      const looks: CArc[] = [];
      for (const a of ofKind(inputs, "read", "equal").filter(moves)) if (![...taken, ...looks].some((b) => textOf(b) === textOf(a))) looks.push(a);
      if (looks.length > 1 || (looks.length && taken.length)) warn(`Other tools add up the tokens that several arcs from ${place.name} to ${t.name} look for or take; here each arc is checked by itself.`);
      add([...taken, ...looks], place.id, t.id, taken[0] ?? looks[0]);
      add([...given, ...looks], t.id, place.id, given[0]);

      for (const a of ofKind(inputs, "inhibitor", "equal")) {
        const equal = a.arc.kind === "equal";
        const parts = tokens.get(a);
        let limits: Tokens[] = [];
        if (parts) limits = equal ? (parts.length ? structure.separate(parts, set).map((p) => ({ ...p, n: p.n + 1 })) : [structure.anyColour(set)]) : parts.some((p) => p.n > 1) ? structure.separate(parts, set) : parts;
        const carries = !equal || !moves(a);
        if (!parts) flows.push({ source: place.id, target: t.id, kind: "inhibitor", weight: 1, text: textOf(a), arc: carries ? a.arc : undefined });
        limits.forEach((p, i) => flows.push({ source: place.id, target: t.id, kind: "inhibitor", weight: p.n, text: textOf(a), term: structure.sum([p], set), arc: carries && i === 0 ? a.arc : undefined }));
      }
      for (const a of ofKind(inputs, "reset")) {
        const parts = a.expr ? tokens.get(a) : [structure.anyColour(set)];
        flows.push({ source: place.id, target: t.id, kind: "reset", weight: 1, text: textOf(a), term: parts && structure.sum(parts, set), arc: a.arc });
      }
    }
  }
  if (cn.net.places.some((p) => p.capacity)) warn("Capacities of places in coloured nets are not known to other tools.");
  return { flows, helpers: [], computed };
}
