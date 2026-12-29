// PNML import: lossless for files written by exportPnml, and as much as possible of the files of
// other tools: P/T and symmetric nets of the standard, and the ways in which TAPAAL, PIPE, pm4py and
// others write what the standard has no elements for (special arcs, attributes instead of labels).

import {
  Arc,
  ArcKind,
  ColourSetDecl,
  Declarations,
  FTEdge,
  FTNode,
  FTNodeType,
  FaultTree,
  FunctionDecl,
  Net,
  NetClass,
  Note,
  ObserverDecl,
  Place,
  Point,
  Transition,
  TransitionKind,
  VariableDecl,
  isColoured,
  newId,
} from "@pns/core";
import { FT_NODE_TYPES, NET_CLASSES, SOUND_INSTRUMENTS, TRANSITION_KINDS, isColour, validateNet } from "./native";
import { OLD_TOOL_NAMES, TOOL_NAME, labelPosition } from "./pnml-export";
import { PnmlTerms, Unsupported, bare, identifier } from "./pnml-terms";
import { Warn } from "./text-common";
import { DomParserOption, XNode, attr, kid, kids, local, parseXml, path, text } from "./xml";

export interface PnmlImportResult {
  net: Net;
  /** Things that could not be imported exactly, in plain language. */
  warnings: string[];
}

/** Imports the first net of a PNML document. See importPnmlWithWarnings. */
export function importPnml(xml: string, parser?: DomParserOption): Net {
  return importPnmlWithWarnings(xml, parser).net;
}

const HIGH_LEVEL = /symmetricnet|highlevelnet|hlpn|pt-hlpng|hlcore|coloured|colored/i;

/**
 * Net class implied by a PNML net type URI and the arc kinds found in the net:
 * high-level grammars give "coloured", otherwise "xpt" if any arc is not a normal arc, else "pt".
 */
export function netClassFromPnml(type: string | undefined, arcKinds: Iterable<ArcKind>): NetClass {
  if (type && HIGH_LEVEL.test(type)) return "coloured";
  for (const k of arcKinds) if (k !== "normal") return "xpt";
  return "pt";
}

/** A place, transition or arc of the file, or a reference to a place or transition. */
interface Item {
  el: XNode;
  kind: "place" | "transition" | "arc" | "referencePlace" | "referenceTransition";
  /** What the element of an arc says by its name: the ends and the kind. */
  source?: string;
  target?: string;
  arcKind?: ArcKind;
  /** An element of our own block, with its place in the list. */
  index?: number;
}

export function importPnmlWithWarnings(xml: string, parser?: DomParserOption): PnmlImportResult {
  const root = parseXml(xml, parser);
  if (local(root) !== "pnml")
    throw new Error(`This is not a PNML file: the root element is <${local(root)}>, expected <pnml>.`);
  const nets = kids(root, "net");
  if (!nets.length) throw new Error("This PNML file contains no <net>.");
  const warnings: string[] = [];
  const seen = new Set<string>();
  const warn = (w: string) => {
    if (!seen.has(w)) warnings.push(w);
    seen.add(w);
  };
  if (nets.length > 1) warn(`The file contains ${nets.length} nets; only the first one was imported.`);
  return { net: importNet(nets[0], kids(root, "constant"), warn), warnings };
}

function ourTool(n: XNode | undefined): XNode | undefined {
  return n ? kids(n, "toolspecific").find((t) => { const tool = attr(t, "tool"); return tool === TOOL_NAME || OLD_TOOL_NAMES.includes(tool ?? ""); }) : undefined;
}

function toolText(n: XNode, name: string): string | undefined {
  return text(kid(ourTool(n), name));
}

/** The nodes and arcs of the net itself and of all (nested) pages, in document order. */
function itemsOf(container: XNode, out: Item[] = []): Item[] {
  for (const el of kids(container)) {
    const name = local(el);
    switch (name) {
      case "page":
        itemsOf(el, out);
        break;
      case "place":
      case "transition":
      case "arc":
      case "referencePlace":
      case "referenceTransition":
        // Places and arcs that only show other tools what they have no element for.
        if (toolText(el, "helper") !== "true") out.push({ el, kind: name });
        break;
      // Older TAPAAL files have an element for each kind of arc.
      case "inputArc":
      case "outputArc":
        out.push({ el, kind: "arc", arcKind: "normal" });
        break;
      case "inhibitorArc":
        out.push({ el, kind: "arc", arcKind: "inhibitor" });
        break;
      case "transportArc":
        out.push({ el, kind: "arc", arcKind: "normal", target: attr(el, "transition") ?? "" });
        out.push({ el, kind: "arc", arcKind: "normal", source: attr(el, "transition") ?? "" });
        break;
    }
  }
  return out;
}

