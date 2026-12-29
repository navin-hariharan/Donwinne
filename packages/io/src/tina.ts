// TINA .net format (https://projects.laas.fr/tina/manuals/formats.html):
//
//   net name
//   tr t1 [0,w[ p1*2 p3?1 p4?-1 -> p2
//   pl p1 (3)
//
// Inputs of a transition (from the format's grammar): p*n ordinary, p?n test (our read arc), p?-n
// inhibitor, p!n and p!-n stopwatch arcs (no counterpart here). The intervals of timed nets become
// TINA's ("w[" for infinity). Their bounds are whole numbers, so other times change the unit of time.
//
// An equal arc (enabled iff M(p) = n) is a test arc p?n and an inhibitor arc p?-(n+1). The grammar
// allows a place in several inputs, but the manual does not say what that means, so there is at most
// one of each kind. A capacity, which TINA does not have, becomes a place that holds the free room.
// Reset arcs have no counterpart and are refused; modifier arcs do not change the behaviour and are
// left out.

import { Net, isInfinite } from "@pns/core";
import { plainNet, withFreePlaces, withoutTime } from "./plain-net";
import { ExportError, Warn, evalNumber, requireArcKinds, requireClass } from "./text-common";

function name(s: string): string {
  return /^[A-Za-z_][A-Za-z0-9_']*$/.test(s) ? s : `{${s.replace(/[{}\\]/g, (c) => "\\" + c)}}`;
}

/** The firing intervals by transition id, with the upper end Infinity if there is none. */
function intervalsOf(net: Net): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  if (net.netClass !== "timed") return out;
  const constants = new Set(net.declarations.constants.map((c) => c.name));
  for (const t of net.transitions) {
    if (t.coarse || !t.interval) continue;
    const [lo, hi] = t.interval;
    const from = evalNumber(net, lo, `The earliest firing time of "${t.name}"`);
    if (from < 0) throw new ExportError(`The earliest firing time of "${t.name}" is negative.`);
    const to = isInfinite(hi, constants) ? Infinity : evalNumber(net, hi, `The latest firing time of "${t.name}"`);
    if (to < from) throw new ExportError(`The firing interval of "${t.name}" ends before it starts.`);
    out.set(t.id, [from, to]);
  }
  return out;
}

/** The least number that makes all of these times whole when they are multiplied by it. */
function wholeFactor(times: number[]): number {
  let factor = 1;
  // Six digits after the point are more than any model needs, and keep the numbers small.
  while (factor < 1e6 && times.some((x) => !isWhole(x * factor))) factor *= 10;
  if (times.some((x) => !isWhole(x * factor))) throw new ExportError("TINA only knows whole numbers as times, and the firing intervals of this net have more than six digits after the point.");
  const divisor = times.map((x) => Math.round(x * factor)).reduce(gcd, factor);
  return factor / divisor;
}

const isWhole = (x: number) => Math.abs(x - Math.round(x)) <= 1e-9 * Math.max(1, Math.abs(x));

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

export function exportTina(net: Net, warn: Warn = () => {}): string {
  requireClass(net, "TINA");
  requireArcKinds(net, "TINA", ["normal", "read", "inhibitor", "equal", "modifier"]);
  if (net.netClass !== "timed") withoutTime(net, "TINA", warn);
  const intervals = intervalsOf(net);
  const factor = wholeFactor([...intervals.values()].flat().filter((x) => x !== Infinity));
  if (factor !== 1) warn(`TINA only knows whole numbers as times, so all times in the file were multiplied by ${factor}.`);
  const { places, transitions } = withFreePlaces(plainNet(net));
  const lines: string[] = [`net ${name(net.name.trim() || "net")}`];
  const weighted = (p: string, n: number) => (n === 1 ? name(p) : `${name(p)}*${n}`);
  for (const t of transitions) {
    const [from, to] = intervals.get(t.transition.id) ?? [0, Infinity];
    const interval = to === Infinity ? (from === 0 ? "" : ` [${Math.round(from * factor)},w[`) : ` [${Math.round(from * factor)},${Math.round(to * factor)}]`;
    const inputs = [...new Set([...t.need.keys(), ...t.below.keys()])].flatMap((p) => {
      const [take, need, below] = [t.take.get(p) ?? 0, t.need.get(p) ?? 0, t.below.get(p)];
      return [...(take > 0 ? [weighted(p, take)] : []), ...(need > take ? [`${name(p)}?${need}`] : []), ...(below !== undefined ? [`${name(p)}?-${below}`] : [])];
    });
    const outputs = [...t.give].map(([p, n]) => weighted(p, n));
    lines.push(`tr ${name(t.name)}${interval} ${inputs.join(" ")} -> ${outputs.join(" ")}`.replace(/ {2,}/g, " ").trimEnd());
  }
  for (const p of places) lines.push(`pl ${name(p.name)}${p.marking ? ` (${p.marking})` : ""}`);
  return lines.join("\n") + "\n";
}
