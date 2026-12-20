// Exports for classic Petri net analysis tools, written as Snoopy writes them (sp_core/export:
// SP_ExportINA, SP_ExportProd, SP_ExportMaria and SP_ExportLLPEP), checked against each tool's
// published syntax:
//
//   INA   (.pnt)     the Integrated Net Analyzer's net file (INA manual, sec. 2.3.4 "File formats")
//   PROD  (.net)     the PROD reachability analyser's net description (#place / #trans ... #endtr)
//   Maria (.pn)      the Maria reachability analyser's net description language (Maria manual, ch. 1)
//   PEP   (.ll_net)  the PEP tool's low-level net format (PEP / PTNet / FORMAT_N, blocks PL TR TP PT)
//   MC-Kit (.ll_net) the Model-Checking Kit reads PEP low-level nets ("pep" input); the Kit works on
//                    1-safe nets, so this export also checks the initial marking and arc weights
//
// All five describe ordinary place/transition nets. Read arcs are written as a consume/produce pair
// (the same interleaving behaviour, as in the LoLA export); inhibitor, reset and equal arcs cannot be
// written. Modifier arcs and rates do not change the reachable markings and are left out.

import { Net } from "@pns/core";
import { ExportError, Names, arcsOf, assignNames, evalCount, ordinaryArcs, requireArcKinds, requireClass } from "./text-common";

/** Classes whose token game is that of an ordinary net (rates, delays and notes aside). */
const ORDINARY = ["pt", "xpt", "timed", "stochastic", "music"] as const;

interface OrdinaryNet {
  names: Names;
  /** Places in order: exported identifier, initial marking, capacity. */
  places: { id: string; marking: number; capacity?: number; x: number; y: number }[];
  /** Transitions in order: exported identifier, consumed and produced tokens per place identifier. */
  transitions: { id: string; consume: Map<string, number>; produce: Map<string, number>; x: number; y: number }[];
}

function ordinary(net: Net, format: string): OrdinaryNet {
  requireClass(net, format, [...ORDINARY]);
  requireArcKinds(net, format, ["normal", "read", "modifier"]);
  const names = assignNames(net);
  const arcs = arcsOf(net, names);
  return {
    names,
    places: names.places.map((p) => ({
      id: names.place.get(p.id)!,
      marking: evalCount(net, p.marking, `The marking of "${p.name}"`),
      capacity: p.capacity,
      x: Math.round(p.x),
      y: Math.round(p.y),
    })),
    transitions: names.transitions.map((t) => ({ id: names.transition.get(t.id)!, ...ordinaryArcs(net, names, t, arcs), x: Math.round(t.x), y: Math.round(t.y) })),
  };
}

// ---------------------------------------------------------------------------------------------
// INA

/** INA names are at most 16 characters. */
function inaNames(ids: string[]): Map<string, string> {
  const used = new Set<string>();
  const out = new Map<string, string>();
  for (const id of ids) {
    let s = id.slice(0, 16);
    for (let i = 2; used.has(s); i++) s = `${id.slice(0, 16 - String(i).length - 1)}_${i}`;
    used.add(s);
    out.set(id, s);
  }
  return out;
}

/**
 * INA .pnt file: the net structure (each place with its marking, its input transitions and its
 * output transitions, "t" or "t: w" for weight w), then the place data (name, capacity, time) and the
 * transition data (name, priority, time), each section ended by "@". Places are numbered from 0,
 * transitions from 1, as in the manual's example.
 */