/** The <declaration> elements of a net and its pages. */
function declarationsOf(container: XNode): XNode[] {
  return kids(container).flatMap((c) => (local(c) === "declaration" ? [c] : local(c) === "page" ? declarationsOf(c) : []));
}

/** What our own block holds back from other tools goes to its places in the list again. */
function merged(items: Item[], drawing: Item[]): Item[] {
  const out: Item[] = [];
  let i = 0;
  for (const d of drawing) {
    while (i < items.length && out.length < d.index!) out.push(items[i++]);
    out.push(d);
  }
  while (i < items.length) out.push(items[i++]);
  return out;
}

/** A node or arc of our own block. */
function drawnItem(el: XNode): Item {
  const kind = local(el) === "link" ? "arc" : attr(el, "kind") === "transition" ? "transition" : "place";
  return { el, kind, index: num(attr(el, "index")) ?? Infinity };
}

const isLabel = (n: XNode) => ["text", "name", "graphics", "toolspecific"].includes(local(n));
/** The sort or term of a label. */
const structureOf = (label: XNode | undefined) => label && kids(kid(label, "structure") ?? label).find((c) => !isLabel(c));

/** A text of the file for a message: in one line, and not too long. */
function quoted(s: string): string {
  const line = s.replace(/\s+/g, " ");
  return `"${line.length > 60 ? `${line.slice(0, 57)}...` : line}"`;
}

