// Interoperability with Snoopy, checked on the real Snoopy files in ./samples (written by Snoopy
// 1.22 and 2.0; see samples/README.md for their source and licence) and the hand-written P/T file.
//
// 1. File structure: what Donwinne writes back has the same net class, the same node and edge
//    classes in the same order with the same counts, and every attribute Snoopy wrote (except the
//    purely informational "Node Type" and the unsupported "Reversible" flag, which is always 0
//    in these files), so Snoopy reads it as it reads its own file.
// 2. Values: names, markings, multiplicities and rate functions come back as the same text.
// 3. Fixed point: exporting the re-imported net gives the same file again.
// 4. Behaviour: the imported net and its re-import simulate identically, and the models behave
//    as the published models must (conservation laws and closed-form or independently integrated
//    reference solutions).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DOMParser } from "@xmldom/xmldom";
import { Net } from "@pns/core";
import { exportSnoopy, importSnoopy } from "@pns/io";
import { Trace, simulate } from "@pns/sim";

const parser = new DOMParser({ onError: () => {} });
const DIR = `${__dirname}/samples`;
const REAL = ["fig2_single-reaction.hpn", "fig3_sir.cpn", "fig4a_syn-reaction.hpn", "fig4b_deg-reaction.hpn", "fig5a_reverible-reaction1.hpn", "fig6_feedbackLoops.cpn", "fig7a_diffusion1d.hpn", "fig8_caSpine.hpn", "fig10_cellcycleExample.hpn"];
const ALL = [...REAL, "handwritten-mutex.spped"];
const read = (f: string) => readFileSync(`${DIR}/${f}`, "utf8");
const load = (xml: string) => importSnoopy(xml, parser);

// ---- a small reader for Snoopy's XML, independent of the importer ------------------------------

type El = Element;
const children = (e: El, tag?: string): El[] => {
  const out: El[] = [];
  for (let n = e.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 && (!tag || (n as El).tagName === tag)) out.push(n as El);
  return out;
};
const text = (e: El): string => {
  const parts: string[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === 4 || n.nodeType === 3) {
      const t = (n.nodeValue ?? "").trim();
      if (t) parts.push(t);
    }
    for (let c = n.firstChild; c; c = c.nextSibling) walk(c);
  };
  walk(e);
  return parts.join("|");
};

interface ClassInfo {
  name: string;
  count: number;
  attributes: Set<string>;
}

function structure(xml: string) {
  const doc = parser.parseFromString(xml, "text/xml");
  const root = doc.documentElement as unknown as El;
  const netclass = children(root, "netclass")[0]?.getAttribute("name");
  const classes = (outer: string, inner: string, item: string): ClassInfo[] => {
    const box = children(root, outer)[0];
    if (!box) return [];
    return children(box, inner).map((c) => {
      const items = children(c, item);
      const attributes = new Set<string>();
      for (const it of items) for (const a of children(it, "attribute")) attributes.add(a.getAttribute("name") ?? "");
      return { name: c.getAttribute("name") ?? "", count: items.length, attributes };
    });
  };
  const nodes = classes("nodeclasses", "nodeclass", "node");
  const edges = classes("edgeclasses", "edgeclass", "edge");
  const meta = classes("metadataclasses", "metadataclass", "metadata");
  // Attribute values of named nodes: name -> { attribute -> text }.
  const values = new Map<string, Record<string, string>>();
  const box = children(root, "nodeclasses")[0];
  for (const c of box ? children(box, "nodeclass") : [])
    for (const n of children(c, "node")) {
      const attrs: Record<string, string> = {};
      for (const a of children(n, "attribute")) attrs[a.getAttribute("name") ?? ""] = text(a);
      values.set(`${c.getAttribute("name")}:${attrs.Name ?? ""}`, attrs);
    }
  return { netclass, nodes, edges, meta, values };
}

/** Attributes Snoopy writes that carry no model information Donwinne keeps (see the header). */
const INFORMATIONAL = new Set(["Node Type", "Reversible"]);
/** Metadata Donwinne does not keep: pictures, Snoopy's plot windows and an empty second constant class. */
const META_NOT_KEPT = new Set(["Image", "Plot", "Constant Class1"]);

// ---- 1-3: file structure, values and fixed point ---------------------------------------------

