// A published study that needed three programs: Razzaq and Ahmad (2015), PLOS ONE 10(12), e0145690,
// doi 10.1371/journal.pone.0145690, drew and simulated a model of an internet worm in Snoopy, analysed it
// in Charlie and developed a second version of it in the language of PRISM. The same net is built here once,
// and must give the results that they report from Charlie (Sec. 3.2.2) and from PRISM (Sec. 3.2, Table 2).

import { describe, expect, it } from "vitest";
import { type Net, emptyNet } from "@pns/core";
import { CtlChecker, analyseNet, buildTransitionSystem } from "@pns/analysis";
import { exportPrism } from "@pns/io";

/** Transition, from, to and rate constant, from their Fig. 5 and Table 1. */
const FLOWS = [
  ["t1", "SUS", "EXP", "beta"],
  ["t2", "SUS", "DEL", "n1"],
  ["t3", "SUS", "REC", "phi1"],
  ["t4", "EXP", "REC", "phi2"],
  ["t5", "EXP", "INF", "alpha"],
  ["t6", "EXP", "DEL", "n2"],
  ["t7", "INF", "DEL", "n3"],
  ["t8", "INF", "DEL", "n4"],
  ["t9", "INF", "REC", "phi3"],
  ["t10", "DEL", "QUA", "gamma"],
  ["t11", "QUA", "REC", "delta"],
  ["t12", "REC", "INF", "omega2"],
  ["t13", "REC", "SUS", "omega1"],
];
/** The rates of Sec. 3.2. */
const RATES = { beta: 0.7, alpha: 0.66, gamma: 0.9, delta: 0.8, n1: 0.01, n2: 0.01, n3: 0.02, n4: 0.03, phi1: 0.001, phi2: 0.005, phi3: 0.004, omega1: 0.001, omega2: 0.001 };

function worm(hosts: number): Net {
  const net = emptyNet("stochastic", "worm");
  net.declarations.constants = Object.entries(RATES).map(([name, value]) => ({ name, value: String(value) }));
  net.places = ["SUS", "EXP", "INF", "DEL", "QUA", "REC"].map((p, i) => ({ id: p, name: p, x: 100 * i, y: 0, marking: p === "SUS" ? String(hosts - 1) : p === "INF" ? "1" : "" }));
  net.transitions = FLOWS.map(([t, , , rate], i) => ({ id: t, name: t, x: 50 * i, y: 100, rate: `MassAction(${rate})` }));
  net.arcs = FLOWS.flatMap(([t, from, to]) => [
    { id: `${t}-in`, source: from, target: t, kind: "normal" as const, inscription: "1" },
    { id: `${t}-out`, source: t, target: to, kind: "normal" as const, inscription: "1" },
  ]);
  return net;
}

type State = Record<string, number>;
interface Chain {
  states: State[];
  edges: { from: number; to: number; rate: number }[];
}

/** The Markov chain of a PRISM file, read from its text (constants, bounded variables and commands with one update). */
function chainOf(prism: string): Chain {
  const constants: State = {};
  for (const [, name, value] of prism.matchAll(/^const \w+ (\w+) = ([^;]+);/gm)) constants[name] = Number(value);
  const initial: State = {};
  for (const [, name, value] of prism.matchAll(/^\s*(\w+) : \[0\.\.Max\] init (\d+);/gm)) initial[name] = Number(value);
  const names = [...Object.keys(constants), ...Object.keys(initial)];
  const js = (text: string) => new Function(...names, `return ${text.replace(/&/g, "&&")};`) as (...v: number[]) => number;
  const commands = [...prism.matchAll(/^\s*\[\w+\] (.+) -> (.+) : (.+);$/gm)].map(([, guard, rate, update]) => ({
    guard: js(guard),
    rate: js(rate),
    update: [...update.matchAll(/\((\w+)' = ([^)]+)\)/g)].map(([, name, value]) => [name, js(value)] as const),
  }));
  expect(commands).toHaveLength(FLOWS.length);
  const states = [initial];
  const index = new Map([[JSON.stringify(initial), 0]]);
  const edges: Chain["edges"] = [];
  for (let from = 0; from < states.length; from++) {
    const values = [...Object.values(constants), ...Object.values(states[from])];
    for (const c of commands) {
      if (!c.guard(...values)) continue;
      const next = { ...states[from] };
      for (const [name, value] of c.update) next[name] = value(...values);
      const key = JSON.stringify(next);
      let to = index.get(key);
      if (to === undefined) {
        to = states.push(next) - 1;
        index.set(key, to);
      }
      edges.push({ from, to, rate: c.rate(...values) });
    }
  }
  return { states, edges };
}

/** P=? [ F<=time goal ] by uniformisation, with the goal states made absorbing. */
function reach({ states, edges }: Chain, time: number, goal: (s: State) => boolean): number {
  const done = states.map(goal);
  const out = new Float64Array(states.length);
  const active = edges.filter((e) => !done[e.from]);
  for (const e of active) out[e.from] += e.rate;
  const q = Math.max(...out);
  let p = new Float64Array(states.length);
  p[0] = 1;
  let result = 0;
  let logWeight = -q * time;
  for (let k = 0, seen = 0; seen < 1 - 1e-10 && k < 100_000; k++) {
    const weight = Math.exp(logWeight);
    seen += weight;
    result += weight * p.reduce((sum, x, i) => (done[i] ? sum + x : sum), 0);
    const next = p.map((x, i) => x * (1 - out[i] / q));
    for (const e of active) next[e.to] += (p[e.from] * e.rate) / q;
    p = next;
    logWeight += Math.log((q * time) / (k + 1));
  }
  return result;
}

describe("the worm model of Razzaq and Ahmad (2015)", () => {
  it("has the state space and the properties that Charlie found", () => {
    const { behaviour, invariants } = analyseNet(worm(3));
    expect([behaviour.states, behaviour.edges]).toEqual([56, 273]);
    expect([behaviour.live, behaviour.reversible, behaviour.deadlockFree, behaviour.bounded]).toEqual(["yes", "yes", "yes", "yes"]);
    expect(invariants.p.invariants.map((i) => [i.text, i.tokenSum])).toEqual([["SUS + EXP + INF + DEL + QUA + REC", 3]]);
  });

  it("can be model checked with their 26 hosts", () => {
    const ts = buildTransitionSystem(worm(26), { maxStates: 200_000 });
    expect([ts.complete, ts.markings.length, ts.edgeTo.length]).toEqual([true, 169_911, 1_852_578]);
    const checker = new CtlChecker(ts);
    // Their "invariance principle", and P>=1 [ F REC = N ] in every state.
    expect(checker.check("AG(sum(SUS, EXP, INF, DEL, QUA, REC) == 26)").status).toBe("true");
    expect(checker.check("AG(EF(REC == 26))").status).toBe("true");
  });

  it("gives the probabilities of their Table 2 through the exported PRISM file", () => {
    const chain = chainOf(exportPrism(worm(10)));
    expect(chain.states).toHaveLength(3003);
    expect(reach(chain, 10, (s) => s.INF === 10)).toBeCloseTo(0.1207, 4);
    expect(reach(chain, 100, (s) => s.INF === 0)).toBeCloseTo(0.9131, 4);
    // Printed as 0.9999, but the PRISM file that they published (S1 File) gives 0.9991 too.
    expect(reach(chain, 10, (s) => s.INF === 5)).toBeCloseTo(0.9991, 4);
  });
});
