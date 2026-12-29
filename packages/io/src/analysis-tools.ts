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
// written. Modifier arcs and rates do not change the reachable markings and are left out. Capacities
// become places that hold the free room: PROD has none, INA only obeys them under one of its firing
// rules ("<C>"), and the others may take them for a promise about the net and not for a rule.

import { Net } from "@pns/core";
import { PlainNet, plainNet, returned, withFreePlaces, withoutTime } from "./plain-net";
import { ExportError, Warn, requireArcKinds, requireClass } from "./text-common";

/** The net as an ordinary net, for one of these formats. */
function ordinary(net: Net, format: string, warn: Warn, reserved?: ReadonlySet<string>): PlainNet {
  requireClass(net, format);
  requireArcKinds(net, format, ["normal", "read", "modifier"]);
  withoutTime(net, format, warn);
  return plainNet(net, { reserved });
}

const limit = (capacity: number, none: string) => (capacity === Infinity ? none : String(capacity));

// ---------------------------------------------------------------------------------------------
// INA

/** INA names are at most 16 characters. */
function inaNames(names: string[]): string[] {
  const used = new Set<string>();
  const next = new Map<string, number>();
  return names.map((name) => {
    const start = name.slice(0, 16);
    let s = start;
    for (let i = next.get(start) ?? 2; used.has(s); i++) {
      s = `${name.slice(0, 16 - String(i).length - 1)}_${i}`;
      next.set(start, i + 1);
    }
    used.add(s);
    return s;
  });
}

/**
 * INA .pnt file: the net structure (each place with its marking, its input transitions and its
 * output transitions, "t" or "t: w" for weight w), then the place data (name, capacity, time) and the
 * transition data (name, priority, time), each section ended by "@". Places are numbered from 0,
 * transitions from 1, as in the manual's example.
 */