function importNet(netEl: XNode, constants: XNode[], warn: Warn): Net {
  const type = attr(netEl, "type") ?? "";
  const netTool = ourTool(netEl);
  const ours = !!netTool;

  const drawing = kid(netTool, "drawing") ? kids(kid(netTool, "drawing")!).map(drawnItem) : [];
  const all = itemsOf(netEl);
  const items = (kind: Item["kind"]) => merged(all.filter((r) => r.kind === kind), drawing.filter((r) => r.kind === kind));

  let netClassHint: NetClass | undefined;
  const toolClass = text(kid(netTool, "netClass"));
  if (ours && toolClass !== undefined) {
    if (NET_CLASSES.includes(toolClass as NetClass)) netClassHint = toolClass as NetClass;
    else warn(`Unknown net class "${toolClass}" in the file; the class was guessed instead.`);
  }
  // Some tools give coloured nets the type of P/T nets. One that only knows black tokens is a P/T net.
  const declared = declarationsOf(netEl);
  const sorts = declared.flatMap((d) => kids(path(d, "structure", "declarations") ?? d, "namedsort"));
  const coloured = netClassHint ? isColoured(netClassHint) : HIGH_LEVEL.test(type) || sorts.some((s) => !kid(s, "dot"));
  if (!ours && type && !coloured && !/ptnet|p\/?t|place.?transition/i.test(type))
    warn(`Unrecognised PNML net type "${type}"; the net was read as a place/transition net.`);
  const toolDeclarations = readToolDeclarations(netTool);
  /** For the nets of other tools: their sorts and terms. Ours have the declarations and texts as they are. */
  const terms = coloured && !toolDeclarations ? new PnmlTerms(declared, warn) : undefined;
  /** The first thing that has no counterpart here. */
  let failed = "";

  /** The text of a high-level label: its structure as an expression, or else its text. */
  const annotation = (n: XNode, tag: string, what: string, read: (terms: PnmlTerms, t: XNode) => string): string | undefined => {
    const label = kid(n, tag);
    const words = text(kid(label, "text"));
    if (!terms || !label) return words;
    const structure = structureOf(label);
    let problem = "";
    if (structure)
      try {
        return read(terms, bare(structure));
      } catch (e) {
        if (!(e instanceof Unsupported)) throw e;
        problem = e.message;
      }
    const said = words?.trim();
    if (!said) {
      if (problem) failed ||= `${problem} in ${what}`;
      return undefined;
    }
    if (!terms.reads(said)) warn(`The text ${quoted(said)} of ${what} was kept, but has to be put right by hand: ${problem ? `its structure uses ${problem}` : "it uses names or signs that mean nothing here"}.`);
    return said;
  };

  /** The colour set of a place. */
  const placeType = (n: XNode, name: string): string | undefined => {
    const label = kid(n, "type");
    const words = text(kid(label, "text"));
    if (!terms) return words;
    const structure = structureOf(label);
    const said = words?.trim();
    let problem = `the type "${said}" of place ${name}`;
    try {
      if (structure) return terms.sort(bare(structure), `the type of place ${name}`);
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      problem = e.message;
    }
    if (!structure && !said) return terms.dotSet();
    const known = terms.colourSets.find((c) => c.name === said);
    if (!known) failed ||= problem;
    return known?.name;
  };

  const usedIds = new Set<string>();
  for (const { el } of all) {
    const id = attr(el, "id");
    if (id) usedIds.add(id);
  }
  const genId = (prefix: string) => {
    let id: string;
    do id = newId(prefix);
    while (usedIds.has(id));
    usedIds.add(id);
    return id;
  };
  /** Ids that XML does not allow stand in our own block; the file has others instead. */
  const ownIds = new Map<string, string>();
  const idOf = ({ el, kind }: Item, prefix: string) => {
    const id = attr(el, "id");
    const own = toolText(el, "id");
    if (own) {
      if (id) ownIds.set(id, own);
      return own;
    }
    if (id) return id;
    warn(`Some ${kind}s had no id; new ids were generated.`);
    return genId(prefix);
  };

  const places: Place[] = [];
  const transitions: Transition[] = [];
  const unplaced = new Set<Place | Transition>();
  const refs = new Map<string, { ref: string | undefined; kind: string }>();
  for (const { el, kind } of all) {
    if (kind !== "referencePlace" && kind !== "referenceTransition") continue;
    const id = attr(el, "id");
    if (id) refs.set(id, { ref: attr(el, "ref"), kind });
    else warn("A reference node without an id was ignored.");
  }

  // PIPE writes "Default,1,Red,2" for tokens of several classes. If a net has more than one, they are colours.
  const classes = ours || coloured ? [] : tokenClasses(all.flatMap(({ el }) => [annotText(kid(el, "initialMarking")), annotText(kid(el, "inscription"))]));
  const values = new Map(constants.map((c) => [attr(c, "name") ?? "", attr(c, "value") ?? ""]));
  /** A number of tokens, or tokens by class, or the name of a constant. */
  const count = (words: string) => (values.has(words.trim()) ? words.trim() : classes.length > 1 ? tokensByClass(words) : naturalFrom(words));

  const labelOffset = ours ? ownOffset : labelReader(all.filter((r) => r.kind === "place" || r.kind === "transition").map((r) => r.el));
  const readNode = <N extends Place | Transition>(el: XNode, id: string, make: (at: { id: string; name: string; x: number; y: number }) => N): N => {
    const pos = readPosition(el);
    const name = readName(el, ours);
    const node = make({ id, name: ours ? name ?? id : name || id, x: pos?.x ?? 0, y: pos?.y ?? 0 });
    if (!pos) unplaced.add(node);
    const colour = readColour(path(el, "graphics", "fill"), warn);
    if (colour) node.color = colour;
    return node;
  };

  for (const r of items("place")) {
    const { el } = r;
    const p = readNode(el, idOf(r, "p"), (at): Place => ({ ...at, marking: "" }));
    const offset = labelOffset(el, labelPosition());
    if (offset) p.labelOffset = offset;
    const own = toolText(el, "marking");
    if (coloured) {
      const cs = toolText(el, "colourSet") ?? placeType(el, p.name);
      if (cs !== undefined) p.colourSet = cs;
      p.marking = own ?? annotation(el, "hlinitialMarking", `the initial marking of ${p.name}`, (t, term) => t.tokens(term, cs)) ?? (terms ? uncolouredMarking(p, terms, readMarking(el, false, p.name, count, warn), warn) : "");
    } else {
      p.marking = own ?? readMarking(el, ours, p.name, count, warn);
      const tcs = toolText(el, "colourSet");
      if (tcs !== undefined) p.colourSet = tcs;
      if (classes.length > 1) p.colourSet = TOKEN_CLASSES;
    }
    const cap = toolText(el, "capacity") ?? (ours ? undefined : annotText(kid(el, "capacity")));
    if (cap !== undefined && cap.trim() !== "") {
      const n = Number(cap.trim());
      if (Number.isSafeInteger(n) && n >= 0) {
        if (ours || n > 0) p.capacity = n;
      } else warn(`The capacity "${cap}" of place ${p.name} is not a whole number and was ignored.`);
    }
    for (const flag of ["logical", "continuous", "fixed", "gluing"] as const) {
      const v = toolText(el, flag);
      if (v !== undefined) p[flag] = v.trim() === "true";
    }
    readCommonTool(el, p);
    places.push(p);
  }
  for (const r of items("transition")) {
    const { el } = r;
    const t = readNode(el, idOf(r, "t"), (at): Transition => at);
    const offset = labelOffset(el, labelPosition(t));
    if (offset) t.labelOffset = offset;
    const guard = toolText(el, "guard") ?? (coloured ? annotation(el, "condition", `the guard of ${t.name}`, (terms, term) => terms.condition(term)) : undefined);
    if (guard !== undefined) t.guard = guard;
    const hz = toolText(el, "horizontal");
    if (hz !== undefined) t.horizontal = hz.trim() === "true";
    readTransitionTool(el, t, warn);
    readCommonTool(el, t);
    transitions.push(t);
  }
  if (!ours) warnAboutTime(all.map((r) => r.el), warn);

  // Resolve reference nodes (possibly chained) to the real nodes.
  const placeById = new Map(places.map((p) => [p.id, p]));
  const transitionById = new Map(transitions.map((t) => [t.id, t]));
  const resolve = (id: string): string | undefined => {
    const seen = new Set<string>();
    let cur = id;
    while (refs.has(cur)) {
      if (seen.has(cur)) throw new Error(`The reference node "${id}" refers to itself in a cycle.`);
      seen.add(cur);
      const next = refs.get(cur)!.ref;
      if (!next) return undefined;
      cur = next;
    }
    cur = ownIds.get(cur) ?? cur;
    return placeById.has(cur) || transitionById.has(cur) ? cur : undefined;
  };
  for (const [id, r] of refs) {
    const target = resolve(id);
    if (!target) warn(`The reference node "${id}" points to "${r.ref ?? ""}", which does not exist; its arcs were dropped.`);
    else if ((r.kind === "referencePlace") !== placeById.has(target))
      warn(`The ${r.kind} "${id}" points to a node of the wrong type.`);
  }

  const colouredInscription = (el: XNode, a: Arc, place: Place, nameOf: (id: string) => string): string => {
    const what = `the inscription of the arc from ${nameOf(a.source)} to ${nameOf(a.target)}`;
    // TAPAAL writes the limit of an inhibitor arc as an attribute, beside a term that names the colour.
    const limit = a.kind === "inhibitor" && terms ? num(attr(el, "weight")) : undefined;
    const words = annotation(el, "hlinscription", what, (t, term) => t.tokens(term, place.colourSet, limit) || "empty()");
    if (!terms || (words !== undefined && !(limit && words.includes("all(")))) return words ?? "";
    if (words === undefined && terms.isBlack(place.colourSet)) return readInscription(el, false, a.kind, count, warn);
    if (a.kind !== "inhibitor") return "";
    // Without a term, or with one for all colours, it counts the tokens of all colours together.
    if ((limit ?? 1) > 1) warn(`TAPAAL counts the tokens of all colours together at ${what}; here each colour is counted by itself.`);
    return `${limit ?? 1}\`all(${place.colourSet})`;
  };

  const arcs: Arc[] = [];
  const arcIds = new Set([...placeById.keys(), ...transitionById.keys()]);
  for (const r of items("arc")) {
    const { el } = r;
    let id = idOf(r, "a");
    // Nothing refers to an arc, so in the files of other tools one with a taken id just gets a new one.
    if (!ours && arcIds.has(id)) id = genId("a");
    arcIds.add(id);
    const inDrawing = r.index !== undefined;
    const end = (which: "source" | "target") => toolText(el, which) ?? r[which] ?? attr(el, which) ?? "";
    const [src0, tgt0] = [end("source"), end("target")];
    // Our own block holds ids as they are, and the ends of an arc between copies of a place.
    const node = (which: "source" | "target", ref: string) => (inDrawing || toolText(el, which) !== undefined ? (placeById.has(ref) || transitionById.has(ref) ? ref : undefined) : resolve(ref));
    const source = node("source", src0);
    const target = node("target", tgt0);
    if (!source || !target) {
      if (ours) throw new Error(`Arc "${id}" refers to "${source ? tgt0 : src0}", which is not a place or transition in this net.`);
      warn(`Arc "${id}" connects nodes that do not exist and was dropped.`);
      continue;
    }
    if (placeById.has(source) === placeById.has(target) && netClassHint !== "freestyle") {
      if (ours) throw new Error(`Arc "${id}" must connect a place and a transition.`);
      warn(`Arc "${id}" does not connect a place and a transition and was dropped.`);
      continue;
    }
    const kind = r.arcKind ?? readArcKind(el, warn);
    const a: Arc = { id, source, target, kind, inscription: "" };
    const words = toolText(el, "inscription") ?? (coloured ? undefined : readInscription(el, ours, kind, count, warn));
    a.inscription = words ?? colouredInscription(el, a, placeById.get(source) ?? placeById.get(target)!, (id) => (placeById.get(id) ?? transitionById.get(id)!).name);
    const points = readBendPoints(el);
    if (points.length) a.points = points;
    const colour = readColour(path(el, "graphics", "line"), warn);
    if (colour) a.color = colour;
    arcs.push(a);
  }

  layoutUnplaced([...places, ...transitions], unplaced, warn);

  let netClass = netClassHint ?? (coloured || classes.length > 1 ? "coloured" : netClassFromPnml(type, arcs.map((a) => a.kind)));
  let declarations = toolDeclarations ?? emptyDecls();
  if (terms && failed) {
    warn(
      `This high-level net uses ${failed} that Donwinne cannot read; ` +
        "it was imported as a place/transition net without colours.",
    );
    netClass = netClassFromPnml(undefined, arcs.map((a) => a.kind));
    const elements = new Map(items("place").map((r, i) => [places[i].id, r.el]));
    for (const p of places) {
      delete p.colourSet;
      const n = countTokens(elements.get(p.id)!, terms);
      p.marking = n ? String(n) : "";
    }
    for (const t of transitions) delete t.guard;
    for (const a of arcs) a.inscription = a.kind === "reset" ? "" : "1";
  } else if (terms) {
    declarations = { colourSets: terms.colourSets, variables: terms.variables, constants: [] };
  } else if (classes.length > 1) declarations = { colourSets: [{ name: TOKEN_CLASSES, type: "enum", values: classes }], variables: [], constants: [] };
  // TAPAAL keeps the constants that weights may use beside the net.
  for (const [name, value] of values) if (!terms && arcs.some((a) => a.inscription === name)) declarations.constants.push({ name, value });

  const net: Net = {
    format: "pns/1",
    name: readName(netEl, ours) ?? attr(netEl, "id") ?? "Untitled",
    netClass,
    places,
    transitions,
    arcs,
    declarations,
  };
  const comment = toolText(netEl, "comment");
  if (comment !== undefined) net.comment = comment;
  const modulus = num(toolText(netEl, "modulus"));
  if (modulus !== undefined && Number.isInteger(modulus) && modulus >= 2) net.modulus = modulus;
  const notes = kid(netTool, "notes");
  if (notes) net.notes = kids(notes, "note").map(readNote);
  const ft = kid(netTool, "faultTree");
  if (ft) net.faultTree = readFaultTree(ft, warn);
  // What was read must be a net that can be saved and opened again.
  return validateNet(net);
}