export function exportIna(net: Net): string {
  const n = ordinary(net, "INA");
  const placeNr = new Map(n.places.map((p, i) => [p.id, i]));
  const pre = new Map<string, string[]>(); // place -> input transitions
  const post = new Map<string, string[]>(); // place -> output transitions
  const item = (t: number, w: number) => (w > 1 ? `${t}: ${w}` : `${t}`);
  n.transitions.forEach((t, i) => {
    for (const [p, w] of t.produce) pre.set(p, [...(pre.get(p) ?? []), item(i + 1, w)]);
    for (const [p, w] of t.consume) post.set(p, [...(post.get(p) ?? []), item(i + 1, w)]);
  });
  const pNames = inaNames(n.places.map((p) => p.id));
  const tNames = inaNames(n.transitions.map((t) => t.id));
  const netName = (inaNames([net.name.replace(/[^A-Za-z0-9_]/g, "_") || "net"]).values().next().value as string) || "net";
  const lines = [`P   M   PRE,POST  NETZ 0:${netName}`];
  for (const p of n.places) {
    const i = placeNr.get(p.id)!;
    lines.push(`${String(i).padStart(3)} ${p.marking}     ${(pre.get(p.id) ?? []).join(" ")}, ${(post.get(p.id) ?? []).join(" ")}`.replace(/\s+$/, ""));
  }
  lines.push("@");
  lines.push("place nr.             name capacity time");
  n.places.forEach((p, i) => {
    const cap = p.capacity === undefined ? "oo" : String(p.capacity);
    lines.push(`${String(i).padStart(8)}: ${pNames.get(p.id)!.padEnd(16)}      ${cap.padStart(3)}    0`);
  });
  lines.push("@");
  lines.push("trans nr.             name priority time");
  n.transitions.forEach((t, i) => {
    lines.push(`${String(i + 1).padStart(8)}: ${tNames.get(t.id)!.padEnd(16)}        0    0`);
  });
  lines.push("@");
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------------------------
// PROD

/**
 * PROD net description, as Snoopy writes it: every place has the one-colour domain <.1.>, a marking
 * mk(n<.1.>), and every arc n <.d.> (the variable d binds the colour 1).
 */
export function exportProd(net: Net): string {
  const n = ordinary(net, "PROD");
  const capped = n.places.find((p) => p.capacity !== undefined);
  if (capped) throw new ExportError(`PROD has no place capacities ("${capped.id}" has one). Remove the capacity, or export as INA, Maria, PEP or LoLA.`);
  const lines: string[] = [];
  for (const p of n.places) lines.push(`#place ${p.id}    lo(<.1.>) hi(<.1.>)${p.marking > 0 ? ` mk(${p.marking}<.1.>)` : ""}`);
  lines.push("");
  for (const t of n.transitions) {
    lines.push(`#trans ${t.id}`);
    for (const [label, m] of [["in", t.consume], ["out", t.produce]] as const) {
      if (!m.size) continue;
      lines.push(`${label} {`);
      for (const [p, w] of m) lines.push(`    ${p}: ${w} <.d.>;`);
      lines.push("}");
    }
    lines.push("#endtr");
  }
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------------------------
// Maria

/**
 * Maria net description: the black token is the empty structure, `typedef struct {} t;` with the
 * constant `t t = <t;` (its smallest and only value). A place is `place "p" t: n#t;`, with a capacity
 * constraint `(0..c)` when it has one; a transition lists the tokens it takes and gives.
 */
export function exportMaria(net: Net): string {
  const n = ordinary(net, "Maria");
  const lines = ["typedef struct {} t;", "t t = <t;", ""];
  for (const p of n.places) {
    const cap = p.capacity === undefined ? "" : ` (0..${p.capacity})`;
    lines.push(`place "${p.id}"${cap} t${p.marking > 0 ? `: ${p.marking}#t` : ""};`);
  }
  lines.push("");
  for (const t of n.transitions) {
    lines.push(`trans "${t.id}"`);
    for (const [label, m] of [["in", t.consume], ["out", t.produce]] as const) {
      if (!m.size) continue;
      lines.push(`${label} {`);
      for (const [p, w] of m) lines.push(`    place "${p}": ${w}#t;`);
      lines.push("}");
    }
    lines.push(";");
  }
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------------------------
// PEP low-level net (and MC-Kit)

/**
 * PEP low-level net: header lines PEP / PTNet / FORMAT_N, then the blocks PL (places: number, "name",
 * position x@y, M initial marking, k capacity with -1 for none), TR (transitions), TP (arcs from a
 * transition to a place, t<p) and PT (arcs from a place to a transition, p>t), with w for weights
 * above 1. Places and transitions are numbered from 1. "%" starts a comment.
 */
export function exportPep(net: Net): string {
  return writePep(ordinary(net, "PEP"));
}

/** The PEP low-level net for the Model-Checking Kit, which works on 1-safe nets. */
export function exportMcKit(net: Net): string {
  const n = ordinary(net, "MC-Kit");
  const marked = n.places.find((p) => p.marking > 1);
  if (marked) throw new ExportError(`MC-Kit works on 1-safe nets, but "${marked.id}" starts with ${marked.marking} tokens.`);
  for (const t of n.transitions)
    for (const m of [t.consume, t.produce])
      for (const [p, w] of m) if (w > 1) throw new ExportError(`MC-Kit works on 1-safe nets, but "${t.id}" moves ${w} tokens at once on "${p}".`);
  return writePep(n);
}

function writePep(n: OrdinaryNet): string {
  const pNr = new Map(n.places.map((p, i) => [p.id, i + 1]));
  const lines = ["PEP", "PTNet", "FORMAT_N", "PL"];
  n.places.forEach((p, i) => {
    lines.push(`${i + 1}"${p.id}"${p.x}@${p.y}${p.marking > 0 ? `M${p.marking}m${p.marking}` : ""}k${p.capacity ?? -1}`);
  });
  lines.push("TR");
  n.transitions.forEach((t, i) => lines.push(`${i + 1}"${t.id}"${t.x}@${t.y}`));
  const w = (x: number) => (x > 1 ? `w${x}` : "");
  lines.push("TP");
  n.transitions.forEach((t, i) => {
    for (const [p, x] of t.produce) lines.push(`${i + 1}<${pNr.get(p)}${w(x)}`);
  });
  lines.push("PT");
  n.transitions.forEach((t, i) => {
    for (const [p, x] of t.consume) lines.push(`${pNr.get(p)}>${i + 1}${w(x)}`);
  });
  return lines.join("\n") + "\n";
}
