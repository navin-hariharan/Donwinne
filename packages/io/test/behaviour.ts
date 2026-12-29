// Shared by the semantic round-trip tests: the behaviour of a net as a labelled transition system,
// random conservative nets, and plain nets read back from export-only formats.
import { ArcKind, Net, NetClass, compile, emptyNet, enabledBindings, fire, initialMarking, showBinding, showTokens } from "@pns/core";

// ---- the behaviour of a net ------------------------------------------------------------------

/** All reachable markings and firings, by name. Markings list non-empty places in name order. */
export function lts(net: Net, maxStates = 4000): { states: string[]; edges: string[] } {
  const cn = compile(net);
  const errors = cn.problems.filter((p) => p.severity === "error");
  if (errors.length) throw new Error(errors.map((e) => e.message).join("; "));
  const slots = new Map<number, string>();
  for (const p of cn.places) if (!slots.has(p.slot)) slots.set(p.slot, p.name);
  const order = [...slots].sort((a, b) => a[1].localeCompare(b[1]));
  const key = (M: ReturnType<typeof initialMarking>) =>
    order
      .map(([s, n]) => [n, showTokens(cn, M[s])] as const)
      .filter(([, t]) => t && t !== "0")
      .map(([n, t]) => `${n}=${t}`)
      .join(",");
  const M0 = initialMarking(cn);
  const seen = new Map([[key(M0), M0]]);
  const queue = [M0];
  const edges: string[] = [];
  while (queue.length) {
    const M = queue.shift()!;
    const k = key(M);
    for (const t of cn.transitions) {
      const r = enabledBindings(cn, t.index, M);
      for (const b of r.bindings) {
        const M2 = fire(cn, t.index, b, M);
        const k2 = key(M2);
        if (!seen.has(k2)) {
          if (seen.size >= maxStates) throw new Error(`more than ${maxStates} states`);
          seen.set(k2, M2);
          queue.push(M2);
        }
        const label = Object.keys(b).length ? `${t.name}${showBinding(b)}` : t.name;
        edges.push(`${k} -${label}-> ${k2}`);
      }
    }
  }
  return { states: [...seen.keys()].sort(), edges: edges.sort() };
}

// ---- nets ------------------------------------------------------------------------------------------

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random conservative net p1..pn, t1..tm, optionally with read/inhibitor/reset/equal arcs. */
export function randomNet(seed: number, netClass: NetClass, extraKinds: ArcKind[] = []): Net {
  const r = rng(seed);
  const n = 3 + Math.floor(r() * 4);
  const m = 2 + Math.floor(r() * 4);
  const net = emptyNet(netClass, `net${seed}`);
  net.places = Array.from({ length: n }, (_, i) => ({ id: `P${i}`, name: `p${i + 1}`, x: 0, y: 0, marking: r() < 0.5 ? String(1 + Math.floor(r() * 3)) : "" }));
  net.transitions = Array.from({ length: m }, (_, i) => ({ id: `T${i}`, name: `t${i + 1}`, x: 0, y: 0, ...(netClass === "stochastic" ? { rate: `MassAction(${1 + i})` } : {}) }));
  const pick = () => net.places[Math.floor(r() * n)].id;
  let arc = 0;
  for (const t of net.transitions) {
    // Take w tokens from one or two places and put w back, spread over one or two places.
    const w = 1 + Math.floor(r() * 2);
    const ins = r() < 0.5 ? [[pick(), w]] : [[pick(), 1], [pick(), w]];
    const total = ins.reduce((s, [, k]) => s + (k as number), 0);
    const a = Math.floor(r() * total);
    const outs = a > 0 && r() < 0.5 ? [[pick(), a], [pick(), total - a]] : [[pick(), total]];
    const merge = (xs: (string | number)[][]) => {
      const mm = new Map<string, number>();
      for (const [p, k] of xs) mm.set(p as string, (mm.get(p as string) ?? 0) + (k as number));
      return mm;
    };
    for (const [p, k] of merge(ins)) net.arcs.push({ id: `a${arc++}`, source: p, target: t.id, kind: "normal", inscription: String(k) });
    for (const [p, k] of merge(outs)) net.arcs.push({ id: `a${arc++}`, source: t.id, target: p, kind: "normal", inscription: String(k) });
    for (const kind of extraKinds) {
      if (r() < 0.4) continue;
      const p = pick();
      if (net.arcs.some((x) => x.source === p && x.target === t.id && x.kind === kind)) continue;
      net.arcs.push({ id: `a${arc++}`, source: p, target: t.id, kind, inscription: kind === "reset" ? "" : String(1 + Math.floor(r() * 2)) });
    }
  }
  return net;
}

export type Arc = { place: string; w: number; kind: ArcKind };
export interface Plain {
  /** `safe`: what the file says that the place never holds more than. It is a promise and stops nothing. */
  places: Map<string, { m: number; cap?: number; safe?: number }>;
  transitions: Map<string, { ins: Arc[]; outs: Arc[] }>;
}

/** A Plain net as a Net, so its transition system is computed the same way. */
export function fromPlain(p: Plain, netClass: NetClass = "xpt"): Net {
  const net = emptyNet(netClass, "read back");
  net.places = [...p.places].map(([name, v]) => ({ id: `p:${name}`, name, x: 0, y: 0, marking: v.m ? String(v.m) : "", ...(v.cap !== undefined ? { capacity: v.cap } : {}) }));
  net.transitions = [...p.transitions.keys()].map((name) => ({ id: `t:${name}`, name, x: 0, y: 0 }));
  let i = 0;
  for (const [t, { ins, outs }] of p.transitions) {
    for (const a of ins) net.arcs.push({ id: `a${i++}`, source: `p:${a.place}`, target: `t:${t}`, kind: a.kind, inscription: a.kind === "reset" ? "" : String(a.w) });
    for (const a of outs) net.arcs.push({ id: `a${i++}`, source: `t:${t}`, target: `p:${a.place}`, kind: "normal", inscription: String(a.w) });
  }
  return net;
}

/** A state graph without the places that hold the free room of others, which exports add for capacities. */
export function withoutFreePlaces({ states, edges }: { states: string[]; edges: string[] }): { states: string[]; edges: string[] } {
  const hide = (s: string) =>
    s
      .split(",")
      .filter((x) => !/^\w+_free=/.test(x))
      .join(",");
  const edge = (e: string) => {
    const [, from, label, to] = /^(.*) -(\w+)-> (.*)$/.exec(e)!;
    return `${hide(from)} -${label}-> ${hide(to)}`;
  };
  return { states: states.map(hide).sort(), edges: edges.map(edge).sort() };
}