function emptyDecls(): Declarations {
  return { colourSets: [], variables: [], constants: [] };
}

// ---------------------------------------------------------------------------------------------
// Standard annotations

/** Text of a PNML annotation: its <text> child, or PIPE's <value>. */
function annotText(n: XNode | undefined): string | undefined {
  if (!n) return undefined;
  return text(kid(n, "text")) ?? text(kid(n, "value"));
}

/** A colour of the standard graphics, unless it is written in a way that is not understood here. */
function readColour(n: XNode | undefined, warn: Warn): string | undefined {
  const colour = attr(n, "color");
  if (!colour || isColour(colour)) return colour || undefined;
  warn(`Colours such as "${colour}" are not understood here and were dropped.`);
  return undefined;
}

function readPoint(n: XNode | undefined, x = "x", y = "y"): Point | undefined {
  const at = { x: num(attr(n, x)), y: num(attr(n, y)) };
  return at.x === undefined || at.y === undefined ? undefined : { x: at.x, y: at.y };
}

/** Where a label was moved to in our own files. Older ones have it where the standard wants the distance to the node. */
function ownOffset(n: XNode): Point | undefined {
  return readPoint(kid(ourTool(n), "labelOffset")) ?? readPoint(path(n, "name", "graphics", "offset"));
}

