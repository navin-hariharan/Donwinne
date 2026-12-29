// The long computations of the dialogs run in a worker. What goes there and what comes back is copied,
// and the page has to cope with workers that end, fail or never start.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Net, NetClass, emptyNet, isAmbient, isFaultTree } from "@pns/core";
import { EXAMPLES, exampleClass } from "../src/examples";
import { Answer, Input, Job, Output, Question, answerTo, forget } from "../src/jobs";

/** Do a job as the worker does it, and check that nothing gets lost in the copies: a function, or the methods of an object. */
function remotely<K extends Job>(job: K, input: Input<K>): Output<K> {
  const question: Question = { id: 1, job, input };
  const answer = answerTo(structuredClone(question));
  if (!("result" in answer)) throw new Error("error" in answer ? answer.error : "no answer");
  const copy = structuredClone(answer);
  expect(copy).toStrictEqual(answer);
  return copy.result as Output<K>;
}

/** Two colours go round, and the weight of an arc depends on the marking. */
function coloured(): Net {
  const net = emptyNet("coloured", "round");
  net.declarations.colourSets.push({ name: "C", type: "enum", values: ["a", "b"] });
  net.declarations.variables.push({ name: "x", colourSet: "C" });
  net.places = [
    { id: "p", name: "p", x: 0, y: 0, marking: "2`a ++ 1`b", colourSet: "C" },
    { id: "q", name: "q", x: 100, y: 0, marking: "", colourSet: "C" },
  ];
  net.transitions = [
    { id: "t", name: "t", x: 50, y: 0 },
    { id: "u", name: "u", x: 50, y: 50 },
  ];
  net.arcs = [
    { id: "a1", source: "p", target: "t", kind: "normal", inscription: "x" },
    { id: "a2", source: "t", target: "q", kind: "normal", inscription: "x" },
    { id: "a3", source: "q", target: "u", kind: "normal", inscription: "x" },
    { id: "a4", source: "u", target: "p", kind: "normal", inscription: "x" },
  ];
  return net;
}

function weighted(): Net {
  const net = emptyNet("xpt", "empties itself");
  net.places = [
    { id: "p", name: "p", x: 0, y: 0, marking: "3" },
    { id: "q", name: "q", x: 100, y: 0, marking: "" },
  ];
  net.transitions = [{ id: "t", name: "t", x: 50, y: 0 }];
  net.arcs = [
    { id: "a1", source: "p", target: "t", kind: "normal", inscription: "p" },
    { id: "a2", source: "t", target: "q", kind: "normal", inscription: "p" },
  ];
  return net;
}

const petri = (c: NetClass) => !isFaultTree(c) && c !== "freestyle";
const nets: [string, Net][] = [
  ["coloured", coloured()],
  ["weights from the marking", weighted()],
  ...EXAMPLES.filter((e) => petri(exampleClass(e))).map((e): [string, Net] => [e.title, e.net]),
];

