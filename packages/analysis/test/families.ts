// Scalable P/T net families whose state counts are known in closed form, for the large state-space
// tests (scale.test.ts) and benchmarks (bench/statespace.bench.ts).
import { Net, emptyNet } from "@pns/core";

function build(name: string, places: [string, number][], transitions: [string, [string, number][], [string, number][]][]): Net {
  const net = emptyNet("pt", name);
  net.places = places.map(([p, m]) => ({ id: p, name: p, x: 0, y: 0, marking: m ? String(m) : "" }));
  net.transitions = transitions.map(([t]) => ({ id: t, name: t, x: 0, y: 0 }));
  let i = 0;
  for (const [t, ins, outs] of transitions) {
    for (const [p, w] of ins) net.arcs.push({ id: `a${i++}`, source: p, target: t, kind: "normal", inscription: String(w) });
    for (const [p, w] of outs) net.arcs.push({ id: `a${i++}`, source: t, target: p, kind: "normal", inscription: String(w) });
  }
  return net;
}

/** n independent two-state components (on/off): 2^n states, no deadlock. */
export function toggles(n: number): Net {
  const places: [string, number][] = [];
  const ts: [string, [string, number][], [string, number][]][] = [];
  for (let i = 0; i < n; i++) {
    places.push([`off${i}`, 1], [`on${i}`, 0]);
    ts.push([`up${i}`, [[`off${i}`, 1]], [[`on${i}`, 1]]], [`down${i}`, [[`on${i}`, 1]], [[`off${i}`, 1]]]);
  }
  return build(`toggles(${n})`, places, ts);
}

/** n independent one-shot components p → q: 2^n states, exactly one deadlock (all fired). */
export function oneShots(n: number): Net {
  const places: [string, number][] = [];
  const ts: [string, [string, number][], [string, number][]][] = [];
  for (let i = 0; i < n; i++) {
    places.push([`p${i}`, 1], [`q${i}`, 0]);
    ts.push([`t${i}`, [[`p${i}`, 1]], [[`q${i}`, 1]]]);
  }
  return build(`oneShots(${n})`, places, ts);
}

/** k tokens moving round a ring of n places: C(n + k − 1, k) states. */
export function ring(n: number, k: number): Net {
  const places: [string, number][] = Array.from({ length: n }, (_, i) => [`r${i}`, i === 0 ? k : 0]);
  const ts: [string, [string, number][], [string, number][]][] = Array.from({ length: n }, (_, i) => [`m${i}`, [[`r${i}`, 1]], [[`r${(i + 1) % n}`, 1]]]);
  return build(`ring(${n},${k})`, places, ts);
}

/**
 * n dining philosophers who take both forks at once: the reachable markings are the independent
 * sets of the cycle C_n (no two neighbours eat), counted by the Lucas number L_n.
 */
export function philosophers(n: number): Net {
  const places: [string, number][] = [];
  const ts: [string, [string, number][], [string, number][]][] = [];
  for (let i = 0; i < n; i++) places.push([`think${i}`, 1], [`eat${i}`, 0], [`fork${i}`, 1]);
  for (let i = 0; i < n; i++) {
    const l = `fork${i}`;
    const r = `fork${(i + 1) % n}`;
    ts.push([`take${i}`, [[`think${i}`, 1], [l, 1], [r, 1]], [[`eat${i}`, 1]]], [`put${i}`, [[`eat${i}`, 1]], [[`think${i}`, 1], [l, 1], [r, 1]]]);
  }
  return build(`philosophers(${n})`, places, ts);
}

export function binomial(n: number, k: number): number {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

export function lucas(n: number): number {
  let a = 2;
  let b = 1;
  for (let i = 0; i < n; i++) [a, b] = [b, a + b];
  return a;
}