/** A label closer than this to the centre of its node would cover it here. */
const LABEL_CLEARANCE = 28;

/**
 * Reads where the labels of a file stand, as the distance to where they stand here (`usual`, seen
 * from the centre of the node). The standard counts from the node; WoPeD writes absolute positions.
 */
function labelReader(nodes: XNode[]): (n: XNode, usual: Point) => Point | undefined {
  const offsetOf = (n: XNode) => readPoint(path(n, "name", "graphics", "offset"));
  const known = nodes.flatMap((n) => {
    const [at, offset] = [readPosition(n), offsetOf(n)];
    return at && offset ? [{ at, offset }] : [];
  });
  const absolute = known.length > 1 && known.every(({ at, offset }) => Math.hypot(offset.x - at.x, offset.y - at.y) < Math.hypot(offset.x, offset.y));
  return (n, usual) => {
    const offset = offsetOf(n);
    const from = absolute ? readPosition(n) : { x: 0, y: 0 };
    if (!offset || !from) return undefined;
    const [x, y] = [offset.x - from.x, offset.y - from.y];
    if (Math.hypot(x, y) < LABEL_CLEARANCE || (x === usual.x && y === usual.y)) return undefined;
    return { x: x - usual.x, y: y - usual.y };
  };
}

function readCommonTool(n: XNode, node: Place | Transition) {
  const parent = toolText(n, "parent");
  if (parent !== undefined) node.parent = parent;
  const coarse = toolText(n, "coarse");
  if (coarse !== undefined) node.coarse = coarse.trim() === "true";
  const comment = toolText(n, "comment");
  if (comment !== undefined) node.comment = comment;
}

