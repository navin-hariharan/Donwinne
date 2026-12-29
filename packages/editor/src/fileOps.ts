import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NET_CLASS_LABELS, Net, NetClass, dualNet, isColoured, isFaultTree, reverseNet, timeBase } from "@pns/core";
import * as io from "@pns/io";
import { importPnmlWithWarnings, parseNet, serializeNet, xmlSafe } from "@pns/io";
import { exportDnf, importDnf } from "@pns/ft";
import { unfold } from "@pns/sim";
import { autoLayout } from "./layout";
import { EXPORT_PALETTE, NetDrawing } from "./NetDrawing";
import { netBounds, pageView } from "./geometry";
import { RecentFile, classOffered, compiled, currentMarking, forgetRecent, loadNet, markSaved, newNet, recentText, rememberFile, toast, toastWithNotes, useStore } from "./store";
import { DesktopBridge, FileFilter, desktop } from "./platform";
import { tikzPicture } from "./tikz";
import { WATERMARK_HEIGHT, markPng, markText, svgWatermark } from "./watermark";

const NET_FILTER: FileFilter[] = [{ name: "Donwinne model", extensions: ["pns.json", "json"] }];
const PNML_FILTER: FileFilter[] = [{ name: "PNML", extensions: ["pnml", "xml"] }];
/** Every extension `importAny` can read: native, PNML, ANDL/CANDL, DNF fault trees and all Snoopy classes. */
const IMPORT_EXTS = ["pns.json", "json", "pnml", "xml", "andl", "candl", "dnf", "txt", ...io.SNOOPY_EXTENSIONS];
const MODELS_FILTER: FileFilter[] = [{ name: "Models", extensions: IMPORT_EXTS }];

/** The name of a file without its extension. */
function baseName(name: string): string {
  return name.replace(/\.pns\.json$|\.dnf\.txt$|\.[a-z_]+$/i, "");
}

/** A name for a new file, without the letters that Windows, macOS or Linux do not take in one. */
export function fileNameFor(title: string | undefined, ending: string, fallback = "net"): string {
  const name = (title ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").slice(0, 100).replace(/^[\s.-]+|[\s.-]+$/g, "");
  return (name || fallback) + ending;
}

/** The same for a file made from the open model: named after its file, or else after the net. */
function modelFileName(ending: string): string {
  const { fileName, net } = useStore.getState();
  return fileNameFor(fileName ? baseName(fileName) : net.name, ending);
}

/** What went wrong, without the words that the desktop shell puts in front. */
const reason = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, "");

const cancelled = (e: unknown) => (e as Error).name === "AbortError";

function confirmDiscard(): boolean {
  return !useStore.getState().dirty || window.confirm("Discard unsaved changes?");
}

// ---------- browser helpers ----------

type FsHandle = { name: string; getFile(): Promise<File>; createWritable(): Promise<{ write(d: unknown): Promise<void>; close(): Promise<void> }> };
const fsApi = typeof window !== "undefined" && "showSaveFilePicker" in window;

/** Save text from a panel (reports, plot data, plot pictures); `format` says how to watermark it. */
export function downloadText(name: string, data: string, type: string, format = "txt") {
  download(name, markText(format, data), type);
}

function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

// ---------- commands ----------

export function cmdNew(netClass: NetClass) {
  if (!classOffered(netClass) || !confirmDiscard()) return;
  newNet(netClass);
}

export function cmdOpenExample(net: Net) {
  if (!confirmDiscard()) return;
  loadNet(structuredClone(net), null);
}

export function openText(text: string, name: string, path: string | null = null, handle: unknown = null) {
  try {
    const { net, warnings, native } = importAny(text, name);
    rememberFile(name, text);
    if (native) {
      loadNet(net, name, path, handle);
      toast(`Opened ${name}`);
    } else {
      loadNet(net, null, null);
      useStore.setState({ dirty: true });
      toastWithNotes(`Imported ${name}`, `Remarks on ${name}`, warnings);
    }
  } catch (e) {
    toast(`Could not open ${name}: ${(e as Error).message}`, "error");
  }
}

/** Open a file that was picked or dropped in the browser. */
export async function openFile(file: File, handle: unknown = null) {
  try {
    openText(io.decodeText(new Uint8Array(await file.arrayBuffer())), file.name, null, handle);
  } catch (e) {
    toast(`Could not read ${file.name}: ${reason(e)}`, "error");
  }
}

