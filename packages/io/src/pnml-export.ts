// PNML (ISO/IEC 15909-2) export.
//
// A file says everything twice. The elements of the standard are for other tools: they hold the net
// as a plain place/transition net, or a symmetric net, that behaves the same. Whatever the standard
// has no element for is put in other words there (see pnml-flows.ts) or left out with a warning. The
// <toolspecific tool="Donwinne" version="1"> blocks hold what that leaves out or changes, exactly as
// it is in the net, and importPnml reads the net back from them without loss.
//
// In our blocks no element may be called <variable>, <place>, <arc> or <query>: the engine of TAPAAL
// looks for its own elements inside the blocks of other tools as well.

import { Arc, FTEdge, FTNode, Net, Note, Place, Point, Transition, compile, initialMarking, isAmbient, isColoured, isFaultTree, timeBase } from "@pns/core";
import { Flow, colouredFlows, plainFlows } from "./pnml-flows";
import { PnmlStructure, Unwritable } from "./pnml-structure";
import { Warn } from "./text-common";
import { XmlChild, XmlEl, decimal, el, renderXml, textEl } from "./xml";

export const PNML_NS = "http://www.pnml.org/version-2009/grammar/pnml";
export const PTNET_TYPE = "http://www.pnml.org/version-2009/grammar/ptnet";
export const SYMMETRIC_TYPE = "http://www.pnml.org/version-2009/grammar/symmetricnet";
export const TOOL_NAME = "Donwinne";
/** Tool names of earlier versions, still read back on import. */
export const OLD_TOOL_NAMES = ["PetriNetStudio"];
export const TOOL_VERSION = "1";

const NAT = /^\d+$/;

/** Width and height of a place, or of a transition, in the editor. */
function nodeSize(t?: Transition): { x: number; y: number } {
  if (!t) return { x: 40, y: 40 };
  const width = t.coarse ? 22 : t.kind === "immediate" ? 6 : 14;
  return t.horizontal ? { x: 42, y: width } : { x: width, y: 42 };
}

/** Where the editor draws the name of a place, or of a transition, seen from the centre of the node. */
export function labelPosition(t?: Transition): Point {
  return { x: 0, y: t ? -nodeSize(t).y / 2 - 7 : 35 };
}

/**
 * Writes a net as PNML. What other tools do not get to know, or read in another way, is told to
 * `warn`; for this program the file always holds the whole net.
 */
