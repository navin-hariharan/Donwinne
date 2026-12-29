// A page of a net as a TikZ picture for LaTeX documents. Places and transitions become named nodes with
// arcs between them, so the picture can still be changed by hand.

import type { Arc, CompiledNet, FTNode, Marking, Net, Point, Transition } from "@pns/core";
import { ftEdgePath, ftSize, netBounds, offsetBend, pageView, parallelOffset, polylineMid, shapeOf, transSize } from "./geometry";
import { TOKEN_DOTS, arcLabel, formatAmount, placeContents, transitionSubLabel, truncate } from "./NetDrawing";
import { WATERMARK } from "./watermark";

/** Drawing units in a centimetre. */
const UNITS = 50;
/** TeX cannot calculate with much longer lines, so a larger drawing is drawn smaller. */
const MOST_CM = 200;

const HEADS: Record<Arc["kind"], string> = {
  normal: "-{Latex}",
  read: "-{Circle}",
  inhibitor: "-{Circle[open]}",
  reset: "-{Latex[]Latex}",
  equal: "-{Diamond[open]}",
  modifier: "dashed",
};

const TRANSITION_KINDS: Partial<Record<NonNullable<Transition["kind"]>, string>> = {
  immediate: "fill=black",
  deterministic: "fill=black",
  scheduled: "fill=gray",
  continuous: "double",
};

const GATES: Partial<Record<FTNode["type"], string>> = {
  and: "AND",
  or: "OR",
  xor: "XOR",
  not: "NOT",
  pand: "PAND",
  inhibit: "INH",
  cond: "COND",
  spare: "SPARE",
  fdep: "FDEP",
};

const TEX: Record<string, string> = {
  "\\": "\\textbackslash{}",
  "^": "\\textasciicircum{}",
  "~": "\\textasciitilde{}",
  "<": "\\textless{}",
  ">": "\\textgreater{}",
  "|": "\\textbar{}",
  "`": "\\`{}",
  "-": "-{}", // Two in a row would become a dash.
  "…": "\\dots{}",
  "♪": "\\textmusicalnote{}",
};

/** Text written so that TeX prints it as it is. */
export function texText(text: string): string {
  return text.replace(/[\\{}_#%&$^~<>|`…♪]|-(?=-)/g, (c) => TEX[c] ?? `\\${c}`);
}

/** Labels around a node: its name, and in small letters what else belongs to it. */
const label = (where: string, text: string) => (text ? [`label=${where}:{${texText(text)}}`] : []);
const remark = (where: string, tex: string) => (tex ? [`label={[font=\\scriptsize]${where}:{${tex}}}`] : []);

/** A colour of the model for TikZ. All that the editor sets are hexadecimal; others stay out of the picture. */
function rgb(color: string | undefined): string | undefined {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color ?? "")?.[1];
  if (!hex) return undefined;
  const digits = hex.length < 6 ? hex.replace(/./g, "$&$&") : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16));
  return `{rgb,255:red,${r};green,${g};blue,${b}}`;
}

function filled(color: string | undefined, otherwise?: string): string[] {
  const fill = rgb(color) ?? otherwise;
  return fill ? [`fill=${fill}`] : [];
}