describe.each(ALL)("%s", (f) => {
  const original = read(f);
  const { net, warnings } = load(original);
  const written = exportSnoopy(net);
  const a = structure(original);
  const b = structure(written);

  it("imports without warnings", () => {
    expect(warnings).toEqual([]);
  });

  it("is written back with the same net class, node and edge classes, in order, with the same counts", () => {
    expect(b.netclass).toBe(a.netclass);
    expect(b.nodes.map((c) => [c.name, c.count])).toEqual(a.nodes.map((c) => [c.name, c.count]));
    expect(b.edges.map((c) => [c.name, c.count])).toEqual(a.edges.map((c) => [c.name, c.count]));
  });

  it("writes every attribute Snoopy wrote for each class", () => {
    for (const [mine, theirs] of [
      [b.nodes, a.nodes],
      [b.edges, a.edges],
    ] as const)
      theirs.forEach((c, i) => {
        const missing = [...c.attributes].filter((x) => !INFORMATIONAL.has(x) && !mine[i].attributes.has(x));
        expect(missing, `${c.name}`).toEqual([]);
      });
  });

  it("keeps the metadata classes that hold model data, with the same counts", () => {
    const counts = (m: ClassInfo[]) => Object.fromEntries(m.filter((c) => !META_NOT_KEPT.has(c.name)).map((c) => [c.name, c.count]));
    const theirs = counts(a.meta);
    const mine = counts(b.meta);
    for (const [name, n] of Object.entries(theirs)) expect(mine[name], name).toBe(n);
  });

  it("writes back the same names, markings and rate functions, character for character", () => {
    for (const [key, attrs] of a.values) {
      const back = b.values.get(key);
      expect(back, key).toBeDefined();
      for (const name of ["Name", "Marking", "FunctionList", "Fixed", "Logic"])
        if (attrs[name] !== undefined && name in back!) expect(back![name], `${key} ${name}`).toBe(attrs[name]);
    }
  });

  it("is a fixed point: importing and exporting again gives the same file", () => {
    expect(exportSnoopy(load(written).net)).toBe(written);
  });
});

// ---- 4: behaviour -----------------------------------------------------------------------------

const values = (trace: Trace, name: string) => {
  const s = trace.series.find((x) => x.name === name && x.kind === "place");
  if (!s) throw new Error(`no place ${name}`);
  return s.values;
};

describe("the imported net and its re-import simulate identically", () => {
  it.each(REAL)("%s", (f) => {
    const net = load(read(f)).net;
    const again = load(exportSnoopy(net)).net;
    const opts = { end: 10, points: 11, seed: 42, runs: 3 };
    const t1 = simulate(net, opts);
    const t2 = simulate(again, opts);
    expect(t2.series.map((s) => [s.name, s.values])).toEqual(t1.series.map((s) => [s.name, s.values]));
    expect(t2.observers.map((s) => [s.name, s.values])).toEqual(t1.observers.map((s) => [s.name, s.values]));
  });
});

/** Classic fixed-step RK4 for a hand-written right-hand side: the independent reference. */
function rk4(f: (y: number[]) => number[], y0: number[], end: number, steps: number, samples: number[]): number[][] {
  let y = y0.slice();
  const h = end / steps;
  const out: number[][] = [];
  let k = 0;
  for (let i = 0; i <= steps && k < samples.length; i++) {
    const t = i * h;
    while (k < samples.length && Math.abs(samples[k] - t) < h / 2) out[k++] = y.slice();
    const a = f(y);
    const b = f(y.map((v, j) => v + (h / 2) * a[j]));
    const c = f(y.map((v, j) => v + (h / 2) * b[j]));
    const d = f(y.map((v, j) => v + h * c[j]));
    y = y.map((v, j) => v + (h / 6) * (a[j] + 2 * b[j] + 2 * c[j] + d[j]));
  }
  return out;
}