async function openWith(d: DesktopBridge, filters: FileFilter[]) {
  try {
    const f = await d.openFile(filters);
    if (f) openText(f.content, f.name, f.path);
  } catch (e) {
    toast(`Could not open the file: ${reason(e)}`, "error");
  }
}

export async function cmdOpen() {
  if (!confirmDiscard()) return;
  const d = desktop();
  if (d) return openWith(d, [...MODELS_FILTER, ...NET_FILTER, ...PNML_FILTER]);
  if (fsApi) {
    try {
      // The picker wants single-part extensions; .json already covers .pns.json.
      const exts = IMPORT_EXTS.filter((e) => !e.includes(".")).map((e) => `.${e}`);
      const [h] = await (window as unknown as { showOpenFilePicker(o: unknown): Promise<FsHandle[]> }).showOpenFilePicker({
        types: [{ description: "Petri net or fault tree", accept: { "application/octet-stream": exts } }],
      });
      await openFile(await h.getFile(), h.name.endsWith(".json") ? h : null);
    } catch (e) {
      if (!cancelled(e)) toast(`Could not open the file: ${reason(e)}`, "error");
    }
    return;
  }
  const file = await pickFile(IMPORT_EXTS.map((e) => `.${e}`).join(","));
  if (file) await openFile(file);
}

/**
 * Reopen a recent file from the copy kept when it was last opened or saved. It opens without a path,
 * so saving asks where to, rather than overwriting a file that may have changed since.
 */
export function cmdOpenRecent(r: RecentFile) {
  if (!confirmDiscard()) return;
  const text = recentText(r);
  if (text === null) {
    forgetRecent(r);
    toast(`${r.name} is no longer kept here; open it with Open…`, "error");
    return;
  }
  openText(text, r.name);
}

export async function cmdImportPnml() {
  if (!confirmDiscard()) return;
  const d = desktop();
  if (d) return openWith(d, PNML_FILTER);
  const file = await pickFile(".pnml,.xml");
  if (file) await openFile(file);
}

export async function cmdSave(saveAs = false) {
  const s = useStore.getState();
  const content = serializeNet(s.net);
  const suggested = modelFileName(".pns.json");
  const saved = (name: string, path: string | null, handle: unknown = null) => {
    markSaved(name, path, handle, s);
    rememberFile(name, content);
    toast(`Saved ${name}`);
  };
  try {
    const d = desktop();
    if (d) {
      const r = await d.saveFile(saveAs ? null : s.filePath, content, suggested, NET_FILTER);
      if (r) saved(r.name, r.path);
    } else if (fsApi) {
      let h = (saveAs ? null : (s.fileHandle as FsHandle | null)) ?? null;
      if (!h) {
        h = await (window as unknown as { showSaveFilePicker(o: unknown): Promise<FsHandle> }).showSaveFilePicker({
          suggestedName: suggested,
          types: [{ description: "Donwinne model", accept: { "application/json": [".json"] } }],
        });
      }
      const w = await h.createWritable();
      await w.write(content);
      await w.close();
      saved(h.name, null, h);
    } else {
      download(suggested, content, "application/json");
      saved(suggested, null);
    }
  } catch (e) {
    if (!cancelled(e)) toast(`Could not save: ${reason(e)}`, "error");
  }
}

/** Hand a file to the user. Says so in the desktop app, where nothing else does; `notes` tell what it lacks. */
export async function exportData(name: string, data: string | Uint8Array, type: string, filters: FileFilter[], notes: string[] = []) {
  const d = desktop();
  if (!d) download(name, data as BlobPart, type);
  else if (!(await d.exportFile(name, data, filters))) return;
  if (d || notes.length) toastWithNotes(`Exported ${name}`, `What ${name} does not hold`, notes);
}

