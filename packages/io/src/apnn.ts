// APNN (Abstract Petri Net Notation, APNN toolbox / Snoopy's APNN export):
//
//   \beginnet{name}
//   \const{\type{double}\name{k}\value{0.5}}
//   \place{P_0}{\name{P} \init{3}}
//   \transition{T_0}{\name{T} \function{MassAction(k)}}
//   \arc{A_0}{\from{P_0} \to{T_0} \weight{1} \type{ordinary}}
//   \endnet
//
// Layout follows Snoopy's APNN exporter (sp_core/export/SP_ExportAPNN.cpp). Rates keep the language of
// this program and Snoopy; only their names are those of the file. Modifier arcs have no counterpart
// and are left out (they do not change the behaviour).

import { Net } from "@pns/core";
import { plainNet, withoutTime } from "./plain-net";
import { meanings } from "./plain-rates";
import { ExportError, PLAIN, Warn, firingOf, numberEvaluator, parseInlined, printExpr, requireClass } from "./text-common";

function esc(s: string): string {
  return s.replace(/[{}\\]/g, (c) => "\\" + c);
}

export function exportApnn(net: Net, warn: Warn = () => {}): string {
  requireClass(net, "APNN");
  const stochastic = net.netClass === "stochastic";
  if (!stochastic) withoutTime(net, "APNN", warn);
  const { names, places, transitions } = plainNet(net);
  const evaluate = numberEvaluator(net);
  const lines: string[] = [`\\beginnet{${esc(net.name)}}`];
  for (const c of net.declarations.constants) {
    const value = evaluate(c.value, `The constant "${c.name}"`);
    lines.push(`\\const{\\type{${Number.isInteger(value) ? "integer" : "double"}}\\name{${names.constant.get(c.name)}}\\value{${value}}}`);
  }
  const id = new Map<string, string>();
  places.forEach((p, i) => {
    id.set(p.name, `P_${i}`);
    lines.push(`\\place{P_${i}}{\\name{${p.name}} \\init{${p.marking}}${p.capacity === Infinity ? "" : ` \\capacity{${p.capacity}}`}}`);
  });
  const meaning = meanings(net, names);
  const arcs: string[] = [];
  const arc = (from: string, to: string, weight: number, type: string) => arcs.push(`\\arc{A_${arcs.length}}{\\from{${from}} \\to{${to}} \\weight{${weight}} \\type{${type}}}`);
  transitions.forEach((t, i) => {
    let rate = "";
    if (stochastic) {
      const what = `The rate of "${t.transition.name}"`;
      const firing = firingOf(net, t.transition);
      if (firing.kind !== "stochastic" && firing.kind !== "continuous")
        throw new ExportError("APNN only has stochastic transitions; immediate, deterministic and scheduled transitions cannot be exported.");
      // APNN has no user functions: their calls are expanded in place.
      const e = parseInlined(net, firing.rate || "MassAction(1)", what);
      const nameOf = (name: string) => {
        const x = meaning.get(name);
        if (!x) throw new ExportError(`${what} uses "${name}", which is neither a place nor a constant.`);
        return x;
      };
      rate = ` \\function{${esc(printExpr(e, { ...PLAIN, id: nameOf }))}}`;
    }
    const me = `T_${i}`;
    lines.push(`\\transition{${me}}{\\name{${t.name}}${rate}}`);
    for (const [p, n] of t.take) arc(id.get(p)!, me, n, "ordinary");
    for (const [p, n] of t.read) arc(id.get(p)!, me, n, "readarc");
    for (const [p, n] of t.equal) arc(id.get(p)!, me, n, "equalarc");
    // An equal arc already keeps out every larger number.
    for (const [p, n] of t.below) if (n <= (t.equal.get(p) ?? Infinity)) arc(id.get(p)!, me, n, "inhibitor");
    for (const p of t.empties) arc(id.get(p)!, me, 1, "resetarc");
    for (const [p, n] of t.give) arc(me, id.get(p)!, n, "ordinary");
  });
  return [...lines, ...arcs, "\\endnet", ""].join("\n");
}