export function exportPnml(net: Net, warn: Warn = () => {}): string {
  const said = new Set<string>();
  const tell = (message: string) => {
    if (!said.has(message)) warn(message);
    said.add(message);
  };
  const cn = compile(net);
  const { idOf, fresh } = xmlIds(net);
  const [netId, pageId] = [fresh("net"), fresh("page")];
  const structure = isColoured(net.netClass) ? new PnmlStructure(cn, fresh) : undefined;
  const { flows, helpers, computed } = structure ? colouredFlows(cn, structure, tell) : plainFlows(cn, fresh, tell);

  /** The term that `make` finds, or nothing if there are no words for it. */
  const termOf = <T>(make: () => T, what: string): T | undefined => {
    try {
      return make();
    } catch (e) {
      if (!(e instanceof Unwritable)) throw e;
      tell(`${what} uses ${e.message}. PNML has no term for that, so other tools may refuse the file: give them the unfolded net.`);
      return undefined;
    }
  };
  const ownId = (id: string) => idOf(id) !== id && textEl("id", id);

  /** For other tools: everything that takes part, once each. */
  const elements: XmlEl[] = [];
  /** For our own block: the rest, with its place in the list of the net. */
  const drawing: XmlEl[] = [];

  const marking = initialMarking(cn);
  const slotOf = new Map(cn.slotPlaces.map(([p], slot) => [p.id, slot]));
  net.places.forEach((p, index) => {
    const slot = slotOf.get(p.id);
    if (slot === undefined) {
      const extra = [p.marking !== "" && textEl("marking", p.marking), p.colourSet !== undefined && textEl("colourSet", p.colourSet)];
      drawing.push(el("node", { kind: "place", index, id: p.id }, [...nodeEls(p), tool([...extra, ...placeTool(p)])]));
      return;
    }
    const labels: XmlChild[] = [];
    const tokens = marking[slot];
    let shown: string | undefined;
    if (structure) {
      // Without a colour set of its own a place has no text here, which tells our import to leave it unset.
      labels.push(label("type", p.colourSet, structure.sort(p.colourSet)));
      const set = p.colourSet || "Dot";
      if (tokens.size) labels.push(label("hlinitialMarking", (shown = p.marking), termOf(() => structure.marking(tokens, set), `The initial marking of ${p.name}`)));
    } else {
      const n = tokens.size;
      if (NAT.test(p.marking) && !cn.modulus) shown = p.marking;
      else if (Number.isSafeInteger(n)) shown = n > 0 ? String(n) : undefined;
      else tell("Markings that are not whole numbers are left out for other tools.");
      if (shown !== undefined) labels.push(label("initialMarking", shown));
    }
    const extra = [ownId(p.id), p.marking !== (shown ?? "") && textEl("marking", p.marking), !structure && p.colourSet !== undefined && textEl("colourSet", p.colourSet)];
    elements.push(el("place", { id: idOf(p.id) }, [...nodeEls(p), ...labels, tool([...extra, ...placeTool(p)])]));
  });
  for (const h of helpers) elements.push(el("place", { id: h.id }, [nameEl(h.id), graphics({ x: h.of.x + 30, y: h.of.y + 30 }), h.tokens > 0 && label("initialMarking", String(h.tokens)), HELPER]));

  const compiled = new Map(cn.transitions.map((t) => [t.id, t]));
  net.transitions.forEach((t, index) => {
    const ct = compiled.get(t.id);
    if (!ct) {
      drawing.push(el("node", { kind: "transition", index, id: t.id }, [...nodeEls(t, t), tool([t.guard !== undefined && textEl("guard", t.guard), ...transitionTool(t)])]));
      return;
    }
    // The condition also gives the values of new variables; then it is there without a guard, and has no text.
    const condition = structure && termOf(() => structure.condition(ct.guard, computed!.get(t.id)!), `The guard of ${t.name}`);
    const shown = structure && condition !== true && t.guard?.trim() ? t.guard : undefined;
    const term = condition === true ? undefined : condition;
    const extra = [ownId(t.id), t.guard !== shown && textEl("guard", t.guard!)];
    elements.push(el("transition", { id: idOf(t.id) }, [...nodeEls(t, t), (shown !== undefined || term) && label("condition", shown, term), tool([...extra, ...transitionTool(t)])]));
  });

  const helperIds = new Set(helpers.map((h) => h.id));
  const endOf = (id: string) => (helperIds.has(id) ? id : idOf(id));
  const flowEl = (id: string, f: Flow, block: XmlChild, drawn?: XmlChild) => el("arc", { id, source: endOf(f.source), target: endOf(f.target), ...special(f).attrs }, [drawn, flowLabel(f), ...special(f).els, block]);
  const flowOf = new Map(flows.flatMap((f) => (f.arc ? [[f.arc.id, f] as const] : [])));
  net.arcs.forEach((a, index) => {
    const f = flowOf.get(a.id);
    const kind = a.kind !== "normal" && textEl("arcType", a.kind);
    if (!f) {
      drawing.push(el("link", { index, id: a.id, source: a.source, target: a.target }, [arcGraphics(a), tool([kind, textEl("inscription", a.inscription)])]));
      return;
    }
    const shown = f.text ?? (f.kind === "reset" ? "" : String(f.weight));
    const extra = [ownId(a.id), f.source !== a.source && textEl("source", a.source), f.target !== a.target && textEl("target", a.target), kind, shown !== a.inscription && textEl("inscription", a.inscription)];
    elements.push(flowEl(idOf(a.id), f, tool(extra), arcGraphics(a)));
  });
  for (const f of flows) if (!f.arc) elements.push(flowEl(fresh("helper"), f, HELPER));

  if (flows.some((f) => f.kind !== "normal")) tell("Standard PNML has no inhibitor and reset arcs. They are marked in the ways of TAPAAL, PIPE and PM4Py; other tools may refuse the file or take them for ordinary arcs.");
  if (cn.modulus) tell("Other tools do not count tokens modulo a number.");
  if (net.transitions.some((t) => t.interval || (timeBase(net.netClass) && (t.rate || t.kind)))) tell("Times and rates are not known to other tools.");
  if (net.netClass === "music" && net.transitions.some((t) => t.sound)) tell("Sounds are not known to other tools.");
  if (isAmbient(net.netClass)) tell("Other tools do not know the rules of ambient nets.");
  if (isFaultTree(net.netClass)) tell("PNML has no fault trees: other tools see an empty net.");

  const block = tool([
    textEl("netClass", net.netClass),
    net.comment !== undefined && textEl("comment", net.comment),
    net.modulus !== undefined && textEl("modulus", String(net.modulus)),
    declarationsTool(net),
    drawing.length > 0 && el("drawing", {}, drawing),
    net.notes && el("notes", {}, net.notes.map(noteEl)),
    net.faultTree && el("faultTree", {}, [el("nodes", {}, net.faultTree.nodes.map(ftNodeEl)), el("edges", {}, net.faultTree.edges.map(ftEdgeEl))]),
  ]);
  const page = el("page", { id: pageId }, elements);
  return renderXml(el("pnml", { xmlns: PNML_NS }, [el("net", { id: netId, type: structure ? SYMMETRIC_TYPE : PTNET_TYPE }, [nameEl(net.name), block, structure?.declarations(), page])]));
}