/** Standalone SVG of the net, with the simulation marking if one is showing. */
function netSvg(full: Net, page: string | null = useStore.getState().page): string {
  const cn = compiled(full);
  const pv = pageView(full, page);
  const net = pv.net;
  const b = netBounds(net, 24);
  const body = renderToStaticMarkup(
    React.createElement(NetDrawing, { net, cn, palette: EXPORT_PALETTE, marking: currentMarking() ?? undefined, ghosts: pv.ghosts }),
  );
  // The watermark goes in a strip below the drawing, so it never covers part of the net.
  const h = b.h + WATERMARK_HEIGHT;
  return xmlSafe(
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(b.w)}" height="${Math.ceil(h)}" viewBox="${b.x} ${b.y} ${b.w} ${h}">` +
      `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${h}" fill="#ffffff"/>${body}${svgWatermark(b.x, b.y, b.w, b.h)}</svg>`,
  );
}

function netPng(net: Net): Promise<Uint8Array> {
  const b = netBounds(pageView(net, useStore.getState().page).net, 24);
  return svgToPng(netSvg(net), b.w, b.h + WATERMARK_HEIGHT);
}

/** A side and an area in pixels that every browser on a computer can draw. */
const MOST_SIDE = 16000;
const MOST_PIXELS = 2 ** 26;

/**
 * Render a standalone SVG of size w × h to PNG bytes with the watermark metadata, at two pixels per
 * unit, or fewer where the picture would get too large.
 */
export async function svgToPng(svg: string, w: number, h: number): Promise<Uint8Array> {
  const img = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error("Could not render the image"));
      img.src = url;
    });
    const canvas = document.createElement("canvas");
    for (let scale = Math.min(2, MOST_SIDE / Math.max(w, h), Math.sqrt(MOST_PIXELS / (w * h))); ; scale /= 2) {
      canvas.width = Math.ceil(w * scale);
      canvas.height = Math.ceil(h * scale);
      const ctx = canvas.getContext("2d")!;
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, w, h);
      // Phones hold smaller pictures than that and leave a larger one empty. Ours have a white ground.
      if (canvas.width * canvas.height <= 2 ** 22 || ctx.getImageData(0, 0, 1, 1).data[3]) break;
    }
    const blob: Blob = await new Promise((res, rej) => canvas.toBlob((x) => (x ? res(x) : rej(new Error("PNG encoding failed"))), "image/png"));
    return markPng(new Uint8Array(await blob.arrayBuffer()));
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------- other formats ----------

export function snoopyExtension(net: Net): string {
  return io.snoopyExtension(net.netClass, net);
}

interface ExportFormat {
  id: string;
  label: string;
  ext: (net: Net) => string;
  type: string;
  applies: (c: NetClass) => boolean;
  /** Write the net; `warn` is told what the format leaves out of it, which the user reads after exporting. */
  run: (net: Net, warn: io.Warn) => string | Promise<Uint8Array>;
}

function snoopyFile(net: Net, warn: io.Warn): string {
  const { xml, warnings } = io.exportSnoopyWithWarnings(net);
  warnings.forEach(warn);
  return xml;
}

const petri = (c: NetClass) => !isFaultTree(c) && c !== "freestyle";
const plain = (c: NetClass) => petri(c) && !isColoured(c);
const discrete = (c: NetClass) => ["pt", "xpt", "timed", "stochastic", "music"].includes(c);