describe("the published models behave as their equations say", () => {
  it("fig3 SIR (continuous): matches an independent integration of S' = −Ki S I, I' = Ki S I − Kr I, R' = Kr I", () => {
    const net = load(read("fig3_sir.cpn")).net;
    const trace = simulate(net, { end: 20, points: 21, rtol: 1e-9, atol: 1e-10 });
    const Ki = 0.1;
    const Kr = 0.5;
    const ref = rk4(([S, I]) => [-Ki * S * I, Ki * S * I - Kr * I, Kr * I], [50, 2, 0], 20, 40_000, trace.times);
    const [S, I, R] = ["S", "I", "R"].map((n) => values(trace, n));
    trace.times.forEach((_, i) => {
      expect(S[i]).toBeCloseTo(ref[i][0], 5);
      expect(I[i]).toBeCloseTo(ref[i][1], 5);
      expect(R[i]).toBeCloseTo(ref[i][2], 5);
      expect(S[i] + I[i] + R[i]).toBeCloseTo(52, 8);
    });
  });

  it("fig6 feedback loops (continuous, modifier edges): matches an independent integration", () => {
    const net = load(read("fig6_feedbackLoops.cpn")).net;
    const c = Object.fromEntries(net.declarations.constants.map((k) => [k.name, Number(k.value)]));
    const trace = simulate(net, { end: 50, points: 26, rtol: 1e-9, atol: 1e-10 });
    // Protein' = mRNA Kps − K2 E Protein / (Protein + Km + Ki Protein²) − Kdp Protein
    // mRNA'    = K1 S Kd^P / (Kd^P + Protein^P) − Kdm mRNA;   E only modifies (constant).
    const E = 1;
    const ref = rk4(
      ([Pr, m]) => [
        m * c.Kps - (c.K2 * E * Pr) / (Pr + c.Km + c.Ki * Pr * Pr) - Pr * c.Kdp,
        (c.K1 * c.S * c.Kd ** c.P) / (c.Kd ** c.P + Pr ** c.P) - c.Kdm * m,
      ],
      [2.7, 0.15],
      50,
      50_000,
      trace.times,
    );
    const [Pr, m, e] = ["Protein", "mRNA", "E"].map((n) => values(trace, n));
    trace.times.forEach((_, i) => {
      expect(Pr[i]).toBeCloseTo(ref[i][0], 5);
      expect(m[i]).toBeCloseTo(ref[i][1], 5);
      expect(e[i]).toBe(1);
    });
  });

  it("fig10 cell cycle (hybrid, logical places): the volume grows as V(t) = 10 e^(mu t) in every copy of V", () => {
    const net = load(read("fig10_cellcycleExample.hpn")).net;
    const mu = Number(net.declarations.constants.find((k) => k.name === "mu")!.value);
    const trace = simulate(net, { end: 100, points: 11, rtol: 1e-9, atol: 1e-9 });
    const V = trace.series.filter((s) => s.name === "V" && s.kind === "place");
    expect(V.length).toBeGreaterThanOrEqual(1);
    for (const s of V) trace.times.forEach((t, i) => expect(Math.abs(s.values[i] / (10 * Math.exp(mu * t)) - 1)).toBeLessThan(1e-6));
    for (const s of trace.series) expect(s.values.every((v) => Number.isFinite(v) && v >= 0), s.name).toBe(true);
  });

  it("fig2 single reaction A + 2B → C (stochastic): A + C = 5 and B + 2C = 5 in every run", () => {
    const net = load(read("fig2_single-reaction.hpn")).net;
    const trace = simulate(net, { end: 50, points: 26, runs: 50, seed: 7, keepRuns: true });
    for (const run of trace.runs!) {
      const get = (n: string) => run.series.find((s) => s.name === n && s.kind === "place")!.values;
      const [A, B, C] = ["A", "B", "C"].map(get);
      A.forEach((_, i) => {
        expect(A[i] + C[i]).toBe(5);
        expect(B[i] + 2 * C[i]).toBe(5);
      });
    }
    // Some runs react within 50 time units.
    expect(trace.runs!.some((r) => r.series.find((s) => s.name === "C")!.values.at(-1)! > 0)).toBe(true);
  });

  it("fig4a synthesis (stochastic, rate 0.1): the mean count grows as 0.1 t (Poisson)", () => {
    const trace = simulate(load(read("fig4a_syn-reaction.hpn")).net, { end: 100, points: 5, runs: 2000, seed: 3 });
    const A = values(trace, "A");
    trace.times.forEach((t, i) => {
      // Standard error of the mean of a Poisson(0.1 t) count over 2000 runs: sqrt(0.1 t / 2000).
      expect(Math.abs(A[i] - 0.1 * t)).toBeLessThan(5 * Math.sqrt((0.1 * t) / 2000) + 1e-12);
    });
  });

  it("fig4b degradation (stochastic, MassAction(0.05)): the mean count decays as 5 e^(−0.05 t)", () => {
    const trace = simulate(load(read("fig4b_deg-reaction.hpn")).net, { end: 60, points: 7, runs: 2000, seed: 5 });
    const A = values(trace, "A");
    trace.times.forEach((t, i) => {
      const p = Math.exp(-0.05 * t);
      expect(Math.abs(A[i] - 5 * p)).toBeLessThan(5 * Math.sqrt((5 * p * (1 - p)) / 2000) + 1e-12);
    });
  });

  it("fig5a reversible reaction and fig7a diffusion: every transition conserves the total (incidence sums to 0)", () => {
    for (const f of ["fig5a_reverible-reaction1.hpn", "fig7a_diffusion1d.hpn"]) {
      const net: Net = load(read(f)).net;
      for (const t of net.transitions) {
        let d = 0;
        for (const a of net.arcs) {
          const w = Number(a.inscription || "1");
          if (a.target === t.id) d -= w;
          if (a.source === t.id) d += w;
        }
        expect(d, `${f} ${t.name}`).toBe(0);
      }
    }
  });

  it("fig8 Ca spine (hybrid): the discrete ON/OFF switch always holds exactly one token", () => {
    const net = load(read("fig8_caSpine.hpn")).net;
    const trace = simulate(net, { end: 20, points: 21, runs: 20, seed: 9, keepRuns: true });
    for (const run of trace.runs!) {
      const get = (n: string) => run.series.find((s) => s.name === n && s.kind === "place")!.values;
      const on = get("ON_State");
      const off = get("OFF_State");
      on.forEach((_, i) => expect(on[i] + off[i]).toBe(1));
      for (const s of run.series) if (s.kind === "place") expect(s.values.every((v) => v >= 0), s.name).toBe(true);
    }
  });
});