/** The page of a net (null = top level) with the given marking, or with the initial one. */
export function tikzPicture(full: Net, page: string | null, cn: CompiledNet, marking?: Marking | null): string {
  const { net, ghosts } = pageView(full, page);
  const box = netBounds(net, 0);
  const k = Math.min(1 / UNITS, MOST_CM / Math.max(box.w, box.h));
  const cm = (x: number) => String(Math.round(x * k * 100) / 100);
  const at = (p: Point) => `(${cm(p.x - box.x)}, ${cm(p.y - box.y)})`;
  const size = ({ w, h }: { w: number; h: number }) => [`minimum width=${w / UNITS}cm`, `minimum height=${h / UNITS}cm`];
  const faded = (id: string) => (ghosts.has(id) ? ["dashed", "opacity=0.55"] : []);
  const names = new Map<string, string>();
  const lines = [
    "% Needs \\usepackage{tikz} and \\usetikzlibrary{petri, arrows.meta, backgrounds, shapes.geometric}",
    "\\begin{tikzpicture}[yscale=-1, thick, every label/.style={font=\\small, fill=white, inner sep=1pt, label distance=1pt}, every place/.style={minimum size=0.8cm, fill=white}, every transition/.style={inner sep=0pt, fill=white}]",
  ];
  const node = (id: string, name: string, p: Point, options: string[], text: string) => {
    names.set(id, name);
    lines.push(`  \\node[${options.join(", ")}] (${name}) at ${at(p)} {${text}};`);
  };

  const contentOf = placeContents(cn, marking);
  net.places.forEach((p, i) => {
    const { count, amount, text } = contentOf(p, p.id.replace(/^ghost:/, ""));
    const options = ["place"];
    let inside = "";
    if (p.coarse) inside = "$\\cdots$";
    else if (amount) inside = `\\small ${formatAmount(amount)}`;
    else if (!cn.coloured && TOKEN_DOTS[count]) options.push(`tokens=${count}`);
    else if (!text && count) inside = `\\small ${count}`;
    if (p.continuous) options.push("double");
    options.push(...filled(p.color));
    options.push(...faded(p.id), ...label("below", p.name), ...remark("above right", texText(truncate(text, 36))));
    if (cn.coloured && p.colourSet && p.colourSet !== "Dot") options.push(...remark("above left", texText(p.colourSet)));
    if (p.capacity) options.push(...remark("below right", `$\\leq$${p.capacity}`));
    node(p.id, `p${i + 1}`, p, options, inside);
  });

  net.transitions.forEach((t, i) => {
    const kind = t.kind && TRANSITION_KINDS[t.kind];
    const options = ["transition", ...size(transSize(t)), ...(kind ? [kind] : []), ...filled(t.color)];
    options.push(...faded(t.id), ...label("above", t.name), ...remark("below", texText(transitionSubLabel(net.netClass, t))));
    node(t.id, `t${i + 1}`, t, options, t.coarse ? "$\\cdots$" : "");
  });

  const tree = net.faultTree;
  tree?.nodes.forEach((n, i) => {
    const options = ["draw", "inner sep=0pt", ...size(ftSize(n)), ...filled(n.color, "white")];
    let inside = "";
    if (n.type === "top" || n.type === "intermediate") {
      if (n.type === "top") options.push("rounded corners");
      inside = `\\small ${texText(truncate(n.name, 14))}`;
    } else if (n.type === "basic" || n.type === "undeveloped") {
      const chance = n.type !== "basic" ? "" : n.probability ? `p=${texText(n.probability)}` : n.failureRate ? `$\\lambda$=${texText(n.failureRate)}` : "";
      options.push(n.type === "basic" ? "circle" : "diamond", `label={[align=center]below:{${texText(n.name)}${chance && `\\\\\\scriptsize ${chance}`}}}`);
    } else {
      inside = `\\scriptsize ${n.type === "kofn" ? `${n.k ?? 2}/${tree.edges.filter((e) => e.target === n.id).length}` : GATES[n.type]}`;
      options.push(...label("above", n.name));
    }
    node(n.id, `e${i + 1}`, n, options, inside);
  });

  // Behind the nodes, so that no line runs through a name.
  lines.push("  \\begin{scope}[on background layer={thick}]");
  for (const a of net.arcs) {
    const [source, target] = [shapeOf(net, a.source)?.node, shapeOf(net, a.target)?.node];
    if (!source || !target || (source === target && !a.points?.length)) continue;
    const bulge = parallelOffset(net, a);
    const bends = bulge ? [offsetBend(source, target, bulge)] : a.points ?? [];
    const text = arcLabel(a, cn.coloured);
    const mid = polylineMid([source, ...bends, target]);
    const side = bulge > 0 ? "swap" : "auto";
    const shown = text ? ` node[${side}, pos=${Math.round(mid.along * 100) / 100}, font=\\small] {${texText(truncate(text, 40))}}` : "";
    const ends = [...bends.map(at), `(${names.get(a.target)})`];
    const options = [net.netClass === "freestyle" ? "-" : HEADS[a.kind], ...(rgb(a.color) ? [`draw=${rgb(a.color)}`] : [])];
    lines.push(`    \\draw[${options.join(", ")}] (${names.get(a.source)})${ends.map((end, i) => ` --${i === mid.piece ? shown : ""} ${end}`).join("")};`);
  }
  for (const e of tree?.edges ?? []) {
    const way = ftEdgePath(net, e);
    if (way) lines.push(`    \\draw ${way.map(at).join(" -- ")};`);
  }
  lines.push("  \\end{scope}");

  for (const n of net.notes ?? [])
    lines.push(`  \\node[draw=gray, thin, ${filled(n.color, "yellow!15")}, anchor=north west, align=left, font=\\small] at ${at(n)} {${n.text.split("\n").map(texText).join("\\\\")}};`);

  lines.push(`  \\node[anchor=north east, font=\\tiny, text=gray] at (current bounding box.south east) {${WATERMARK}};`, "\\end{tikzpicture}");
  const text = `${lines.join("\n")}\n`;
  return /[^\0-\u024f]/.test(text) ? `% Needs LuaLaTeX or XeLaTeX, for its letters\n${text}` : text;
}