export const EXPORT_FORMATS: ExportFormat[] = [
  { id: "snoopy", label: "Snoopy file", ext: (n) => snoopyExtension(n), type: "application/xml", applies: () => true, run: snoopyFile },
  { id: "pnml", label: "PNML", ext: () => "pnml", type: "application/xml", applies: petri, run: io.exportPnml },
  { id: "andl", label: "ANDL (Charlie, Marcie, Spike)", ext: () => "andl", type: "text/plain", applies: plain, run: io.exportAndl },
  { id: "candl", label: "CANDL (coloured ANDL)", ext: () => "candl", type: "text/plain", applies: isColoured, run: io.exportCandl },
  { id: "lola", label: "LoLA", ext: () => "lola", type: "text/plain", applies: discrete, run: io.exportLola },
  { id: "tina", label: "TINA (.net)", ext: () => "net", type: "text/plain", applies: discrete, run: io.exportTina },
  { id: "ina", label: "INA (.pnt)", ext: () => "pnt", type: "text/plain", applies: discrete, run: io.exportIna },
  { id: "maria", label: "Maria (.pn)", ext: () => "pn", type: "text/plain", applies: discrete, run: io.exportMaria },
  { id: "pep", label: "PEP low-level net (.ll_net)", ext: () => "ll_net", type: "text/plain", applies: discrete, run: io.exportPep },
  { id: "mckit", label: "MC-Kit (PEP net, 1-safe)", ext: () => "ll_net", type: "text/plain", applies: discrete, run: io.exportMcKit },
  { id: "prod", label: "PROD (.net)", ext: () => "net", type: "text/plain", applies: discrete, run: io.exportProd },
  { id: "apnn", label: "APNN", ext: () => "apnn", type: "text/plain", applies: discrete, run: io.exportApnn },
  { id: "prism", label: "PRISM model", ext: () => "sm", type: "text/plain", applies: (c) => c === "stochastic", run: (n, warn) => io.exportPrism(n, { warn }) },
  { id: "sbml23", label: "SBML Level 2 Version 3", ext: () => "sbml", type: "application/xml", applies: (c) => plain(c) && !!timeBase(c), run: (n, warn) => io.exportSbml(n, { version: 3, warn }) },
  { id: "sbml", label: "SBML Level 2 Version 4", ext: () => "sbml", type: "application/xml", applies: (c) => plain(c) && !!timeBase(c), run: (n, warn) => io.exportSbml(n, { warn }) },
  { id: "csv", label: "Declarations as CSV", ext: () => "csv", type: "text/csv", applies: petri, run: (n) => io.exportCsvDeclarations(n) },
  { id: "dnf", label: "Minimal cut sets (DNF)", ext: () => "dnf.txt", type: "text/plain", applies: isFaultTree, run: (n, warn) => exportDnf(n, warn) },
  { id: "tikz", label: "LaTeX (TikZ picture)", ext: () => "tex", type: "text/x-tex", applies: () => true, run: (n) => netTikz(n) },
  { id: "svg", label: "SVG image", ext: () => "svg", type: "image/svg+xml", applies: () => true, run: (n) => netSvg(n) },
  { id: "png", label: "PNG image", ext: () => "png", type: "image/png", applies: () => true, run: netPng },
];

const dryRuns = new WeakMap<Net, Map<string, string | null>>();

/** Above so many nodes and arcs a menu that tries every export would open too slowly. */
const MOST_TRIED = 5000;

/**
 * Why a format can't hold this net, found by trying the export (formats raise an error naming what they
 * can't express). null = it exports fine. Image formats always work and aren't tried, and neither are
 * very large nets, where the export itself says what is wrong.
 */
export function exportProblem(id: string, net: Net): string | null {
  if (id === "png" || id === "svg" || id === "tikz") return null;
  if (net.places.length + net.transitions.length + net.arcs.length > MOST_TRIED) return null;
  let m = dryRuns.get(net);
  if (!m) dryRuns.set(net, (m = new Map()));
  if (m.has(id)) return m.get(id)!;
  const f = EXPORT_FORMATS.find((x) => x.id === id);
  let problem: string | null = null;
  try {
    void f?.run(net, () => undefined);
  } catch (e) {
    problem = (e as Error).message;
  }
  m.set(id, problem);
  return problem;
}

export async function cmdExport(id: string) {
  const f = EXPORT_FORMATS.find((x) => x.id === id);
  if (!f) return;
  const { net } = useStore.getState();
  const ext = f.ext(net);
  const notes = new Set<string>();
  try {
    const raw = await f.run(net, (note) => notes.add(note));
    const data = typeof raw === "string" ? markText(f.id, raw) : raw;
    await exportData(modelFileName(`.${ext}`), data, f.type, [{ name: f.label, extensions: [ext.split(".").pop()!] }], [...notes]);
  } catch (e) {
    toast(`Could not export ${f.label}: ${reason(e)}`, "error");
  }
}

/** Open anything we can read: native, Snoopy, PNML, ANDL or a DNF fault tree. */
export async function cmdImport() {
  if (!confirmDiscard()) return;
  const d = desktop();
  if (d) return openWith(d, MODELS_FILTER);
  const file = await pickFile(IMPORT_EXTS.map((e) => `.${e}`).join(","));
  if (file) await openFile(file);
}

/** The name of the first element of an XML text, behind its declaration, comments and document type. */
function rootElement(xml: string): string {
  const other = /\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<![^>]*>/y;
  let at = 0;
  while (other.test(xml)) at = other.lastIndex;
  return /^<([\w.:-]*)/.exec(xml.slice(at, at + 100))?.[1] ?? "";
}