function readTransitionTool(n: XNode, t: Transition, warn: Warn) {
  const kind = toolText(n, "kind")?.trim();
  if (kind !== undefined) {
    if (TRANSITION_KINDS.includes(kind as TransitionKind)) t.kind = kind as TransitionKind;
    else warn(`Unknown transition kind "${kind}" was ignored.`);
  }
  const rate = toolText(n, "rate");
  if (rate !== undefined) t.rate = rate;
  const iv = kid(ourTool(n), "interval");
  if (iv) t.interval = [text(kid(iv, "earliest")) ?? "0", text(kid(iv, "latest")) ?? "inf"];
  const sound = kid(ourTool(n), "sound");
  if (sound) {
    t.sound = { note: text(sound) ?? "" };
    const d = num(attr(sound, "duration"));
    if (d !== undefined && d > 0) t.sound.duration = d;
    const ins = attr(sound, "instrument");
    if (ins && (SOUND_INSTRUMENTS as readonly string[]).includes(ins))
      t.sound.instrument = ins as (typeof SOUND_INSTRUMENTS)[number];
  }
}

function readNote(n: XNode): Note {
  const note: Note = { id: attr(n, "id") ?? newId("n"), x: num(attr(n, "x")) ?? 0, y: num(attr(n, "y")) ?? 0, text: text(n) ?? "" };
  const parent = attr(n, "parent");
  if (parent !== undefined) note.parent = parent;
  const color = attr(n, "color");
  if (color !== undefined) note.color = color;
  return note;
}

function readFaultTree(ft: XNode, warn: Warn): FaultTree {
  const nodes: FTNode[] = [];
  for (const n of kids(kid(ft, "nodes") ?? ft, "node")) {
    const type = attr(n, "type") as FTNodeType;
    if (!FT_NODE_TYPES.includes(type)) {
      warn(`A fault tree node of unknown type "${attr(n, "type") ?? ""}" was ignored.`);
      continue;
    }
    const id = attr(n, "id") ?? newId("f");
    const node: FTNode = { id, name: text(kid(n, "name")) ?? id, x: num(attr(n, "x")) ?? 0, y: num(attr(n, "y")) ?? 0, type };
    const k = num(attr(n, "k"));
    if (k !== undefined) node.k = k;
    for (const key of ["failureRate", "probability", "repairRate", "comment"] as const) {
      const v = text(kid(n, key));
      if (v !== undefined) node[key] = v;
    }
    const parent = attr(n, "parent");
    if (parent !== undefined) node.parent = parent;
    const color = attr(n, "color");
    if (color !== undefined) node.color = color;
    nodes.push(node);
  }
  const ids = new Set(nodes.map((n) => n.id));
  const edges: FTEdge[] = [];
  for (const e of kids(kid(ft, "edges") ?? ft, "edge")) {
    const edge: FTEdge = { id: attr(e, "id") ?? newId("fe"), source: attr(e, "source") ?? "", target: attr(e, "target") ?? "" };
    if (!ids.has(edge.source) || !ids.has(edge.target)) {
      warn(`A fault tree edge between unknown nodes was dropped.`);
      continue;
    }
    const pts = kids(e, "position")
      .map((p) => ({ x: num(attr(p, "x")), y: num(attr(p, "y")) }))
      .filter((p): p is Point => p.x !== undefined && p.y !== undefined);
    if (pts.length) edge.points = pts;
    edges.push(edge);
  }
  return { nodes, edges };
}

function readName(n: XNode, ours: boolean): string | undefined {
  const t = annotText(kid(n, "name"));
  return ours ? t : (t ?? attr(n, "name"))?.trim();
}

function num(s: string | undefined): number | undefined {
  if (s === undefined || s.trim() === "") return undefined;
  const v = Number(s);
  return Number.isFinite(v) ? v : undefined;
}

function readPosition(n: XNode): Point | undefined {
  return readPoint(path(n, "graphics", "position")) ?? readPoint(n, "positionX", "positionY");
}

function readBendPoints(n: XNode): Point[] {
  const points = (els: XNode[], x?: string, y?: string) => els.map((p) => readPoint(p, x, y)).filter((p) => !!p);
  const g = kid(n, "graphics");
  const out = g ? points(kids(g, "position")) : [];
  if (out.length) return out;
  // PIPE and TAPAAL: <arcpath> elements, both ends included.
  const path = kids(n, "arcpath");
  return (path.some((p) => attr(p, "xCoord") !== undefined) ? points(path, "xCoord", "yCoord") : points(path)).slice(1, -1);
}

