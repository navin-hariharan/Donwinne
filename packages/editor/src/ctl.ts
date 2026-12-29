// Verification of ambient systems (Konios 2015, ch. 7) in the editor: the semantics to pick from, the
// names that formulas and queries use, and replaying witnesses, counterexamples and paths in the
// token game.

import { Binding, Net, enabledBindings, fire, isAmbient, showBinding, showValue } from "@pns/core";
import { PTNet, TraceStep, toPTNet } from "@pns/analysis";
import { Step, asAmbient } from "@pns/apn";
import { SimStep, compiled, startSimulation, toast, useStore } from "./store";
import { replaySteps } from "./ambient";
import type { CtlSemantics } from "./jobs";

export const SEMANTICS_LABEL: Record<CtlSemantics, string> = {
  maximal: "Maximal steps",
  steps: "All steps: CRG(N)",
  interleaving: "One transition at a time",
  colourBlind: "Colour-blind (as in the thesis)",
};

/**
 * The thesis (ch. 7) checks its formulas sequentially on the T-APN with colours ignored, as Charlie
 * reads a Snoopy net: token counts summed over colours, one transition per coloured transition.
 */
export function semanticsFor(net: Net): CtlSemantics[] {
  return isAmbient(net.netClass) ? ["maximal", "steps", "interleaving", "colourBlind"] : ["interleaving"];
}

const ptCache = new WeakMap<Net, PTNet | Error>();
/** The unfolded P/T view of a net: the names formulas are written with (p, p[c], t<x=c>). */
export function vocabularyOf(net: Net): PTNet | Error {
  let v = ptCache.get(net);
  if (!v) {
    try {
      v = toPTNet(net);
    } catch (e) {
      v = e as Error;
    }
    ptCache.set(net, v);
  }
  return v;
}

/** Place names a template field can take: each place, and each place with one of its colours, e.g. p1[b]. */
export function placeChoices(net: Net): { value: string; label: string }[] {
  const v = vocabularyOf(net);
  if (v instanceof Error) return net.places.filter((p) => !p.coarse).map((p) => ({ value: p.name, label: p.name }));
  const out: { value: string; label: string }[] = [];
  const seen = new Set<string>();
  for (const p of v.places) {
    const base = p.baseName ?? p.name;
    if (!seen.has(base)) {
      seen.add(base);
      out.push({ value: base, label: base });
    }
    if (p.baseName && p.colour !== undefined && p.name !== base) out.push({ value: p.name, label: `  ${p.name}` });
  }
  return out;
}

/** Transition names for path queries: each transition, and each of its unfolded bindings. */
export function transitionChoices(net: Net): string[] {
  const v = vocabularyOf(net);
  if (v instanceof Error) return net.transitions.filter((t) => !t.coarse).map((t) => t.name);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of v.transitions) {
    const base = t.baseName ?? t.name;
    if (!seen.has(base)) (seen.add(base), out.push(base));
    if (t.name !== base) out.push(t.name);
  }
  return out;
}

const noBlanks = (text: string) => text.replace(/\s+/g, "");

/**
 * The names in a list, separated by blanks, commas or semicolons. Names can contain those as well,
 * e.g. q[1,a] or t<x=1, y=a>: a known name is taken as a whole, and so is what brackets enclose.
 */
export function readNames(text: string, known: readonly string[]): string[] {
  const longestFirst = [...known].sort((a, b) => b.length - a.length);
  const written = new Map(known.map((n) => [noBlanks(n), n]));
  const ends = (i: number) => i >= text.length || /[\s,;]/.test(text[i]);
  const out: string[] = [];
  for (let i = 0; i < text.length; ) {
    if (ends(i)) {
      i++;
      continue;
    }
    const name = longestFirst.find((n) => text.startsWith(n, i) && ends(i + n.length));
    let to = i + (name?.length ?? 0);
    if (!name)
      for (let depth = 0; to < text.length && (depth > 0 || !ends(to)); to++) {
        if ("[(<".includes(text[to])) depth++;
        else if ("])>".includes(text[to])) depth--;
      }
    const part = text.slice(i, to);
    out.push(name ?? written.get(noBlanks(part)) ?? part);
    i = to;
  }
  return out;
}