export function exportIna(net: Net, warn: Warn = () => {}): string {
  const { places, transitions } = withFreePlaces(ordinary(net, "INA", warn));
  const lists = new Map(places.map((p) => [p.name, { pre: [] as string[], post: [] as string[] }]));
  const item = (t: number, w: number) => (w > 1 ? `${t}: ${w}` : `${t}`);
  transitions.forEach((t, i) => {
    for (const [p, w] of returned(t)) lists.get(p)!.pre.push(item(i + 1, w));
    for (const [p, w] of t.need) lists.get(p)!.post.push(item(i + 1, w));
  });
  const [netName] = inaNames([net.name.replace(/[^A-Za-z0-9_]/g, "_") || "net"]);
  const lines = [`P   M   PRE,POST  NETZ 0:${netName}`];
  places.forEach((p, i) => {
    const { pre, post } = lists.get(p.name)!;
    lines.push(`${String(i).padStart(3)} ${p.marking}     ${pre.join(" ")}, ${post.join(" ")}`.trimEnd());
  });
  lines.push("@", "place nr.             name capacity time");
  const placeNames = inaNames(places.map((p) => p.name));
  places.forEach((p, i) => lines.push(`${String(i).padStart(8)}: ${placeNames[i].padEnd(16)}      ${limit(p.capacity, "oo").padStart(3)}    0`));
  lines.push("@", "trans nr.             name priority time");
  inaNames(transitions.map((t) => t.name)).forEach((name, i) => lines.push(`${String(i + 1).padStart(8)}: ${name.padEnd(16)}        0    0`));
  lines.push("@");
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------------------------
// PROD

/** Words of PROD's net language, and of C, into which PROD translates a net. */
const PROD_WORDS: ReadonlySet<string> = new Set([
  "in", "out", "lo", "hi", "mk", "gate", "comp", "prob", "delay", "bag", "empty", "xs", "place", "trans", "endtr", "enum", "define", "tester", "verify", "critical", "nofair", "strongfair", "weakfair",
  "auto", "break", "case", "char", "const", "continue", "default", "do", "double", "else", "extern", "float", "for", "goto", "if", "inline", "int", "long", "register", "restrict", "return", "short", "signed",
  "sizeof", "static", "struct", "switch", "typedef", "union", "unsigned", "void", "volatile", "while", "main",
]);

/** The tokens that go in and out of a transition, as PROD and Maria both write them. */
function inAndOut(t: PlainNet["transitions"][number], tokens: (place: string, n: number) => string): string[] {
  return ([["in", t.need], ["out", returned(t)]] as const).flatMap(([label, m]) => (m.size ? [`${label} {`, ...[...m].map(([p, n]) => `    ${tokens(p, n)};`), "}"] : []));
}

/**
 * PROD net description, as Snoopy writes it: every place has the one-colour domain <.1.>, a marking
 * mk(n<.1.>), and every arc n <.d.> (the variable d binds the colour 1).
 */
export function exportProd(net: Net, warn: Warn = () => {}): string {
  const { places, transitions } = withFreePlaces(ordinary(net, "PROD", warn, PROD_WORDS));
  const lines = places.map((p) => `#place ${p.name}    lo(<.1.>) hi(<.1.>)${p.marking > 0 ? ` mk(${p.marking}<.1.>)` : ""}`);
  lines.push("");
  for (const t of transitions) lines.push(`#trans ${t.name}`, ...inAndOut(t, (p, n) => `${p}: ${n} <.d.>`), "#endtr");
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------------------------
// Maria

/**
 * Maria net description: the black token is the empty structure, `typedef struct {} t;` with the
 * constant `t t = <t;` (its smallest and only value). A place is `place "p" t: n#t;`, with a capacity
 * constraint `(0..c)` when it has one; a transition lists the tokens it takes and gives.
 */
export function exportMaria(net: Net, warn: Warn = () => {}): string {
  const { places, transitions } = withFreePlaces(ordinary(net, "Maria", warn));
  const lines = ["typedef struct {} t;", "t t = <t;", ""];
  for (const p of places) lines.push(`place "${p.name}"${p.capacity === Infinity ? "" : ` (0..${p.capacity})`} t${p.marking > 0 ? `: ${p.marking}#t` : ""};`);
  lines.push("");
  for (const t of transitions) lines.push(`trans "${t.name}"`, ...inAndOut(t, (p, n) => `place "${p}": ${n}#t`), ";");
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
export function exportPep(net: Net, warn: Warn = () => {}): string {
  return writePep(withFreePlaces(ordinary(net, "PEP", warn)));
}

/** The PEP low-level net for the Model-Checking Kit, which works on 1-safe nets. */
export function exportMcKit(net: Net, warn: Warn = () => {}): string {
  const n = ordinary(net, "MC-Kit", warn);
  // In a 1-safe net no place comes near a higher capacity.
  const safe = withFreePlaces({ ...n, places: n.places.map((p) => (p.capacity > 1 ? { ...p, capacity: Infinity } : p)) });
  const marked = safe.places.find((p) => p.marking > 1);
  if (marked) throw new ExportError(`MC-Kit works on 1-safe nets, but "${marked.name}" starts with ${marked.marking} tokens.`);
  for (const t of safe.transitions)
    for (const m of [t.need, returned(t)])
      for (const [p, w] of m) if (w > 1) throw new ExportError(`MC-Kit works on 1-safe nets, but "${t.name}" moves ${w} tokens at once on "${p}".`);
  return writePep(safe);
}

function writePep({ places, transitions }: PlainNet): string {
  const number = new Map(places.map((p, i) => [p.name, i + 1]));
  // Positions are plain numbers, so the drawing is moved to where none is negative.
  const nodes = [...places, ...transitions.map((t) => ({ x: Math.round(t.transition.x), y: Math.round(t.transition.y) }))];
  const [left, top] = nodes.reduce(([x, y], n) => [Math.min(x, n.x), Math.min(y, n.y)], [0, 0]);
  const at = (n: { x: number; y: number }) => `${n.x - left}@${n.y - top}`;
  const weight = (n: number) => (n > 1 ? `w${n}` : "");
  const lines = ["PEP", "PTNet", "FORMAT_N", "PL"];
  places.forEach((p, i) => lines.push(`${i + 1}"${p.name}"${at(p)}${p.marking > 0 ? `M${p.marking}m${p.marking}` : ""}k${limit(p.capacity, "-1")}`));
  lines.push("TR");
  transitions.forEach((t, i) => lines.push(`${i + 1}"${t.name}"${at(nodes[places.length + i])}`));
  lines.push("TP");
  transitions.forEach((t, i) => {
    for (const [p, n] of returned(t)) lines.push(`${i + 1}<${number.get(p)}${weight(n)}`);
  });
  lines.push("PT");
  transitions.forEach((t, i) => {
    for (const [p, n] of t.need) lines.push(`${number.get(p)}>${i + 1}${weight(n)}`);
  });
  return lines.join("\n") + "\n";
}