/** A natural number from a P/T annotation text, accepting PIPE's "Default,3". */
function naturalFrom(s: string): string | undefined {
  const t = s.trim();
  if (/^\d+$/.test(t)) return String(Number(t));
  const m = /(?:^|,)\s*(\d+)\s*$/.exec(t) ?? /^(\d+)\.0*$/.exec(t);
  return m ? String(Number(m[1])) : undefined;
}

/** The colour set of the token classes of PIPE. */
const TOKEN_CLASSES = "TokenClass";

/** The numbers of tokens of each class in a label of PIPE, such as "Default,1,Red,2". */
function classCounts(words: string): [string, number][] {
  const parts = words.split(",").map((w) => w.trim());
  const pairs: [string, number][] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) if (/^\d+$/.test(parts[i + 1]) && /^[^\d]/.test(parts[i])) pairs.push([identifier(parts[i]), Number(parts[i + 1])]);
  return pairs;
}

/** The token classes that a net of PIPE really uses. */
function tokenClasses(labels: (string | undefined)[]): string[] {
  return [...new Set(labels.flatMap((l) => classCounts(l ?? "")).flatMap(([name, n]) => (n > 0 ? [name] : [])))];
}

function tokensByClass(words: string): string | undefined {
  const counts = classCounts(words).filter(([, n]) => n > 0);
  return counts.length || !/[1-9]/.test(words) ? counts.map(([name, n]) => `${n}\`${name}`).join(" ++ ") : undefined;
}

type Count = (words: string) => string | undefined;

function readMarking(n: XNode, ours: boolean, name: string, count: Count, warn: Warn): string {
  const t = annotText(kid(n, "initialMarking")) ?? (ours ? undefined : attr(n, "initialMarking"));
  if (t === undefined) return "";
  if (ours) return t;
  const v = count(t);
  if (v === undefined) {
    if (t.trim()) warn(`The initial marking "${t.trim()}" of place ${name} is not a number and was kept as text.`);
    return t.trim();
  }
  return v === "0" ? "" : v;
}

/** The marking of a place of a coloured net that only has a number of tokens. */
function uncolouredMarking(p: Place, terms: PnmlTerms, marking: string, warn: Warn): string {
  if (!marking || terms.isBlack(p.colourSet)) return marking;
  warn(`The initial marking "${marking}" of place ${p.name} names no colours and was dropped.`);
  return "";
}

function readInscription(n: XNode, ours: boolean, kind: ArcKind, count: Count, warn: Warn): string {
  const label = annotText(kid(n, "inscription"));
  if (ours) return label ?? (kind === "reset" ? "" : "1");
  // TAPAAL: the weight is an attribute, and so is the inscription, which may also be an interval of time.
  const words = [attr(n, "weight"), label, attr(n, "inscription")].find((w) => w !== undefined && !INTERVAL.test(w))?.trim();
  if (!words) return kind === "reset" ? "" : "1";
  const v = count(words);
  if (v === undefined) warn(`The arc inscription "${words}" is not a number and was kept as text.`);
  return v ?? words;
}

/** An interval of time, perhaps with the number of a transport arc: "[0,inf)" or "[1,2]:1". */
const INTERVAL = /^\s*([[(])\s*([^,]*),\s*([^)\]]*)([)\]])\s*(:\s*\d+\s*)?$/;

/** Says what of the time and the priorities of TAPAAL and PIPE is lost. */
function warnAboutTime(items: XNode[], warn: Warn): void {
  const value = (n: XNode, tag: string) => annotText(kid(n, tag))?.trim();
  const limited = (interval: string | undefined) => {
    const [, open, from, to] = INTERVAL.exec(interval ?? "") ?? [];
    return open !== undefined && !(open === "[" && from.trim() === "0" && to.trim() === "inf");
  };
  const transitions = items.filter((n) => local(n) === "transition");
  const lost = [
    items.some((n) => limited(attr(n, "inscription"))) && "the ages of tokens that arcs ask for",
    items.some((n) => !/^\s*(<\s*inf\s*)?$/.test(attr(n, "invariant") ?? "")) && "the age limits of places",
    transitions.some((n) => attr(n, "urgent") === "true") && "the urgency of transitions",
    transitions.some((n) => value(n, "timed") === "true" || ![undefined, 1].includes(num(value(n, "rate")))) && "the rates and the timing of transitions",
    new Set(transitions.map((n) => num(value(n, "priority") ?? attr(n, "priority")) ?? 1)).size > 1 && "the priorities of transitions",
  ].filter((w) => !!w);
  if (lost.length) warn(`This file has more than a place/transition net, and that part was dropped: ${lost.join(", ")}.`);
}

