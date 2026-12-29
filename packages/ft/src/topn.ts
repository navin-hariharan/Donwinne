// Translation of fault trees into stochastic Petri nets.

import { Arc, ArcKind, Net, Place, Transition, emptyNet } from "@pns/core";
import { FTModel, buildModel, eventProbability } from "./structure";
import { layoutFaultTree } from "./layout";

/** Weight of the immediate transitions that wait until everything that fails at the same moment has failed. */
const LAST = "0.000000001";

/**
 * Translate a fault tree into an equivalent stochastic Petri net for the stochastic simulator.
 *
 * Every event and gate X gets two complementary places `X_ok` and `X_failed` (one token between
 * them), and gates test their inputs with read arcs only:
 * - Basic events with a failure rate: stochastic transition `X_fail` (rate λ) from `X_ok` to
 *   `X_failed`, and `X_repair` (rate μ) back when there is a repair rate. Events with only a
 *   probability p start in `X_init` and immediately choose `X_failed` (weight p) or `X_ok` (1 − p).
 * - Gates: immediate transitions that move the gate's token to `X_failed` as soon as a
 *   failure condition of the gate holds (one transition per condition, e.g. per input of an OR),
 *   and back to `X_ok` as soon as a repair condition holds. Conditions are read from the inputs'
 *   `_ok`/`_failed` places. AND/INHIBIT/COND, OR, XOR (exactly one), NOT and k-of-n are exact.
 * - XOR and k-of-n: the places `X_inputs_ok` and `X_inputs_failed` count the inputs. A transition for each
 *   choice of k inputs would be millions of them for 12 out of 24.
 * - PAND: for each input U but the first, a token moves from `X_in_order_U` to `X_early_U` when U is failed
 *   while the input before it works, and back when U is repaired. The gate fails when all inputs are failed
 *   and none is early. Inputs that fail at the same moment are in order.
 * - SPARE (cold): a place `X_use_U` per unit marks the unit in use; the unit's failure transition
 *   reads it, so dormant spares do not fail. When the unit in use fails, the first working unit
 *   is switched in.
 * - FDEP: each dependent event D is read through an OR node `D_eff` = D ∨ trigger.
 * The top event's state is in `<top>_failed`. Only nodes that influence the top event are
 * translated; constants are copied. The net is laid out top-down like the tree.
 */