/** Ids as XML wants them: unique in the file, and names. Those of the net stay if they are. */
function xmlIds(net: Net): { idOf: (id: string) => string; fresh: (base: string) => string } {
  const taken = new Set([...net.places, ...net.transitions, ...net.arcs].map((x) => x.id));
  const next = new Map<string, number>();
  const fresh = (base: string): string => {
    const name = base.replace(/[^A-Za-z0-9_.-]/g, "_").replace(/^(?![A-Za-z_])/, "_");
    let id = name;
    for (let i = next.get(name) ?? 1; taken.has(id); i++) {
      id = `${name}${i}`;
      next.set(name, i + 1);
    }
    taken.add(id);
    return id;
  };
  const changed = new Map<string, string>();
  const idOf = (id: string): string => {
    if (/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(id)) return id;
    if (!changed.has(id)) changed.set(id, fresh(id));
    return changed.get(id)!;
  };
  return { idOf, fresh };
}

function tool(children: XmlChild[]): XmlEl | null {
  const real = children.filter(Boolean);
  return real.length ? el("toolspecific", { tool: TOOL_NAME, version: TOOL_VERSION }, real) : null;
}

/** Marks what only helps other tools to read the net right. */
const HELPER = tool([textEl("helper", "true")]);

/** A label: its text for people, and its structure for programs. */
function label(tag: string, words: string | undefined, structure?: XmlEl): XmlEl {
  return el(tag, {}, [words !== undefined && textEl("text", words), structure && el("structure", {}, [structure])]);
}

function flowLabel(f: Flow): XmlChild {
  if (f.text === undefined) return f.kind !== "reset" && label("inscription", String(f.weight));
  return label("hlinscription", f.text || undefined, f.term);
}

/** The three ways in which other tools mark arcs that the standard does not have. */
function special({ kind, weight, text }: Flow): { attrs: XmlEl["attrs"]; els: XmlEl[] } {
  if (kind === "normal") return { attrs: {}, els: [] };
  return {
    // TAPAAL, where the number of a coloured arc is not in its inscription.
    attrs: { type: kind, weight: kind === "inhibitor" && text !== undefined ? weight : undefined },
    // PIPE and PM4Py.
    els: [el("type", { value: kind }), label("arctype", kind)],
  };
}

function position(x: number, y: number): XmlEl {
  return el("position", { x: decimal(x), y: decimal(y) });
}

function nameEl(name: string, offset?: Point): XmlEl {
  return el("name", {}, [textEl("text", name), offset && el("graphics", {}, [el("offset", { x: decimal(offset.x), y: decimal(offset.y) })])]);
}

function graphics(at: Point, colour?: string, t?: Transition): XmlEl {
  return el("graphics", {}, [position(at.x, at.y), el("dimension", nodeSize(t) as unknown as XmlEl["attrs"]), colour && el("fill", { color: colour })]);
}

