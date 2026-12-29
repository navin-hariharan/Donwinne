// LoLA 2 net format (https://theo.informatik.uni-rostock.de/theo-forschung/tools/lola/):
//
//   PLACE p1, p2;
//   MARKING p1 : 1;
//   TRANSITION t1
//     CONSUME p1 : 1;
//     PRODUCE p2 : 1;
//
// LoLA has only arcs that take and give tokens. Read arcs are written as such a pair, which has the
// same interleaving behaviour; inhibitor, reset and equal arcs cannot be written, and modifier arcs
// (stochastic nets) do not change the behaviour and are left out. "SAFE 5: p" is no capacity: it only
// tells LoLA how much memory a place needs. So a capacity becomes a place that holds the free room.

import { Net } from "@pns/core";
import { plainNet, returned, withFreePlaces, withoutTime } from "./plain-net";
import { Warn, requireArcKinds, requireClass } from "./text-common";

/** Words of LoLA's net and formula languages, in version 1 (which also has high-level nets) and 2. */
const WORDS: ReadonlySet<string> = new Set([
  "PLACE", "MARKING", "TRANSITION", "CONSUME", "PRODUCE", "SAFE", "STRONG", "WEAK", "FAIR", "TRUE", "FALSE", "AND", "OR", "NOT",
  "XOR", "ALLPATH", "EXPATH", "ALWAYS", "EVENTUALLY", "UNTIL", "RELEASE", "NEXTSTATE", "NEXTSTEP", "FIREABLE", "DEADLOCK", "INITIAL",
  "REACHABLE", "INVARIANT", "IMPOSSIBLE", "MAX", "MIN", "A", "E", "F", "G", "U", "X", "R", "AG", "AF", "AX", "EF", "EG", "EX", "GF", "FG",
  "GUARD", "VAR", "FUNCTION", "BEGIN", "END", "WHILE", "DO", "REPEAT", "SWITCH", "MOD", "EXISTS", "ALL", "FORMULA", "ANALYSE",
]);

export function exportLola(net: Net, warn: Warn = () => {}): string {
  requireClass(net, "LoLA");
  requireArcKinds(net, "LoLA", ["normal", "read", "modifier"]);
  withoutTime(net, "LoLA", warn);
  const { places, transitions } = withFreePlaces(plainNet(net, { reserved: WORDS }));
  const lines: string[] = [`{ ${net.name.replace(/[{}]/g, "")} }`];
  const groups = new Map<number, string[]>([[Infinity, []]]);
  for (const p of places) {
    const group = groups.get(p.capacity);
    if (group) group.push(p.name);
    else groups.set(p.capacity, [p.name]);
  }
  const declared = [...groups].filter(([, ps]) => ps.length).map(([most, ps]) => `${most === Infinity ? "" : `SAFE ${most}: `}${ps.join(", ")}`);
  lines.push(`PLACE ${declared.join("; ")};`);
  const list = (m: Iterable<[string, number]>) => [...m].filter(([, n]) => n > 0).map(([p, n]) => `${p} : ${n}`).join(", ");
  lines.push(`MARKING ${list(places.map((p) => [p.name, p.marking]))};`);
  for (const t of transitions) lines.push(`TRANSITION ${t.name}`, `  CONSUME ${list(t.need)};`, `  PRODUCE ${list(returned(t))};`);
  return lines.join("\n") + "\n";
}