export function faultTreeToPetriNet(net: Net): Net {
  const m = buildModel(net);
  const out = emptyNet("stochastic", `${net.name} (Petri net)`);
  out.declarations.constants = net.declarations.constants.map((c) => ({ ...c }));

  // Positions from a widened tree layout.
  let fanout = 2;
  for (const n of m.nodes.values()) fanout = Math.max(fanout, n.inputs.length + 1);
  const DX = Math.max(200, 50 * fanout);
  const DY = 260;
  const laid = layoutFaultTree(net, { dx: DX, dy: DY, x0: 120, y0: 80 });
  const ftPos = new Map(laid.faultTree!.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  const posOf = (id: string) => {
    const n = m.nodes.get(id)!;
    const p = ftPos.get(n.source.id)!;
    return n.synthetic ? { x: p.x + DX / 2, y: p.y - DY / 2 } : p;
  };

  const usedNames = new Set(net.declarations.constants.map((c) => c.name));
  const unique = (base: string) => {
    let n = base;
    for (let i = 2; usedNames.has(n); i++) n = `${base}_${i}`;
    usedNames.add(n);
    return n;
  };
  let seq = 0;
  const addPlace = (name: string, x: number, y: number, marking: number): string => {
    const p: Place = { id: `p${++seq}`, name: unique(name), x, y, marking: String(marking) };
    out.places.push(p);
    return p.id;
  };
  const addTransition = (name: string, x: number, y: number, kind: "stochastic" | "immediate", rate: string): string => {
    const t: Transition = { id: `t${++seq}`, name: unique(name), x, y, kind, rate };
    out.transitions.push(t);
    return t.id;
  };
  const arc = (source: string, target: string, kind: ArcKind = "normal", weight = 1) => {
    const a: Arc = { id: `a${++seq}`, source, target, kind, inscription: String(weight) };
    out.arcs.push(a);
  };

  // Static value of every node with all basic events working: the gates' initial state.
  const init = new Map<string, boolean>();
  for (const id of m.order) {
    const n = m.nodes.get(id)!;
    const v = n.inputs.map((x) => init.get(x)!);
    const cnt = v.filter(Boolean).length;
    const val =
      n.kind === "basic"
        ? false
        : n.kind === "or"
          ? cnt > 0
          : n.kind === "and" || n.kind === "pand" || n.kind === "spare"
            ? cnt === v.length
            : n.kind === "xor"
              ? cnt === 1
              : n.kind === "not"
                ? !v[0]
                : cnt >= (n.k ?? 1);
    init.set(id, val);
  }

  const ok = new Map<string, string>();
  const bad = new Map<string, string>();
  const spareUse = new Map<string, string>(); // basic id -> use place of the spare gate controlling it
  const counts = new Map<string, { ok: string; bad: string }>(); // XOR and k-of-n gates -> places that count their inputs
  const countedBy = new Map<string, string[]>(); // node id -> the gates that count it
  /** Events that have only a probability are neither ok nor failed until the net has made its first choices. */
  const undecided = (id: string) => {
    const d = m.data.get(id);
    return !!d && d.failureRate === undefined && eventProbability(d, undefined) > 0;
  };

  // Places first: the transitions of an input also change the places of the gates that count it or use it as a spare.
  for (const id of m.order) {
    const { x, y } = posOf(id);
    const base = placeBase(m, id);
    const failedNow = init.get(id)!;
    ok.set(id, addPlace(`${base}_ok`, x + 30, y, failedNow || undecided(id) ? 0 : 1));
    bad.set(id, addPlace(`${base}_failed`, x - 30, y, failedNow ? 1 : 0));
  }
  for (const id of m.order) {
    const n = m.nodes.get(id)!;
    const base = placeBase(m, id);
    const { x, y } = posOf(id);
    if (n.kind === "spare")
      n.units!.forEach((u, i) => {
        spareUse.set(u, addPlace(`${base}_use_${placeBase(m, u)}`, x + (i - (n.units!.length - 1) / 2) * 45, y + 70, i === 0 ? 1 : 0));
      });
    else if (n.kind === "xor" || n.kind === "kofn") {
      const failedNow = n.inputs.filter((i) => init.get(i)).length;
      counts.set(id, {
        ok: addPlace(`${base}_inputs_ok`, x + 30, y + 110, n.inputs.length - failedNow),
        bad: addPlace(`${base}_inputs_failed`, x - 30, y + 110, failedNow),
      });
      for (const i of n.inputs) (countedBy.get(i) ?? countedBy.set(i, []).get(i)!).push(id);
    }
  }

  /** Transition t makes X fail, or work again: its token moves, and so does one in each gate that counts it. */
  const changes = (id: string, t: string, fails: boolean, from = (fails ? ok : bad).get(id)!) => {
    arc(from, t);
    arc(t, (fails ? bad : ok).get(id)!);
    for (const g of countedBy.get(id) ?? []) {
      const c = counts.get(g)!;
      arc(fails ? c.ok : c.bad, t);
      arc(t, fails ? c.bad : c.ok);
    }
  };
  /** A place that must hold a number of tokens. */
  type Holds = [place: string, tokens: number];
  const marked = (p: string): Holds => [p, 1];
  /** One immediate transition for each condition under which gate X fails, or works again. */
  const conditions = (id: string, fails: boolean, conds: Holds[][], yOff: number) => {
    const { x, y } = posOf(id);
    const name = `${placeBase(m, id)}_${fails ? "fail" : "restore"}`;
    conds.forEach((c, i) => {
      const t = addTransition(`${name}${conds.length > 1 ? `_${i + 1}` : ""}`, x + (i - (conds.length - 1) / 2) * 45, y + yOff, "immediate", "1");
      changes(id, t, fails);
      for (const [p, tokens] of c) if (tokens > 0) arc(p, t, "read", tokens);
    });
  };

  for (const id of m.order) {
    const n = m.nodes.get(id)!;
    const base = placeBase(m, id);
    const { x, y } = posOf(id);
    const iO = n.inputs.map((i) => ok.get(i)!);
    const iF = n.inputs.map((i) => bad.get(i)!);
    switch (n.kind) {
      case "basic": {
        const d = m.data.get(id)!;
        const src = n.source;
        if (d.failureRate !== undefined) {
          const t = addTransition(`${base}_fail`, x, y + 45, "stochastic", src.failureRate!.trim());
          changes(id, t, true);
          if (spareUse.has(id)) arc(spareUse.get(id)!, t, "read");
          if (d.repairRate !== undefined && d.repairRate > 0) {
            const r = addTransition(`${base}_repair`, x, y - 45, "stochastic", src.repairRate!.trim());
            changes(id, r, false);
          }
        } else if (undecided(id)) {
          const I = addPlace(`${base}_init`, x, y + 45, 1);
          const certain = eventProbability(d, undefined) >= 1;
          changes(id, addTransition(`${base}_occurs`, x - 25, y + 90, "immediate", certain ? "1" : src.probability!.trim()), true, I);
          if (!certain) {
            // The gates that count this event take it for working until it occurs.
            const t0 = addTransition(`${base}_not_occurs`, x + 25, y + 90, "immediate", `1 - (${src.probability!.trim()})`);
            arc(I, t0);
            arc(t0, ok.get(id)!);
          }
        }
        break;
      }
      case "or":
        conditions(id, true, iF.map((f) => [marked(f)]), 60);
        conditions(id, false, [iO.map(marked)], 100);
        break;
      case "and":
        conditions(id, true, [iF.map(marked)], 60);
        conditions(id, false, iO.map((o) => [marked(o)]), 100);
        break;
      case "not":
        conditions(id, true, [[marked(iO[0])]], 60);
        conditions(id, false, [[marked(iF[0])]], 100);
        break;
      case "kofn": {
        const c = counts.get(id)!;
        const k = n.k ?? 1;
        conditions(id, true, [[[c.bad, k]]], 60);
        conditions(id, false, [[[c.ok, n.inputs.length - k + 1]]], -60);
        break;
      }
      case "xor": {
        const c = counts.get(id)!;
        conditions(id, true, [[[c.bad, 1], [c.ok, n.inputs.length - 1]]], 60);
        conditions(id, false, [[[c.ok, n.inputs.length]], [[c.bad, 2]]], -60);
        break;
      }
      case "pand": {
        const inOrder = n.inputs.slice(1).map((u, i) => {
          const name = placeBase(m, u);
          const at = x + (i - (n.inputs.length - 2) / 2) * 90;
          const early = addPlace(`${base}_early_${name}`, at + 20, y + 110, 0);
          const good = addPlace(`${base}_in_order_${name}`, at - 20, y + 110, 1);
          const t = addTransition(`${base}_overtaken_by_${name}`, at, y + 90, "immediate", LAST);
          arc(good, t);
          arc(t, early);
          arc(iF[i + 1], t, "read");
          arc(iO[i], t, "read");
          const back = addTransition(`${base}_waits_for_${name}`, at, y + 130, "immediate", "1");
          arc(early, back);
          arc(back, good);
          arc(iO[i + 1], back, "read");
          return good;
        });
        conditions(id, true, [[...iF, ...inOrder].map(marked)], 60);
        conditions(id, false, iO.map((o) => [marked(o)]), -60);
        break;
      }
      case "spare": {
        const us = n.units!;
        // Switch from unit a (failed) to the first working unit b.
        us.forEach((a, ia) => {
          us.forEach((b, ib) => {
            if (a === b) return;
            const t = addTransition(`${base}_switch_${placeBase(m, a)}_${placeBase(m, b)}`, x + (ib - (us.length - 1) / 2) * 45, y + 110 + ia * 30, "immediate", LAST);
            arc(spareUse.get(a)!, t);
            arc(t, spareUse.get(b)!);
            arc(iF[ia], t, "read");
            arc(iO[ib], t, "read");
            for (let j = 0; j < ib; j++) if (j !== ia) arc(iF[j], t, "read");
          });
        });
        conditions(id, true, [iF.map(marked)], 60);
        conditions(id, false, iO.map((o) => [marked(o)]), -60);
        break;
      }
    }
  }
  const failed = out.places.find((x) => x.id === bad.get(m.top))!.name;
  out.comment = `Translated from the fault tree ${net.name}. The top event has occurred when ${failed} is marked.`;
  return out;
}

function placeBase(m: FTModel, id: string): string {
  const n = m.nodes.get(id)!;
  const name = (n.source.name || n.source.id).replace(/[^A-Za-z0-9_]/g, "_");
  const safe = /^[A-Za-z_]/.test(name) ? name : `E_${name}`;
  return n.synthetic ? `${safe}_eff` : safe;
}