/** The name and the graphics of a place, or of a transition. */
function nodeEls(n: Place | Transition, t?: Transition): XmlEl[] {
  // The standard counts from the node, not from where the label usually is.
  const usual = labelPosition(t);
  const moved = n.labelOffset && { x: usual.x + n.labelOffset.x, y: usual.y + n.labelOffset.y };
  return [nameEl(n.name, moved), graphics(n, n.color, t)];
}

function arcGraphics(a: Arc): XmlChild {
  return !!(a.points?.length || a.color) && el("graphics", {}, [...(a.points ?? []).map((pt) => position(pt.x, pt.y)), a.color && el("line", { color: a.color })]);
}

/** Our own fields that places and transitions share. */
function commonTool(n: Place | Transition): XmlChild[] {
  return [
    n.labelOffset && el("labelOffset", { x: n.labelOffset.x, y: n.labelOffset.y }),
    n.parent !== undefined && textEl("parent", n.parent),
    n.coarse !== undefined && textEl("coarse", String(n.coarse)),
    n.comment !== undefined && textEl("comment", n.comment),
  ];
}

function placeTool(p: Place): XmlChild[] {
  return [
    p.capacity !== undefined && textEl("capacity", String(p.capacity)),
    ...(["logical", "continuous", "fixed", "gluing"] as const).map((flag) => p[flag] !== undefined && textEl(flag, String(p[flag]))),
    ...commonTool(p),
  ];
}

function transitionTool(t: Transition): XmlChild[] {
  return [
    t.horizontal !== undefined && textEl("horizontal", String(t.horizontal)),
    t.kind !== undefined && textEl("kind", t.kind),
    t.rate !== undefined && textEl("rate", t.rate),
    t.interval && el("interval", {}, [textEl("earliest", t.interval[0]), textEl("latest", t.interval[1])]),
    t.sound && textEl("sound", t.sound.note, { duration: t.sound.duration, instrument: t.sound.instrument }),
    ...commonTool(t),
  ];
}

function noteEl(n: Note): XmlEl {
  return textEl("note", n.text, { id: n.id, x: n.x, y: n.y, parent: n.parent, color: n.color });
}

function ftNodeEl(n: FTNode): XmlEl {
  return el(
    "node",
    { id: n.id, type: n.type, x: n.x, y: n.y, k: n.k, parent: n.parent, color: n.color },
    [
      textEl("name", n.name),
      n.failureRate !== undefined && textEl("failureRate", n.failureRate),
      n.probability !== undefined && textEl("probability", n.probability),
      n.repairRate !== undefined && textEl("repairRate", n.repairRate),
      n.comment !== undefined && textEl("comment", n.comment),
    ],
  );
}

function ftEdgeEl(e: FTEdge): XmlEl {
  return el("edge", { id: e.id, source: e.source, target: e.target }, (e.points ?? []).map((p) => position(p.x, p.y)));
}

function declarationsTool(net: Net): XmlEl | null {
  const d = net.declarations;
  const fns = d.functions ?? [];
  const obs = d.observers ?? [];
  if (!isColoured(net.netClass) && !d.colourSets.length && !d.variables.length && !d.constants.length && !fns.length && !obs.length)
    return null;
  return el("declarations", {}, [
    ...d.colourSets.map((cs) =>
      el("colourSet", { name: cs.name, type: cs.type, min: cs.min, max: cs.max, complementOf: cs.complementOf }, [
        cs.values && el("values", {}, cs.values.map((v) => textEl("value", v))),
        cs.components && el("components", {}, cs.components.map((c) => textEl("component", c))),
        cs.predicate !== undefined && textEl("predicate", cs.predicate),
      ]),
    ),
    ...d.variables.map((v) => el("var", { name: v.name, colourSet: v.colourSet })),
    ...d.constants.map((c) => textEl("constant", c.value, { name: c.name, group: c.group })),
    ...fns.map((f) => el("function", { name: f.name }, [...f.params.map((p) => textEl("param", p)), textEl("body", f.body)])),
    ...obs.map((o) => textEl("observer", o.expression, { name: o.name, kind: o.kind })),
  ]);
}