/** The value of the binding text of an unfolded transition, e.g. "x=b" gives the colour b. */
function bindingParts(text: string | undefined): Map<string, string> {
  const m = new Map<string, string>();
  for (const part of (text ?? "").split(/,\s*(?=[A-Za-z_][\w]*=)/)) {
    const i = part.indexOf("=");
    if (i > 0) m.set(part.slice(0, i).trim(), noBlanks(part.slice(i + 1)));
  }
  return m;
}

/**
 * Replay a trace or path from the initial marking in the token game: as steps of structured
 * transitions in an ambient net, as single firings with the matching binding otherwise.
 * Returns false when some firing could not be matched.
 */
export function replayTrace(steps: readonly TraceStep[]): boolean {
  const net = useStore.getState().net;
  if (isAmbient(net.netClass)) {
    const an = asAmbient(net);
    const out: Step[] = [];
    for (const st of steps) {
      const U: Step = [];
      for (const ref of st.transitions) {
        const t = an.transitions.find((x) => x.id === ref.elementIds[0]) ?? an.transitions.find((x) => x.name === (ref.baseName ?? ref.name));
        if (!t) return failed(ref.name);
        const parts = bindingParts(ref.colour);
        const want = (t.modeVariable && parts.get(t.modeVariable)) ?? [...parts.values()][0];
        const c = t.modes.find((v) => noBlanks(showValue(v)) === want) ?? (t.modes.length === 1 ? t.modes[0] : undefined);
        if (c === undefined && !ref.colour) {
          toast("A colour-blind trace does not say which colour (user) moved, so it cannot be replayed. Check with a coloured semantics to get a replayable trace.", "error");
          return false;
        }
        if (c === undefined) return failed(ref.name);
        U.push({ transition: t.id, colour: c });
      }
      out.push(U);
    }
    useStore.setState({ dialog: null });
    return replaySteps(out) === out.length;
  }
  if (!replayable(net)) return false;
  useStore.setState({ dialog: null });
  if (useStore.getState().mode !== "simulate") startSimulation();
  const s = useStore.getState();
  if (s.mode !== "simulate") return false;
  const cn = compiled(s.net);
  const sim: SimStep[] = [s.sim[0]];
  let M = s.sim[0].marking;
  for (const st of steps) {
    const ref = st.transitions[0];
    const t = cn.transitions.find((x) => x.id === ref?.elementIds[0]) ?? cn.transitions.find((x) => x.name === (ref?.baseName ?? ref?.name));
    const bs = t ? enabledBindings(cn, t.index, M).bindings : [];
    const parts = bindingParts(ref?.colour);
    const same = (x: Binding) => noBlanks(showBinding(x)) === noBlanks(`<${ref.colour}>`) || (parts.size === Object.keys(x).length && Object.entries(x).every(([k, v]) => parts.get(k) === noBlanks(showValue(v))));
    // Without colours in the trace, only a transition that can fire in one way is sure to be the right firing.
    const b = ref?.colour ? bs.find(same) : bs.length === 1 ? bs[0] : undefined;
    if (!t || !b) {
      useStore.setState({ sim, simIndex: sim.length - 1, trailFrom: 0 });
      return failed(ref?.name ?? "?");
    }
    M = fire(cn, t.index, b, M);
    sim.push({ marking: M, label: st.label, transitionId: t.id });
  }
  useStore.setState({ sim, simIndex: sim.length - 1, trailFrom: 0, panel: "simulation" });
  return true;
}

/** Whether a way through the reachability graph can be replayed in the token game; if not, says why. */
export function replayable(net: Net): boolean {
  if (net.netClass !== "timed") return true;
  toast("The reachability graph leaves out the firing intervals, which may not allow this way");
  return false;
}

function failed(name: string): false {
  toast(`Could not replay ${name} in the token game`, "error");
  return false;
}