const KIND_NAMES: Record<string, ArcKind> = {
  normal: "normal",
  regular: "normal",
  default: "normal",
  read: "read",
  test: "read",
  inhibitor: "inhibitor",
  inhibit: "inhibitor",
  reset: "reset",
  equal: "equal",
  equality: "equal",
  modifier: "modifier",
  // TAPAAL
  timed: "normal",
  transport: "normal",
  tapninhibitor: "inhibitor",
};

/** The kind of an arc, which the standard has no word for: PIPE, pm4py and TAPAAL each have their own. */
function readArcKind(n: XNode, warn: Warn): ArcKind {
  const typeEl = kid(n, "type") ?? kid(n, "arctype") ?? kid(n, "arcType");
  const raw = toolText(n, "arcType") ?? attr(typeEl, "value") ?? annotText(typeEl) ?? text(typeEl) ?? attr(n, "type");
  if (raw === undefined || raw.trim() === "") return "normal";
  const kind = KIND_NAMES[raw.trim().toLowerCase()];
  if (!kind) {
    warn(`Unknown arc type "${raw.trim()}"; such arcs were imported as normal arcs.`);
    return "normal";
  }
  return kind;
}

function readToolDeclarations(netTool: XNode | undefined): Declarations | undefined {
  const d = kid(netTool, "declarations");
  if (!d) return undefined;
  const colourSets = kids(d, "colourSet").map((c): ColourSetDecl => {
    const cs: ColourSetDecl = { name: attr(c, "name") ?? "", type: (attr(c, "type") ?? "dot") as ColourSetDecl["type"] };
    const values = kid(c, "values");
    if (values) cs.values = kids(values, "value").map((v) => text(v) ?? "");
    const min = num(attr(c, "min"));
    const max = num(attr(c, "max"));
    if (min !== undefined) cs.min = min;
    if (max !== undefined) cs.max = max;
    const comps = kid(c, "components");
    if (comps) cs.components = kids(comps, "component").map((v) => text(v) ?? "");
    const pred = kid(c, "predicate");
    if (pred) cs.predicate = text(pred) ?? "";
    const complementOf = attr(c, "complementOf");
    if (complementOf) cs.complementOf = complementOf;
    return cs;
  });
  // Called <variable> in older files.
  const variables = [...kids(d, "var"), ...kids(d, "variable")].map((v): VariableDecl => ({ name: attr(v, "name") ?? "", colourSet: attr(v, "colourSet") ?? "" }));
  const constants = kids(d, "constant").map((c) => {
    const k: Declarations["constants"][number] = { name: attr(c, "name") ?? "", value: text(c) ?? "" };
    const group = attr(c, "group");
    if (group !== undefined) k.group = group;
    return k;
  });
  const out: Declarations = { colourSets, variables, constants };
  const functions = kids(d, "function").map(
    (f): FunctionDecl => ({ name: attr(f, "name") ?? "", params: kids(f, "param").map((p) => text(p) ?? ""), body: text(kid(f, "body")) ?? "" }),
  );
  if (functions.length) out.functions = functions;
  const observers = kids(d, "observer").map(
    (o): ObserverDecl => ({ name: attr(o, "name") ?? "", kind: attr(o, "kind") === "transition" ? "transition" : "place", expression: text(o) ?? "" }),
  );
  if (observers.length) out.observers = observers;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Automatic layout for nodes without graphics

const GRID = 100;

function layoutUnplaced(all: (Place | Transition)[], unplaced: Set<Place | Transition>, warn: Warn) {
  if (!unplaced.size) return;
  warn(
    unplaced.size === all.length
      ? "The file has no layout information; nodes were arranged in a grid."
      : `${unplaced.size} node(s) had no position and were arranged in a grid below the others.`,
  );
  const placed = all.filter((n) => !unplaced.has(n));
  const top = placed.length ? placed.reduce((y, n) => Math.max(y, n.y), -Infinity) + GRID : GRID / 2;
  const left = placed.length ? placed.reduce((x, n) => Math.min(x, n.x), Infinity) : GRID / 2;
  const cols = Math.max(1, Math.ceil(Math.sqrt(unplaced.size)));
  let i = 0;
  for (const n of all) {
    if (!unplaced.has(n)) continue;
    n.x = left + (i % cols) * GRID;
    n.y = top + Math.floor(i / cols) * GRID;
    i++;
  }
}

/** The number of tokens of a place, for a net without its colours. */
function countTokens(n: XNode, terms: PnmlTerms): number {
  const structure = structureOf(kid(n, "hlinitialMarking"));
  return structure ? terms.size(bare(structure)) : Number(naturalFrom(annotText(kid(n, "initialMarking")) ?? "") ?? 0);
}