/** Turn imported text into a net, whatever its format. Returns warnings. */
export function importAny(text: string, name: string): { net: Net; warnings: string[]; native: boolean } {
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{")) return { net: parseNet(trimmed), warnings: [], native: true };
  if (trimmed.startsWith("<")) {
    const { net, warnings } = /^snoopy$/i.test(rootElement(trimmed)) ? io.importSnoopy(trimmed, undefined, { name: baseName(name) }) : importPnmlWithWarnings(trimmed);
    return { net, warnings, native: false };
  }
  if (/\.dnf(\.txt)?$/i.test(name) || /^\s*[A-Za-z_][\w-]*\s*([&|*+,]|and|or)/i.test(trimmed) && !/\[/.test(trimmed.slice(0, 200))) {
    return { net: importDnf(text, { name: baseName(name) }), warnings: [], native: false };
  }
  const { net, warnings } = io.importAndl(text);
  return { net, warnings, native: false };
}

/** Print the drawing of the current page (the browser's print dialog also saves as PDF). */
export function cmdPrint() {
  const s = useStore.getState();
  if (desktop()) {
    // The desktop shell opens no extra windows; print the canvas with the print stylesheet.
    useStore.setState({ fitRequest: s.fitRequest + 1, selection: [] });
    setTimeout(() => window.print(), 150);
    return;
  }
  const svg = netSvg(s.net);
  const w = window.open("", "_blank");
  if (!w) {
    toast("Allow pop-ups to print", "error");
    return;
  }
  const title = (s.net.name || "Petri net").replace(/[<>&]/g, "");
  w.document.write(
    `<!doctype html><title>${title}</title><style>@page{margin:12mm}body{margin:0;font-family:sans-serif}h1{font-size:14px;margin:0 0 8px}svg{max-width:100%;height:auto}</style>` +
      `<h1>${title} · ${NET_CLASS_LABELS[s.net.netClass]}</h1>${svg.replace(/^<\?xml[^>]*>/, "")}`,
  );
  w.document.close();
  // Print from here rather than from a script in the new page, which the Content Security Policy blocks.
  w.focus();
  w.print();
}

/** A TikZ picture of the current page, for LaTeX documents, with the simulation marking if one is showing. */
export function netTikz(net: Net): string {
  return tikzPicture(net, useStore.getState().page, compiled(net), currentMarking());
}

/** Open the reversed net (every arc turned round) or the dual net (places and transitions swapped) as a new model. */
export function cmdTransform(kind: "reverse" | "dual"): void {
  const s = useStore.getState();
  if (s.dirty && !window.confirm(`The ${kind === "reverse" ? "reversed" : "dual"} net opens as a new model. Discard unsaved changes to this one?`)) return;
  try {
    const net = kind === "reverse" ? reverseNet(s.net) : dualNet(s.net);
    loadNet(net, null);
    useStore.setState({ dirty: true });
    toast(kind === "reverse" ? "Opened the reversed net: every arc points the other way" : "Opened the dual net: places and transitions swapped, arcs reversed, no marking");
  } catch (e) {
    toast(`Could not build the ${kind === "reverse" ? "reversed" : "dual"} net: ${(e as Error).message}`, "error");
  }
}

/** Snoopy's "unfold": turn a coloured net into the equivalent uncoloured net, opened as a new model. */
export async function cmdUnfold(): Promise<void> {
  const s = useStore.getState();
  if (!isColoured(s.net.netClass)) {
    toast("Only coloured nets can be unfolded");
    return;
  }
  if (s.dirty && !window.confirm("Unfolding opens the result as a new model. Discard unsaved changes to this one?")) return;
  try {
    const { net } = unfold(s.net);
    const places = net.places.length;
    const transitions = net.transitions.length;
    loadNet({ ...net, name: `${s.net.name} (unfolded)` }, null);
    useStore.setState({ dirty: true });
    if (places + transitions <= 400) await autoLayout("layered");
    toast(`Unfolded into ${places} places and ${transitions} transitions`);
  } catch (e) {
    toast(`Could not unfold: ${(e as Error).message}`, "error");
  }
}