afterEach(() => {
  forget();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("what the jobs give and take can be copied", () => {
  it.each(nets)("%s", (_, net) => {
    const maxStates = 300;
    const report = remotely("analyse", { net, maxStates });
    expect(Object.keys(report).length).toBeGreaterThan(5);
    const names = remotely("divide", { net, kind: "chang" }).places.map((p) => p.name);
    remotely("divide", { net, kind: "lee" });
    expect(remotely("reachable", { net, target: { [names[0]]: 0 }, maxStates })).toBeTruthy();
    const criterion = { places: [names[0]] };
    for (const algorithm of ["basic", "abstract", "concerned"] as const) {
      const { slice, full, sliced } = remotely("slice", { net, criterion, algorithm, compare: maxStates });
      expect(slice.pt.places.map((p) => p.name)).toContain(names[0]);
      expect(full!.all.states).toBeGreaterThanOrEqual(sliced!.all.states);
    }
    const after = { ...net, places: net.places.map((p, i) => (i ? p : { ...p, x: p.x + 5 })) };
    expect(remotely("change", { before: net, after, criterion, algorithm: "abstract" }).changes).toEqual([]);

    const { states } = remotely("explore", { net, semantics: "interleaving", maxStates });
    expect(states).toBeGreaterThan(0);
    const formula = `EF(deadlock | ${JSON.stringify(names[0])} >= 0)`;
    const verdict = remotely("check", { formula, deadlocks: "maximal" });
    expect(verdict.satisfyingStates).toEqual([]);
    remotely("paths", { target: "deadlock", mode: "all", limit: 3 });
    remotely("advice", { goal: "deadlock", ignoring: [] });
  });

  it("nets with colour-sensitive inhibitors, by steps", () => {
    const apn = EXAMPLES.find((e) => isAmbient(exampleClass(e)))!.net;
    for (const semantics of ["steps", "maximal", "colourBlind"] as const) expect(remotely("explore", { net: apn, semantics, maxStates: 300 }).states).toBeGreaterThan(0);
    expect(remotely("equivalence", { apn, maxStates: 2000 })).toBeTruthy();
    const place = remotely("divide", { net: apn, kind: "chang" }).places[0].name;
    const r = remotely("framework", { net: apn, formulas: [`EF(${JSON.stringify(place)} == 0)`], maxStates: 2000 });
    expect(r.slice.pt.places.length).toBeGreaterThan(0);
  });

  it("fault trees", () => {
    const net = EXAMPLES.find((e) => isFaultTree(exampleClass(e)))!.net;
    const r = remotely("faultTree", { net, time: 1000 });
    expect(r.top.cutSetCount).toBe(r.top.minimalCutSets.length);
    expect(r.imp.length).toBeGreaterThan(0);
  });

  it("errors keep their text", () => {
    const net = coloured();
    net.places[0].marking = "1`c";
    expect(() => remotely("slice", { net, criterion: { places: ["p"] }, algorithm: "basic" })).toThrow(/The net has errors: .*c/);
    expect(() => remotely("check", { formula: "EF(p > 0)", deadlocks: "maximal" })).toThrow("The state space has to be built first");
  });
});

// ---------- the page's side ----------

/** A worker in name only: it answers a little later, with copies. */
class Stub {
  static made: Stub[] = [];
  static behaviour: "works" | "never loads" | "crashes" = "works";
  onmessage: ((e: { data: Answer }) => void) | null = null;
  onerror: ((e: { message?: string }) => void) | null = null;
  ended = false;
  asked: Question[] = [];
  constructor() {
    Stub.made.push(this);
    if (Stub.behaviour === "never loads") setTimeout(() => this.onerror?.({}), 5);
  }
  postMessage(q: Question) {
    this.asked.push(q);
    const tell = (data: Answer) => !this.ended && this.onmessage?.({ data: structuredClone(data) });
    if (Stub.behaviour === "never loads") return;
    setTimeout(() => {
      if (this.ended) return;
      tell({ id: q.id, progress: 7 });
      if (Stub.behaviour === "crashes") return this.onerror?.({ message: "out of memory" });
      tell(answerTo(structuredClone(q)));
    }, 5);
  }
  terminate() {
    this.ended = true;
  }
}

async function page(behaviour: typeof Stub.behaviour | "no workers" | "refuses workers") {
  Stub.made = [];
  if (behaviour === "refuses workers")
    vi.stubGlobal(
      "Worker",
      class {
        constructor() {
          throw new Error("SecurityError");
        }
      },
    );
  else if (behaviour !== "no workers") {
    Stub.behaviour = behaviour;
    vi.stubGlobal("Worker", Stub);
  }
  vi.resetModules();
  const { Background } = await import("../src/background");
  return new Background();
}

const small = { net: weighted(), semantics: "interleaving", maxStates: 10 } as const;

describe("the page and its worker", () => {
  it("asks one worker, which keeps the state space between questions", async () => {
    const background = await page("works");
    const seen: number[] = [];
    expect(await background.ask("explore", small, (n) => seen.push(n))).toEqual({ states: 2, complete: true });
    expect(seen).toEqual([7]);
    expect((await background.ask("check", { formula: "EF(q == 3)", deadlocks: "maximal" })).holds).toBe(true);
    await expect(background.ask("check", { formula: "EF(", deadlocks: "maximal" })).rejects.toThrow(/./);
    expect(Stub.made).toHaveLength(1);
  });

  it("ends the worker on Stop, and starts another one for the next question", async () => {
    const background = await page("works");
    const answer = background.ask("explore", small);
    background.stop();
    await expect(answer).rejects.toMatchObject({ name: "AbortError" });
    expect(Stub.made[0].ended).toBe(true);
    expect((await background.ask("explore", small)).states).toBe(2);
    expect(Stub.made).toHaveLength(2);
  });

  it("says when the worker breaks down, and carries on with a new one", async () => {
    const background = await page("crashes");
    await expect(background.ask("explore", small)).rejects.toThrow("out of memory");
    Stub.behaviour = "works";
    expect((await background.ask("explore", small)).states).toBe(2);
  });

  it.each(["no workers", "refuses workers", "never loads"] as const)("computes on the page where there are %s", async (behaviour) => {
    const background = await page(behaviour);
    expect((await background.ask("explore", small)).states).toBe(2);
    const answer = background.ask("explore", small);
    background.stop();
    await expect(answer).rejects.toMatchObject({ name: "AbortError" });
    expect(Stub.made.length).toBeLessThanOrEqual(1);
  });
});
