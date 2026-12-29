import { create } from "zustand";
import {
  Arc,
  ArcKind,
  Binding,
  CompiledNet,
  FTEdge,
  FTNode,
  FTNodeType,
  Marking,
  Net,
  NET_CLASS_LABELS,
  NetClass,
  Note,
  Place,
  Point,
  Problem,
  Transition,
  allowsExtendedArcs,
  arcKindsFor,
  hasInscription,
  compile,
  defaultTransitionKind,
  emptyNet,
  extent,
  fire,
  initialMarking,
  isAmbient,
  isColoured,
  isFaultTree,
  isPlace,
  newId,
  nextName,
  showBinding,
  timeBase,
} from "@pns/core";
import { sameButLayout, snap } from "./geometry";
import { screenClassFor } from "./responsive";
import { Edition, classInEdition, isEdition } from "./edition";
import { validateFaultTree } from "@pns/ft";
import { Step, ambientErrors } from "@pns/apn";
import { validateNet } from "@pns/io";
import { TimedState, timedDelay, timedEnabled, timedFire, timedInit } from "@pns/sim";

/** Dialogs for Konios's Ambient Petri nets. */
type AmbientDialog = "crg" | "tapn" | "equivalence" | "apnProps" | "blocks" | "compose";

export type Tool = "select" | "place" | "transition" | "arc" | "note" | `ft:${FTNodeType}`;
export type Mode = "edit" | "simulate";

export interface SimStep {
  marking: Marking;
  label: string;
  transitionId?: string;
  /** Timed nets: clocks and global time after this step. */
  timed?: TimedState;
  /** Ambient nets: the step U that was fired, and the transitions in it. */
  step?: Step;
  transitionIds?: string[];
  /** How many steps led here, where that is no longer its place in the history. */
  no?: number;
}

export interface View {
  x: number;
  y: number;
  zoom: number;
}

interface Clipboard {
  /** The class of the net that the copy was taken from. */
  netClass: NetClass;
  places: Place[];
  transitions: Transition[];
  arcs: Arc[];
  notes: Note[];
  ftNodes: FTNode[];
  ftEdges: FTEdge[];
}

type InlineField = "name" | "marking" | "inscription" | "note" | "rate";

/** A file opened or saved recently; its text is kept under `key` in local storage so it can be reopened. */
export interface RecentFile {
  name: string;
  key: string;
  time: number;
}

export interface State {
  net: Net;
  filePath: string | null;
  fileName: string | null;
  /** Browser File System Access handle, when the file was opened or saved that way. */
  fileHandle: unknown;
  dirty: boolean;
  /** Counts the models opened so far, to tell whether this is still the same one. */
  opened: number;
  past: Net[];
  future: Net[];

  selection: string[];
  tool: Tool;
  arcKind: ArcKind;
  snapToGrid: boolean;
  view: View;
  /** The coarse node whose subnet is shown; null = top level. */
  page: string | null;

  mode: Mode;
  sim: SimStep[];
  simIndex: number;
  running: boolean;
  speed: number; // firings per second
  sound: boolean;
  /** Token game: draw the red trail of where the tokens went. */
  showTrail: boolean;
  /** Token game: the history index the trail starts after ("Clear trail" moves it to the present). */
  trailFrom: number;

  /**
   * The message at the bottom of the window. A click dismisses it, or, when it has an `onClick`,
   * runs that instead and leaves it to the action to clear the toast.
   */
  toast: { text: string; kind: "info" | "error"; onClick?: () => void } | null;
  /** What the last file opened or exported could not keep, listed in a window of its own. */
  notes: { title: string; items: string[] } | null;
  bindingPicker: { transitionId: string; bindings: Binding[]; x: number; y: number } | null;
  contextMenu: { x: number; y: number; world: Point; targetId: string | null } | null;
  inlineEdit: { id: string; field: InlineField } | null;
  dialog: null | "new" | "help" | "search" | "rg" | "about" | "analysis" | AmbientDialog | "ctl" | "slice" | "framework" | "docs" | "notes";
  theme: "light" | "dark" | "system";
  panel: "problems" | "elements" | "simulation" | "plot" | "faultTree";
  bottomOpen: boolean;
  /** On screens without the docked properties panel: whether its sheet or drawer is open. */
  propsOpen: boolean;
  /** Heights and widths the user dragged the panel dividers to; undefined = default. */
  bottomHeight?: number;
  propsWidth?: number;
  fitRequest: number;
  showMinimap: boolean;
  seenWelcome: boolean;
  /** Search hits, highlighted on the canvas. */
  highlight: string[];
  /** Fault tree events marked as failed (e.g. a cut set being inspected). */
  ftFailed: string[];
  /** Where the mouse last was over the canvas, in world coordinates; paste puts the copy there. */
  pointer: Point | null;
  recentFiles: RecentFile[];
  /** Production or Experimental (Help > Edition): which net classes and tools the menus offer. */
  edition: Edition;
}

const compiledCache = new WeakMap<Net, CompiledNet>();
let lastCompiled: { net: Net; cn: CompiledNet } | null = null;
export function compiled(net: Net): CompiledNet {
  let cn = compiledCache.get(net);
  if (!cn) {
    // Moving nodes or bending arcs changes nothing the firing rule sees, so dragging in a large
    // net reuses the last compile instead of redoing it on every pointer move.
    cn = lastCompiled && sameButLayout(lastCompiled.net, net) ? lastCompiled.cn : compile(net);
    compiledCache.set(net, cn);
  }
  lastCompiled = { net, cn };
  return cn;
}

const problemCache = new WeakMap<Net, Problem[]>();
/** Problems in the model: firing-rule checks for Petri nets, structure checks for fault trees. */
export function problemsOf(net: Net): Problem[] {
  let ps = problemCache.get(net);
  if (!ps) {
    if (isFaultTree(net.netClass)) {
      try {
        ps = validateFaultTree(net);
      } catch (e) {
        ps = [{ severity: "error", message: (e as Error).message }];
      }
    } else if (net.netClass === "freestyle") ps = [];
    else ps = compiled(net).problems;
    problemCache.set(net, ps);
  }
  return ps;
}

const AUTOSAVE_KEY = "pns.autosave.v1";
const PREFS_KEY = "pns.prefs.v1";
const RECENT_KEY = "pns.recent.v1";
const RECENT_MAX = 5;
/** Larger files are not kept for the recent list, to leave room for the autosave. */
const RECENT_MAX_CHARS = 1_000_000;

type Prefs = Partial<Pick<State, "theme" | "snapToGrid" | "showMinimap" | "seenWelcome" | "sound" | "bottomHeight" | "propsWidth" | "showTrail" | "edition">>;

function loadPrefs(): Prefs {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

/** The model of the last session. One that cannot be read is left out, like any other broken file. */
function loadAutosave(): Pick<State, "net" | "fileName" | "dirty"> | null {
  try {
    const v = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) ?? "null");
    if (!v) return null;
    return { net: validateNet(v.net), fileName: typeof v.fileName === "string" ? v.fileName : null, dirty: v.dirty !== false };
  } catch {
    return null;
  }
}

function loadRecent(): RecentFile[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((r) => typeof r?.name === "string" && typeof r?.key === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

const restored = typeof window !== "undefined" ? loadAutosave() : null;
const prefs: Prefs = typeof window !== "undefined" ? loadPrefs() : {};
const smallScreenNow = () => typeof window !== "undefined" && ["phone", "short"].includes(screenClassFor(window.innerWidth, window.innerHeight));
const hasContent = (n: Net | undefined) => !!n && (n.places.length + n.transitions.length + (n.faultTree?.nodes.length ?? 0) > 0);

export const useStore = create<State>(() => ({
  net: restored?.net ?? emptyNet("pt"),
  filePath: null,
  fileName: restored?.fileName ?? null,
  fileHandle: null,
  dirty: hasContent(restored?.net) && restored!.dirty,
  opened: 0,
  past: [],
  future: [],
  selection: [],
  tool: "select",
  arcKind: "normal",
  snapToGrid: prefs.snapToGrid ?? true,
  view: { x: 0, y: 0, zoom: 1 },
  page: null,
  mode: "edit",
  sim: [],
  simIndex: 0,
  running: false,
  speed: 4,
  sound: prefs.sound ?? true,
  showTrail: prefs.showTrail ?? true,
  trailFrom: 0,
  toast: null,
  notes: null,
  bindingPicker: null,
  contextMenu: null,
  inlineEdit: null,
  dialog: hasContent(restored?.net) ? null : "new",
  theme: prefs.theme ?? "system",
  panel: "problems",
  // The bottom panel starts folded to its tab strip, which still shows the problem counts, so the
  // canvas gets the room. It opens for the token game, for problems that stop it, and on request.
  bottomOpen: false,
  propsOpen: false,
  bottomHeight: prefs.bottomHeight,
  propsWidth: prefs.propsWidth,
  fitRequest: restored ? 1 : 0,
  showMinimap: prefs.showMinimap ?? true,
  seenWelcome: prefs.seenWelcome ?? false,
  highlight: [],
  ftFailed: [],
  pointer: null,
  recentFiles: typeof window !== "undefined" ? loadRecent() : [],
  edition: isEdition(prefs.edition) ? prefs.edition : "production", // a new install starts in Production
}));

const set = useStore.setState;
const get = useStore.getState;

/** Keep the model for the next start. The texts of recent files make room for it, the oldest first. */
function autosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = undefined;
  const { net, fileName, dirty } = get();
  const text = JSON.stringify({ net, fileName, dirty });
  for (;;) {
    try {
      localStorage.setItem(AUTOSAVE_KEY, text);
      return;
    } catch {
      const { recentFiles } = get();
      if (!recentFiles.length) return; // too large, or no storage at all
      forgetRecent(recentFiles[recentFiles.length - 1]);
    }
  }
}

let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
if (typeof window !== "undefined") {
  // The last changes must not wait for the timer when the page goes away.
  const leave = () => autosaveTimer !== undefined && autosave();
  window.addEventListener("pagehide", leave);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && leave());
}
useStore.subscribe((s, prev) => {
  if (s.net !== prev.net || s.fileName !== prev.fileName || s.dirty !== prev.dirty) {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(autosave, 400);
  }
  if (
    s.theme !== prev.theme ||
    s.snapToGrid !== prev.snapToGrid ||
    s.showMinimap !== prev.showMinimap ||
    s.seenWelcome !== prev.seenWelcome ||
    s.sound !== prev.sound ||
    s.showTrail !== prev.showTrail ||
    s.bottomHeight !== prev.bottomHeight ||
    s.propsWidth !== prev.propsWidth ||
    s.edition !== prev.edition
  ) {
    try {
      const p: Prefs = { theme: s.theme, snapToGrid: s.snapToGrid, showMinimap: s.showMinimap, seenWelcome: s.seenWelcome, sound: s.sound, bottomHeight: s.bottomHeight, propsWidth: s.propsWidth, showTrail: s.showTrail, edition: s.edition };
      localStorage.setItem(PREFS_KEY, JSON.stringify(p));
    } catch {
      /* ignore */
    }
  }
});

// ---------- editing with undo ----------

const HISTORY_LIMIT = 300;
let coalesceKey: string | null = null;
let coalesceTime = 0;

/**
 * Replace the net, recording an undo step. Calls with the same `coalesce` key within
 * a short time (e.g. typing in a field, dragging) share one undo step. Returns whether the net
 * changed: during the token game, and when it is read-only, it does not.
 */
export function edit(fn: (net: Net) => Net, coalesce?: string): boolean {
  const s = get();
  if (s.mode === "simulate" || locked()) return false;
  const next = fn(s.net);
  if (next === s.net) return false;
  const now = Date.now();
  const merge = coalesce && coalesce === coalesceKey && now - coalesceTime < 1500;
  coalesceKey = coalesce ?? null;
  coalesceTime = now;
  set({
    net: next,
    past: merge ? s.past : [...s.past.slice(-HISTORY_LIMIT), s.net],
    future: [],
    dirty: true,
  });
  return true;
}

export function endCoalesce() {
  coalesceKey = null;
}

export function undo() {
  const s = get();
  if (s.mode === "simulate" || !s.past.length || locked()) return;
  coalesceKey = null;
  const net = s.past[s.past.length - 1];
  // Keep what was selected, where it still exists, so undoing a move leaves the nodes selected.
  set({ net, past: s.past.slice(0, -1), future: [s.net, ...s.future], dirty: true, selection: stillThere(net, s.selection) });
  fixPage();
}

export function redo() {
  const s = get();
  if (s.mode === "simulate" || !s.future.length || locked()) return;
  coalesceKey = null;
  const net = s.future[0];
  set({ net, future: s.future.slice(1), past: [...s.past, s.net], dirty: true, selection: stillThere(net, s.selection) });
  fixPage();
}

/** The ids that are still elements of the net (after undo or redo). */
function stillThere(net: Net, ids: string[]): string[] {
  if (!ids.length) return ids;
  const all = new Set<string>([...net.places, ...net.transitions, ...net.arcs, ...(net.notes ?? []), ...(net.faultTree?.nodes ?? []), ...(net.faultTree?.edges ?? [])].map((x) => x.id));
  return ids.filter((id) => all.has(id));
}

/** Leave a subnet that no longer exists (after undo or delete). */
function fixPage() {
  const s = get();
  if (s.page && !nodeExists(s.net, s.page)) set({ page: null });
}

function nodeExists(net: Net, id: string) {
  return net.places.some((p) => p.id === id) || net.transitions.some((t) => t.id === id);
}

/** Select every place, transition or arc drawn on the current page. */
export function selectKind(kind: "places" | "transitions" | "arcs") {
  const s = get();
  const page = s.page;
  const onPage = (n: { parent?: string }) => (n.parent ?? null) === page;
  const nodes = new Set([...s.net.places, ...s.net.transitions].filter(onPage).map((n) => n.id));
  const ids =
    kind === "places"
      ? s.net.places.filter(onPage).map((p) => p.id)
      : kind === "transitions"
        ? s.net.transitions.filter(onPage).map((t) => t.id)
        : s.net.arcs.filter((a) => nodes.has(a.source) && nodes.has(a.target)).map((a) => a.id);
  set({ selection: ids });
}

export function select(ids: string[]) {
  set({ selection: ids });
}

// ---------- recent files ----------

/** Put a file at the top of the recent list, keeping its text so it can be reopened. */
export function rememberFile(name: string, text: string) {
  if (text.length > RECENT_MAX_CHARS) return;
  const list = get().recentFiles;
  const key = list.find((r) => r.name === name)?.key ?? `pns.recent.file.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  try {
    localStorage.setItem(key, text);
  } catch {
    return; // storage full or unavailable
  }
  const next = [{ name, key, time: Date.now() }, ...list.filter((r) => r.key !== key)];
  for (const r of next.slice(RECENT_MAX)) forgetText(r.key);
  setRecent(next.slice(0, RECENT_MAX));
}

/** The kept text of a recent file, or null if it is gone. */
export function recentText(r: RecentFile): string | null {
  try {
    return localStorage.getItem(r.key);
  } catch {
    return null;
  }
}

export function forgetRecent(r: RecentFile) {
  forgetText(r.key);
  setRecent(get().recentFiles.filter((x) => x.key !== r.key));
}

function forgetText(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function setRecent(recentFiles: RecentFile[]) {
  set({ recentFiles });
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(recentFiles));
  } catch {
    /* ignore */
  }
}

export function setTool(tool: Tool) {
  set({ tool, contextMenu: null });
}

export function toast(text: string, kind: "info" | "error" = "info", onClick?: () => void) {
  const shown = { text, kind, onClick };
  set({ toast: shown });
  setTimeout(
    () => {
      if (get().toast === shown) set({ toast: null });
    },
    onClick ? 12000 : kind === "error" ? 6000 : 2800,
  );
}

/** Say that a file was opened or exported, and what it lost on the way: one point here, several on a click. */
export function toastWithNotes(done: string, title: string, notes: string[]) {
  if (!notes.length) return toast(done);
  if (notes.length === 1) return toast(`${done}. ${notes[0]}`, "error");
  const items = [...notes];
  toast(`${done}, with ${items.length} remarks. Click here to read them.`, "error", () => set({ toast: null, notes: { title, items }, dialog: "notes" }));
}

// ---------- pages (subnets) ----------

/** Nodes, arcs and notes on the current page. */
export function onPage<T extends { parent?: string }>(items: T[], page: string | null): T[] {
  return items.filter((x) => (x.parent ?? null) === page);
}

/** The chain of coarse nodes from the top level down to `page`. */
export function pagePath(net: Net, page: string | null): (Place | Transition)[] {
  const out: (Place | Transition)[] = [];
  let cur = page;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const n = net.places.find((p) => p.id === cur) ?? net.transitions.find((t) => t.id === cur);
    if (!n) break;
    out.unshift(n);
    cur = n.parent ?? null;
  }
  return out;
}

export function enterPage(page: string | null) {
  set({ page, selection: [], contextMenu: null, fitRequest: get().fitRequest + 1 });
}

function descendants(net: Net, ids: Set<string>): Set<string> {
  const out = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const n of [...net.places, ...net.transitions, ...(net.notes ?? [])]) {
      if (n.parent && out.has(n.parent) && !out.has(n.id)) {
        out.add(n.id);
        grew = true;
      }
    }
  }
  return out;
}

/**
 * Move the selected nodes into a new subnet behind a coarse transition or place.
 * Arcs keep their real endpoints, so firing is unchanged; on each page an arc to a hidden
 * node is drawn to the coarse node that contains it (see `pageView` in geometry.ts).
 */
export function groupIntoSubnet(kind: "transition" | "place") {
  const s = get();
  const ids = new Set(s.selection.filter((id) => nodeExists(s.net, id) || s.net.notes?.some((n) => n.id === id)));
  if (!ids.size) {
    toast("Select the nodes to put into a subnet first");
    return;
  }
  const net = s.net;
  const nodes = [...net.places, ...net.transitions].filter((n) => ids.has(n.id));
  if (!nodes.length) return;
  const cx = nodes.reduce((a, n) => a + n.x, 0) / nodes.length;
  const cy = nodes.reduce((a, n) => a + n.y, 0) / nodes.length;
  const coarseId = newId(kind === "transition" ? "t" : "p");
  const page = s.page ?? undefined;
  const used = new Set([...net.places, ...net.transitions].map((n) => n.name));
  let num = [...net.places, ...net.transitions].filter((n) => n.coarse).length + 1;
  while (used.has(`Subnet${num}`)) num++;
  const coarseName = `Subnet${num}`;
  const x = snap(cx, true);
  const y = snap(cy, true);
  const done = edit((n) => ({
    ...n,
    places: [
      ...n.places.map((p) => (ids.has(p.id) ? { ...p, parent: coarseId } : p)),
      ...(kind === "place" ? [{ id: coarseId, name: coarseName, x, y, marking: "", coarse: true, parent: page }] : []),
    ],
    transitions: [
      ...n.transitions.map((t) => (ids.has(t.id) ? { ...t, parent: coarseId } : t)),
      ...(kind === "transition" ? [{ id: coarseId, name: coarseName, x, y, coarse: true, parent: page }] : []),
    ],
    notes: n.notes?.map((x) => (ids.has(x.id) ? { ...x, parent: coarseId } : x)),
  }));
  if (!done) return;
  set({ selection: [coarseId] });
  toast(`Created subnet ${coarseName}. Double-click it to open.`);
}

/** Dissolve a coarse node: its contents move up to the coarse node's page. */
export function ungroupSubnet(coarseId: string) {
  const net = get().net;
  const c = net.places.find((p) => p.id === coarseId) ?? net.transitions.find((t) => t.id === coarseId);
  if (!c?.coarse) return;
  const up = c.parent;
  const re = <T extends { parent?: string }>(x: T): T => (x.parent === coarseId ? { ...x, parent: up } : x);
  edit((n) => ({
    ...n,
    places: n.places.filter((p) => p.id !== coarseId).map(re),
    transitions: n.transitions.filter((t) => t.id !== coarseId).map(re),
    arcs: n.arcs.filter((a) => a.source !== coarseId && a.target !== coarseId),
    notes: n.notes?.map(re),
  }));
  if (get().page === coarseId) set({ page: up ?? null, selection: [] });
}

// ---------- adding things ----------

function defaultsForPlace(net: Net): Partial<Place> {
  return {
    colourSet: isColoured(net.netClass) ? net.declarations.colourSets.find((c) => c.name !== "Dot")?.name ?? "Dot" : undefined,
    continuous: net.netClass === "continuous" ? true : undefined,
  };
}

export function addPlace(x: number, y: number, extra: Partial<Place> = {}): string {
  const id = newId("p");
  const s = get();
  edit((net) => ({
    ...net,
    places: [
      ...net.places,
      {
        id,
        name: nextName(net.places.map((p) => p.name), "P"),
        x: snap(x, s.snapToGrid),
        y: snap(y, s.snapToGrid),
        marking: "",
        parent: s.page ?? undefined,
        ...defaultsForPlace(net),
        ...extra,
      },
    ],
  }));
  set({ selection: [id] });
  return id;
}

export function addTransition(x: number, y: number, extra: Partial<Transition> = {}): string {
  const id = newId("t");
  const s = get();
  edit((net) => {
    const kind = defaultTransitionKind(net.netClass);
    return {
      ...net,
      transitions: [
        ...net.transitions,
        {
          id,
          name: nextName(net.transitions.map((t) => t.name), "T"),
          x: snap(x, s.snapToGrid),
          y: snap(y, s.snapToGrid),
          parent: s.page ?? undefined,
          kind,
          rate: kind ? "MassAction(1)" : undefined,
          interval: net.netClass === "timed" ? ["0", "inf"] : undefined,
          sound: net.netClass === "music" ? { note: ["C4", "D4", "E4", "F4", "G4", "A4", "B4"][net.transitions.length % 7], duration: 0.3, instrument: "piano" } : undefined,
          ...extra,
        },
      ],
    };
  });
  set({ selection: [id] });
  return id;
}

export function addNote(x: number, y: number): string {
  const id = newId("n");
  if (edit((net) => ({ ...net, notes: [...(net.notes ?? []), { id, x, y, text: "Note", parent: get().page ?? undefined }] })))
    set({ selection: [id], inlineEdit: { id, field: "note" } });
  return id;
}

export function addFTNode(type: FTNodeType, x: number, y: number): string {
  const id = newId("f");
  const s = get();
  edit((net) => {
    const ft = net.faultTree ?? { nodes: [], edges: [] };
    const prefix = type === "basic" || type === "undeveloped" ? "E" : type === "top" ? "TOP" : type === "intermediate" ? "I" : "G";
    const node: FTNode = {
      id,
      type,
      name: type === "top" && !ft.nodes.some((n) => n.type === "top") ? "TOP" : nextName(ft.nodes.map((n) => n.name), prefix),
      x: snap(x, s.snapToGrid),
      y: snap(y, s.snapToGrid),
      parent: s.page ?? undefined,
      k: type === "kofn" ? 2 : undefined,
      probability: type === "basic" ? "0.01" : undefined,
    };
    return { ...net, faultTree: { ...ft, nodes: [...ft.nodes, node] } };
  });
  set({ selection: [id] });
  return id;
}

export function addFTEdge(source: string, target: string): string | null {
  const net = get().net;
  const ft = net.faultTree;
  if (!ft) return "This net has no fault tree";
  if (source === target) return "An event cannot feed itself";
  const tgt = ft.nodes.find((n) => n.id === target);
  if (tgt && (tgt.type === "basic" || tgt.type === "undeveloped")) return "Basic events have no inputs; connect from the event up to a gate";
  if (ft.edges.some((e) => e.source === source && e.target === target)) return "Those are already connected";
  const id = newId("e");
  edit((n) => ({ ...n, faultTree: { ...n.faultTree!, edges: [...n.faultTree!.edges, { id, source, target }] } }));
  set({ selection: [id] });
  return null;
}

export function updateFTNode(id: string, patch: Partial<FTNode>, coalesce?: string) {
  edit((net) => ({ ...net, faultTree: { ...net.faultTree!, nodes: net.faultTree!.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) } }), coalesce);
}

/** "An inhibitor arc", "a read arc". */
const anArc = (kind: ArcKind) => `${/^[aeiou]/.test(kind) ? "An" : "A"} ${kind} arc`;

/** Add an arc; returns an error message if the arc is not allowed. */
export function addArc(source: string, target: string, points: Point[] = [], kindOverride?: ArcKind): string | null {
  const s = get();
  const net = s.net;
  if (isFaultTree(net.netClass)) return addFTEdge(source, target);
  const fromPlace = isPlace(net, source);
  const toPlace = isPlace(net, target);
  if (fromPlace === toPlace) return net.netClass === "freestyle" ? addFreeArc(source, target, points) : "Arcs must join a place and a transition";
  const kind = kindOverride ?? s.arcKind;
  if (kind !== "normal" && !fromPlace) return `${anArc(kind)} must go from a place to a transition`;
  if (kind === "modifier" && !arcKindsFor(net.netClass).includes("modifier")) return "Modifier arcs need a stochastic, continuous or hybrid net";
  // A P/T net becomes an extended net instead (below); other classes refuse kinds they don't have.
  if (net.netClass !== "pt" && !arcKindsFor(net.netClass).includes(kind))
    return `${kind[0].toUpperCase()}${kind.slice(1)} arcs are not allowed in this net class (allowed: ${arcKindsFor(net.netClass).join(", ")})`;
  const existing = net.arcs.find((a) => a.source === source && a.target === target && a.kind === kind);
  if (existing) {
    // Drawing the same arc again means "change this arc": select it and edit its weight or inscription.
    set({ selection: [existing.id], inlineEdit: hasInscription(kind, net.netClass) ? { id: existing.id, field: "inscription" } : null });
    return null;
  }
  const id = newId("a");
  // A reset or modifier arc means the whole place, unless it names colours.
  const defaultInscription = kind === "reset" || kind === "modifier" ? "" : isColoured(net.netClass) ? defaultColouredInscription(net, fromPlace ? source : target) : "1";
  edit((n) => ({
    ...n,
    netClass: kind !== "normal" && !allowsExtendedArcs(n.netClass) ? "xpt" : n.netClass,
    arcs: [...n.arcs, { id, source, target, kind, inscription: defaultInscription, points: points.length ? points : undefined }],
  }));
  if (kind !== "normal" && !allowsExtendedArcs(net.netClass)) toast("Switched to an extended net to allow this arc type");
  set({ selection: [id] });
  return null;
}

function addFreeArc(source: string, target: string, points: Point[]): string | null {
  const id = newId("a");
  edit((n) => ({ ...n, arcs: [...n.arcs, { id, source, target, kind: "normal", inscription: "", points: points.length ? points : undefined }] }));
  set({ selection: [id] });
  return null;
}

function defaultColouredInscription(net: Net, placeId: string): string {
  const p = net.places.find((x) => x.id === placeId);
  const cs = p?.colourSet ?? "Dot";
  const decl = net.declarations.colourSets.find((c) => c.name === cs);
  if (!decl || decl.type === "dot") return "dot";
  const v = net.declarations.variables.find((x) => x.colourSet === cs);
  return v?.name ?? "";
}

/**
 * Create a node of the opposite kind at `at`, connected from `fromId`.
 * Used when an arc is dragged from a node and dropped on empty canvas.
 */
export function addConnectedNode(fromId: string, at: Point): void {
  const net = get().net;
  if (isFaultTree(net.netClass)) {
    // Dropping below a gate adds a basic event feeding it; above, a gate it feeds.
    const from = net.faultTree!.nodes.find((n) => n.id === fromId);
    if (!from) return;
    const below = at.y > from.y;
    const id = addFTNode(below ? "basic" : "or", at.x, at.y);
    if (below) addFTEdge(id, fromId);
    else addFTEdge(fromId, id);
    return;
  }
  const fromPlace = isPlace(net, fromId);
  const id = fromPlace ? addTransition(at.x, at.y) : addPlace(at.x, at.y);
  const s = get();
  const kind = fromPlace ? s.arcKind : "normal";
  const err = addArc(fromId, id, [], kind);
  if (err) toast(err, "error");
  set({ selection: [id] });
}

// ---------- updating ----------

/** What logical (fusion) places of one name share: the firing rule reads them from one slot. */
const LOGICAL_SHARED = ["marking", "capacity", "colourSet"] as const;

/**
 * Keep logical places consistent after the places `ids` changed: a shared field edited on one copy
 * goes to every copy, and a place that has just become logical takes the group's values (otherwise
 * whichever copy comes first in the file would silently decide the marking).
 */
function syncLogical(before: Net, after: Net, ids: Set<string>): Net {
  const old = new Map(before.places.map((p) => [p.id, p]));
  let places = after.places;
  for (const id of ids) {
    const p = places.find((x) => x.id === id);
    if (!p?.logical || p.coarse) continue;
    const prev = old.get(id);
    const group = places.filter((x) => x.id !== id && x.logical && !x.coarse && x.name === p.name);
    if (!group.length) continue;
    if (!prev?.logical) {
      const g = group[0];
      places = places.map((x) => (x.id === id ? { ...x, marking: g.marking, capacity: g.capacity, colourSet: g.colourSet } : x));
      continue;
    }
    const changed = LOGICAL_SHARED.filter((k) => prev[k] !== p[k]);
    if (!changed.length) continue;
    const shared: Partial<Place> = {};
    for (const k of changed) (shared as Record<string, unknown>)[k] = p[k];
    const gids = new Set(group.map((x) => x.id));
    places = places.map((x) => (gids.has(x.id) ? { ...x, ...shared } : x));
  }
  return places === after.places ? after : { ...after, places };
}

export function updatePlace(id: string, patch: Partial<Place>, coalesce?: string) {
  edit((net) => syncLogical(net, { ...net, places: net.places.map((p) => (p.id === id ? { ...p, ...patch } : p)) }, new Set([id])), coalesce);
}

export function updateTransition(id: string, patch: Partial<Transition>, coalesce?: string) {
  edit((net) => ({ ...net, transitions: net.transitions.map((t) => (t.id === id ? { ...t, ...patch } : t)) }), coalesce);
}

export function updateArc(id: string, patch: Partial<Arc>, coalesce?: string) {
  edit((net) => {
    const arcs = net.arcs.map((a) => (a.id === id ? { ...a, ...patch } : a));
    const needsXpt = !allowsExtendedArcs(net.netClass) && arcs.some((a) => a.kind !== "normal");
    return { ...net, arcs, netClass: needsXpt ? "xpt" : net.netClass };
  }, coalesce);
}

/** A change for several elements: the same fields for all, or worked out for each one. */
type Patch<T> = Partial<T> | ((x: T) => Partial<T>);
const patched = <T,>(x: T, patch: Patch<T>): T => ({ ...x, ...(typeof patch === "function" ? patch(x) : patch) });

/** Change several places in one undo step (the properties panel's multi-edit). */
export function updatePlaces(ids: string[], patch: Patch<Place>, coalesce?: string) {
  const idSet = new Set(ids);
  edit((net) => syncLogical(net, { ...net, places: net.places.map((p) => (idSet.has(p.id) ? patched(p, patch) : p)) }, idSet), coalesce);
}

export function updateTransitions(ids: string[], patch: Patch<Transition>, coalesce?: string) {
  const idSet = new Set(ids);
  edit((net) => ({ ...net, transitions: net.transitions.map((t) => (idSet.has(t.id) ? patched(t, patch) : t)) }), coalesce);
}

export function updateArcs(ids: string[], patch: Patch<Arc>, coalesce?: string) {
  const idSet = new Set(ids);
  edit((net) => {
    const arcs = net.arcs.map((a) => (idSet.has(a.id) ? patched(a, patch) : a));
    const needsXpt = !allowsExtendedArcs(net.netClass) && arcs.some((a) => a.kind !== "normal");
    return { ...net, arcs, netClass: needsXpt ? "xpt" : net.netClass };
  }, coalesce);
}

export function updateNote(id: string, patch: Partial<Note>, coalesce?: string) {
  edit((net) => ({ ...net, notes: (net.notes ?? []).map((n) => (n.id === id ? { ...n, ...patch } : n)) }), coalesce);
}

export function updateNet(patch: Partial<Net>, coalesce?: string) {
  edit((net) => ({ ...net, ...patch }), coalesce);
}

/** Rename any element; returns false if the id is unknown. */
export function renameElement(id: string, name: string) {
  const net = get().net;
  if (net.places.some((p) => p.id === id)) updatePlace(id, { name });
  else if (net.transitions.some((t) => t.id === id)) updateTransition(id, { name });
  else if (net.faultTree?.nodes.some((n) => n.id === id)) updateFTNode(id, { name });
}

/** Add or remove tokens on a place (P/T style nets). */
export function adjustTokens(id: string, delta: number, coalesce = `tokens-${id}`) {
  const p = get().net.places.find((x) => x.id === id);
  if (!p) return;
  if (isColoured(get().net.netClass)) {
    toast("Edit coloured markings in the properties panel");
    return;
  }
  const cur = Number(p.marking.trim() || 0);
  if (!Number.isFinite(cur)) {
    toast("This marking is an expression; edit it in the properties panel");
    return;
  }
  const next = Math.max(0, cur + delta);
  updatePlace(id, { marking: next ? String(Math.round(next * 1e9) / 1e9) : "" }, coalesce);
}

export function setColor(ids: string[], color: string | undefined) {
  const idSet = new Set(ids);
  edit((net) => ({
    ...net,
    places: net.places.map((p) => (idSet.has(p.id) ? { ...p, color } : p)),
    transitions: net.transitions.map((t) => (idSet.has(t.id) ? { ...t, color } : t)),
    arcs: net.arcs.map((a) => (idSet.has(a.id) ? { ...a, color } : a)),
    notes: net.notes?.map((n) => (idSet.has(n.id) ? { ...n, color } : n)),
    faultTree: net.faultTree && { ...net.faultTree, nodes: net.faultTree.nodes.map((n) => (idSet.has(n.id) ? { ...n, color } : n)) },
  }));
}

export function moveSelection(ids: string[], dx: number, dy: number, coalesce: string) {
  const idSet = new Set(ids);
  // Nothing to move (only arcs selected, or no distance): no undo step and no unsaved change.
  const cur = get().net;
  if ((!dx && !dy) || ![...cur.places, ...cur.transitions, ...(cur.notes ?? []), ...(cur.faultTree?.nodes ?? [])].some((n) => idSet.has(n.id))) return;
  edit(
    (net) => ({
      ...net,
      places: net.places.map((p) => (idSet.has(p.id) ? { ...p, x: p.x + dx, y: p.y + dy } : p)),
      transitions: net.transitions.map((t) => (idSet.has(t.id) ? { ...t, x: t.x + dx, y: t.y + dy } : t)),
      notes: net.notes?.map((n) => (idSet.has(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n)),
      faultTree: net.faultTree && {
        nodes: net.faultTree.nodes.map((n) => (idSet.has(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n)),
        edges: net.faultTree.edges,
      },
      arcs: net.arcs.map((a) =>
        a.points && idSet.has(a.source) && idSet.has(a.target) ? { ...a, points: a.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) } : a,
      ),
    }),
    coalesce,
  );
}

export function snapSelection(ids: string[]) {
  if (!get().snapToGrid || readOnly()) return;
  const idSet = new Set(ids);
  const s = (v: number) => snap(v, true);
  const net = get().net;
  set({
    net: {
      ...net,
      places: net.places.map((p) => (idSet.has(p.id) ? { ...p, x: s(p.x), y: s(p.y) } : p)),
      transitions: net.transitions.map((t) => (idSet.has(t.id) ? { ...t, x: s(t.x), y: s(t.y) } : t)),
      faultTree: net.faultTree && { ...net.faultTree, nodes: net.faultTree.nodes.map((n) => (idSet.has(n.id) ? { ...n, x: s(n.x), y: s(n.y) } : n)) },
    },
  });
}

/** Reconnect one end of an arc to another node. */
export function reconnectArc(arcId: string, end: "source" | "target", nodeId: string): string | null {
  const net = get().net;
  const arc = net.arcs.find((a) => a.id === arcId);
  if (!arc) return null;
  const next = { ...arc, [end]: nodeId };
  if (isPlace(net, next.source) === isPlace(net, next.target) && net.netClass !== "freestyle") return "Arcs must join a place and a transition";
  if (next.kind !== "normal" && !isPlace(net, next.source)) return `${anArc(next.kind)} must start at a place`;
  updateArc(arcId, { [end]: nodeId, points: undefined });
  return null;
}

export function reverseArc(arcId: string) {
  const arc = get().net.arcs.find((a) => a.id === arcId);
  if (!arc) return;
  if (arc.kind !== "normal") {
    toast(`${anArc(arc.kind)} must start at a place, so it can't be reversed`, "error");
    return;
  }
  updateArc(arcId, { source: arc.target, target: arc.source, points: arc.points?.slice().reverse() });
}

export function deleteSelection() {
  const s = get();
  const ids = descendants(s.net, new Set(s.selection));
  if (!ids.size) return;
  edit((net) => ({
    ...net,
    places: net.places.filter((p) => !ids.has(p.id)),
    transitions: net.transitions.filter((t) => !ids.has(t.id)),
    arcs: net.arcs.filter((a) => !ids.has(a.id) && !ids.has(a.source) && !ids.has(a.target)),
    notes: net.notes?.filter((n) => !ids.has(n.id)),
    faultTree: net.faultTree && {
      nodes: net.faultTree.nodes.filter((n) => !ids.has(n.id)),
      edges: net.faultTree.edges.filter((e) => !ids.has(e.id) && !ids.has(e.source) && !ids.has(e.target)),
    },
  }));
  set({ selection: [] });
}

export function selectAll() {
  const s = get();
  const net = s.net;
  set({
    selection: [
      ...onPage(net.places, s.page).map((p) => p.id),
      ...onPage(net.transitions, s.page).map((t) => t.id),
      ...onPage(net.notes ?? [], s.page).map((n) => n.id),
      ...onPage(net.faultTree?.nodes ?? [], s.page).map((n) => n.id),
    ],
  });
}

let clipboard: Clipboard | null = null;

export function copySelection() {
  const s = get();
  // A subnet is copied with everything inside it, as deleting it deletes its contents.
  const ids = descendants(s.net, new Set(s.selection));
  const places = s.net.places.filter((p) => ids.has(p.id));
  const transitions = s.net.transitions.filter((t) => ids.has(t.id));
  const notes = (s.net.notes ?? []).filter((n) => ids.has(n.id));
  const ftNodes = (s.net.faultTree?.nodes ?? []).filter((n) => ids.has(n.id));
  const nodeIds = new Set([...places, ...transitions].map((n) => n.id));
  const arcs = s.net.arcs.filter((a) => nodeIds.has(a.source) && nodeIds.has(a.target));
  const ftIds = new Set(ftNodes.map((n) => n.id));
  const ftEdges = (s.net.faultTree?.edges ?? []).filter((e) => ftIds.has(e.source) && ftIds.has(e.target));
  if (!places.length && !transitions.length && !notes.length && !ftNodes.length) return false;
  clipboard = { netClass: s.net.netClass, places, transitions, arcs, notes, ftNodes, ftEdges };
  lastPasteAt = null;
  return true;
}

export function cutSelection() {
  if (copySelection()) deleteSelection();
}

/**
 * A readable name for a copy: `name_2`, `name_3`, ... whichever is free first. A copy of a copy
 * (`P0_2` while `P0` exists) counts on from the original rather than growing `P0_2_2`.
 */
export function copyName(name: string, used: Set<string>): string {
  if (!used.has(name)) return name;
  const m = /^(.*)_(\d+)$/.exec(name);
  const base = m && used.has(m[1]) ? m[1] : name;
  let i = 2;
  while (used.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

/** Where the last paste went, so pasting again without moving the mouse cascades instead of stacking. */
let lastPasteAt: Point | null = null;

/**
 * Paste the clipboard. The copy is centred on the mouse when it is over the canvas (`at`),
 * otherwise it lands `offset` down and right of what was copied.
 */
export function paste(offset = 40, at: Point | null = get().pointer) {
  if (!clipboard) return;
  const map = new Map<string, string>();
  const s = get();
  const net = s.net;
  const page = s.page ?? undefined;
  // Only what this kind of model can hold: Petri net nodes and arcs, or fault tree nodes (notes fit both).
  const ftTarget = isFaultTree(net.netClass);
  const clip: Clipboard = ftTarget
    ? { ...clipboard, places: [], transitions: [], arcs: [] }
    : { ...clipboard, ...asClass(clipboard, clipboard.netClass, net.netClass), ftNodes: [], ftEdges: [] };
  // As when drawing them, a P/T net becomes an extended net for arcs of other kinds. Other classes leave out what they lack.
  const netClass = net.netClass === "pt" && clip.arcs.some((a) => a.kind !== "normal") ? "xpt" : net.netClass;
  const kinds = new Set(arcKindsFor(netClass));
  const unfit = clip.arcs.filter((a) => !kinds.has(a.kind));
  clip.arcs = clip.arcs.filter((a) => kinds.has(a.kind));
  // The topmost copied nodes go on the current page; nodes inside a copied subnet stay inside its copy.
  const copiedIds = new Set([...clip.places, ...clip.transitions].map((n) => n.id));
  const parentOf = (parent: string | undefined) => (parent && copiedIds.has(parent) ? map.get(parent) : page);
  const nodes: Point[] = [...clip.places, ...clip.transitions, ...clip.notes, ...clip.ftNodes].filter(
    (n) => !(n as { parent?: string }).parent || !copiedIds.has((n as { parent?: string }).parent!),
  );
  if (!nodes.length) return;
  let dx = offset;
  let dy = offset;
  if (at && nodes.length && !(lastPasteAt && lastPasteAt.x === at.x && lastPasteAt.y === at.y)) {
    const [x0, x1] = extent(nodes.map((n) => n.x));
    const [y0, y1] = extent(nodes.map((n) => n.y));
    dx = snap(at.x - (x0 + x1) / 2, s.snapToGrid);
    dy = snap(at.y - (y0 + y1) / 2, s.snapToGrid);
  }
  lastPasteAt = at;
  const move = <T extends Point>(p: T): T => ({ ...p, x: p.x + dx, y: p.y + dy });
  const names = new Set([...net.places, ...net.transitions].map((n) => n.name));
  const fresh = (name: string) => {
    const n = copyName(name, names);
    names.add(n);
    return n;
  };
  // New ids first, so that a node can find the copy of the subnet it sits in, whatever the order.
  for (const p of clip.places) map.set(p.id, newId("p"));
  for (const t of clip.transitions) map.set(t.id, newId("t"));
  const places = clip.places.map((p) => {
    // Logical (fusion) places share their marking by name, so a copy keeps it.
    return { ...move(p), id: map.get(p.id)!, name: p.logical ? p.name : fresh(p.name), parent: parentOf(p.parent) };
  });
  const transitions = clip.transitions.map((t) => ({ ...move(t), id: map.get(t.id)!, name: fresh(t.name), parent: parentOf(t.parent) }));
  const arcs = clip.arcs.map((a) => ({
    ...a,
    id: newId("a"),
    source: map.get(a.source)!,
    target: map.get(a.target)!,
    points: a.points?.map(move),
  }));
  const notes = clip.notes.map((n) => ({ ...move(n), id: newId("n"), parent: parentOf(n.parent) }));
  const ftNames = new Set((net.faultTree?.nodes ?? []).map((n) => n.name));
  const ftNodes = clip.ftNodes.map((n) => {
    const id = newId("f");
    map.set(n.id, id);
    const name = copyName(n.name, ftNames);
    ftNames.add(name);
    return { ...move(n), id, name, parent: page };
  });
  const ftEdges = clip.ftEdges.map((e) => ({
    ...e,
    id: newId("e"),
    source: map.get(e.source)!,
    target: map.get(e.target)!,
    points: e.points?.map(move),
  }));
  const done = edit((n) => ({
    ...n,
    netClass,
    places: [...n.places, ...places],
    transitions: [...n.transitions, ...transitions],
    arcs: [...n.arcs, ...arcs],
    notes: notes.length ? [...(n.notes ?? []), ...notes] : n.notes,
    faultTree:
      ftNodes.length && n.faultTree ? { ...n.faultTree, nodes: [...n.faultTree.nodes, ...ftNodes], edges: [...n.faultTree.edges, ...ftEdges] } : n.faultTree,
  }));
  if (!done) return;
  if (unfit.length) toast(`Pasted without ${unfit.length === 1 ? "one arc" : `${unfit.length} arcs`} of a kind that this net does not have (${[...new Set(unfit.map((a) => a.kind))].join(", ")})`, "error");
  else if (netClass !== net.netClass) toast("Switched to an extended net to allow these arc types");
  // The next paste cascades from this copy; what this model could not take stays as it was.
  if (ftTarget) clipboard = { ...clipboard, notes, ftNodes, ftEdges };
  else if (clipboard.netClass === net.netClass) clipboard = { ...clipboard, places, transitions, arcs, notes };
  set({ selection: [...places, ...transitions, ...notes, ...ftNodes].filter((n) => (n.parent ?? undefined) === page).map((n) => n.id) });
}

export function duplicateSelection() {
  if (copySelection()) paste(30, null);
}

// ---------- alignment ----------

type Positioned = { id: string; x: number; y: number };

function selectedPositioned(): Positioned[] {
  const s = get();
  const ids = new Set(s.selection);
  return [
    ...s.net.places,
    ...s.net.transitions,
    ...(s.net.notes ?? []),
    ...(s.net.faultTree?.nodes ?? []),
  ].filter((n) => ids.has(n.id));
}

function setPositions(pos: Map<string, Point>, coalesce?: string) {
  const upd = <T extends Positioned>(n: T): T => (pos.has(n.id) ? { ...n, ...pos.get(n.id)! } : n);
  edit(
    (net) => ({
      ...net,
      places: net.places.map(upd),
      transitions: net.transitions.map(upd),
      notes: net.notes?.map(upd),
      faultTree: net.faultTree && { ...net.faultTree, nodes: net.faultTree.nodes.map(upd) },
    }),
    coalesce,
  );
}

export type AlignMode = "left" | "centerX" | "right" | "top" | "centerY" | "bottom" | "distributeX" | "distributeY";

export function alignSelection(mode: AlignMode) {
  const nodes = selectedPositioned();
  if (nodes.length < 2) return;
  const [minX, maxX] = extent(nodes.map((n) => n.x));
  const [minY, maxY] = extent(nodes.map((n) => n.y));
  const pos = new Map<string, Point>();
  if (mode === "distributeX" || mode === "distributeY") {
    const key = mode === "distributeX" ? "x" : "y";
    const sorted = [...nodes].sort((a, b) => a[key] - b[key]);
    const lo = sorted[0][key];
    const hi = sorted[sorted.length - 1][key];
    sorted.forEach((n, i) => pos.set(n.id, { x: key === "x" ? lo + ((hi - lo) * i) / (sorted.length - 1) : n.x, y: key === "y" ? lo + ((hi - lo) * i) / (sorted.length - 1) : n.y }));
  } else {
    for (const n of nodes) {
      const x = mode === "left" ? minX : mode === "right" ? maxX : mode === "centerX" ? (minX + maxX) / 2 : n.x;
      const y = mode === "top" ? minY : mode === "bottom" ? maxY : mode === "centerY" ? (minY + maxY) / 2 : n.y;
      pos.set(n.id, { x, y });
    }
  }
  setPositions(pos);
}

export function applyLayout(pos: Map<string, Point>, bends?: Map<string, Point[]>): boolean {
  const done = edit((net) => {
    // Laid-out nodes get their labels back in the default spot.
    const upd = <T extends Positioned>(n: T): T => (pos.has(n.id) ? { ...n, ...pos.get(n.id)!, labelOffset: undefined } : n);
    return {
      ...net,
      places: net.places.map(upd),
      transitions: net.transitions.map(upd),
      faultTree: net.faultTree && { ...net.faultTree, nodes: net.faultTree.nodes.map(upd) },
      arcs: net.arcs.map((a) => (bends?.has(a.id) ? { ...a, points: bends.get(a.id)!.length ? bends.get(a.id) : undefined } : pos.has(a.source) || pos.has(a.target) ? { ...a, points: undefined } : a)),
    };
  });
  if (done) requestFit();
  return done;
}

// ---------- net class ----------

type Parts = Pick<Net, "places" | "transitions" | "arcs">;

/** Places, transitions and arcs of a net of the class `from`, with what they need in a net of the class `to`. */
function asClass(parts: Parts, from: NetClass, to: NetClass): Parts {
  let { places, transitions, arcs } = parts;
  if (from === to) return { places, transitions, arcs };
  const plainNumber = (text: string) => /^\s*[\d.]*\s*$/.test(text);
  const wasCol = isColoured(from);
  const nowCol = isColoured(to);
  if (nowCol && !wasCol) places = places.map((p) => ({ ...p, colourSet: p.colourSet ?? "Dot" }));
  if (!nowCol && wasCol) {
    places = places.map((p) => ({ ...p, colourSet: undefined, marking: plainNumber(p.marking) ? p.marking : "" }));
    arcs = arcs.map((a) => ({ ...a, inscription: plainNumber(a.inscription) ? a.inscription : "1" }));
    transitions = transitions.map((t) => ({ ...t, guard: undefined }));
  }
  const kind = defaultTransitionKind(to);
  const base = timeBase(to);
  transitions = transitions.map((t) => ({
    ...t,
    kind: kind && (!t.kind || (base === "continuous" ? true : t.kind === "continuous" && base !== "hybrid")) ? kind : base ? t.kind : undefined,
    rate: kind && !t.rate ? "MassAction(1)" : t.rate,
    interval: to === "timed" && !t.interval ? ["0", "inf"] : t.interval,
    sound: to === "music" && !t.sound ? { note: "C4", duration: 0.3, instrument: "piano" } : t.sound,
  }));
  // Only a hybrid net has places of both sorts.
  if (base === "continuous") places = places.map((p) => ({ ...p, continuous: true }));
  else if (base !== "hybrid") places = places.map((p) => ({ ...p, continuous: undefined }));
  return { places, transitions, arcs };
}

export function setNetClass(netClass: NetClass) {
  const net = get().net;
  if (net.netClass === netClass) return;
  if (locked() || !classOffered(netClass)) return;
  if (!allowsExtendedArcs(netClass) && net.arcs.some((a) => a.kind !== "normal")) {
    toast("Remove read, inhibitor, reset, equal and modifier arcs before switching to a P/T net", "error");
    return;
  }
  if (!arcKindsFor(netClass).includes("modifier") && net.arcs.some((a) => a.kind === "modifier")) {
    toast("Modifier arcs only exist in stochastic, continuous and hybrid nets; remove them first", "error");
    return;
  }
  if (isFaultTree(netClass) !== isFaultTree(net.netClass)) {
    toast("Fault trees and Petri nets are different kinds of models; start a new file instead (File > New)", "error");
    return;
  }
  edit((n) => {
    let declarations = n.declarations;
    // Places get the Dot set, so it must exist even when other colour sets were kept.
    if (isColoured(netClass) && !isColoured(n.netClass) && !declarations.colourSets.some((c) => c.name === "Dot"))
      declarations = { ...declarations, colourSets: [{ name: "Dot", type: "dot" }, ...declarations.colourSets] };
    return { ...n, ...asClass(n, n.netClass, netClass), netClass, declarations, modulus: netClass === "modulo" ? n.modulus ?? 2 : n.modulus };
  });
  // A P/T net keeps the chosen kind: drawing a read arc there turns it into an extended net (as documented).
  if (netClass !== "pt" && !arcKindsFor(netClass).includes(get().arcKind)) set({ arcKind: "normal" });
}

export function loadNet(net: Net, fileName: string | null, filePath: string | null = null, fileHandle: unknown = null) {
  stopSimulation();
  // The tool and the arc kind chosen in the previous model may not exist in this one (a gate, or a reset arc in an APN).
  const tool = get().tool === "note" ? "note" : "select";
  set({ net, fileName, filePath, fileHandle, dirty: false, opened: get().opened + 1, past: [], future: [], selection: [], page: null, dialog: null, tool, arcKind: "normal", inlineEdit: null, contextMenu: null, highlight: [], ftFailed: [], fitRequest: get().fitRequest + 1 });
}

/** Whether the chosen edition offers this net class; if not, says so. */
export function classOffered(netClass: NetClass): boolean {
  if (classInEdition(netClass, get().edition)) return true;
  toast(`${NET_CLASS_LABELS[netClass]} is part of the Experimental edition (Help > Edition)`, "error");
  return false;
}

export function newNet(netClass: NetClass) {
  const net = emptyNet(netClass);
  // An APN starts with the users' colour set of the thesis figures, BW = {b, w}, and a mode variable.
  if (netClass === "apn")
    net.declarations = { ...net.declarations, colourSets: [...net.declarations.colourSets, { name: "BW", type: "enum", values: ["b", "w"] }], variables: [{ name: "x", colourSet: "BW" }] };
  loadNet(net, null);
}

/** The model was written to a file, as it was in the state `written` when that began. */
export function markSaved(fileName: string, filePath: string | null, fileHandle: unknown = get().fileHandle, written: Pick<State, "net" | "opened"> = get()) {
  const s = get();
  // Another model has been opened since then, which must not be saved over this file.
  if (s.opened !== written.opened) return;
  set({ dirty: s.net !== written.net, fileName, filePath, fileHandle });
}

export function requestFit() {
  set({ fitRequest: get().fitRequest + 1 });
}

// ---------- token game ----------

function canTokenGame(net: Net): string | null {
  if (net.netClass === "freestyle") return "Freestyle nets have no firing rules";
  if (isFaultTree(net.netClass)) return "Fault trees are analysed, not simulated with tokens; see the Fault tree tab";
  return null;
}

export function startSimulation() {
  if (locked()) return;
  const net = get().net;
  const why = canTokenGame(net);
  if (why) {
    toast(why, "error");
    return;
  }
  const cn = compiled(net);
  const errors = cn.problems.filter((p) => p.severity === "error");
  if (!errors.length && isAmbient(net.netClass)) errors.push(...ambientErrors(net));
  if (errors.length) {
    set({ panel: "problems", bottomOpen: true });
    toast(`Fix ${errors.length} problem${errors.length > 1 ? "s" : ""} before simulating`, "error");
    return;
  }
  let timed: TimedState | undefined;
  if (net.netClass === "timed") {
    try {
      timed = timedInit(net);
    } catch (e) {
      toast((e as Error).message, "error");
      return;
    }
  }
  set({
    mode: "simulate",
    sim: [{ marking: initialMarking(cn), label: "Initial marking", timed }],
    simIndex: 0,
    trailFrom: 0,
    selection: [],
    panel: "simulation",
    // On phones the panel would hide most of the net: it stays as it was, its tab ready to open.
    bottomOpen: smallScreenNow() ? get().bottomOpen : true,
    tool: "select",
    contextMenu: null,
    inlineEdit: null,
  });
}

export function stopSimulation() {
  set({ mode: "edit", sim: [], simIndex: 0, running: false, bindingPicker: null });
}

export function currentMarking(): Marking | null {
  const s = get();
  return s.mode === "simulate" ? s.sim[s.simIndex]?.marking ?? null : null;
}

/** The history of the token game keeps this many steps, so that a run left alone does not fill the memory. */
const MOST_STEPS = 20_000;

/** How many steps led to an entry of the history. */
export function stepNumber(sim: SimStep[], index: number): number {
  return sim[index]?.no ?? index;
}

/** Put a step after the current one. Later steps are dropped, and a trail that started among them restarts here. */
export function addStep(step: SimStep) {
  const s = get();
  let sim = [...s.sim.slice(0, s.simIndex + 1), { ...step, no: stepNumber(s.sim, s.simIndex) + 1 }];
  let trailFrom = Math.min(s.trailFrom, s.simIndex);
  if (sim.length > MOST_STEPS) {
    // The initial marking stays, and the newer half of the steps.
    const dropped = MOST_STEPS / 2;
    sim = [sim[0], ...sim.slice(dropped + 1)];
    trailFrom = Math.max(0, trailFrom - dropped);
  }
  set({ sim, simIndex: sim.length - 1, trailFrom, bindingPicker: null });
}

type FireListener = (transition: Transition) => void;
const fireListeners = new Set<FireListener>();
export function onFire(l: FireListener) {
  fireListeners.add(l);
  return () => {
    fireListeners.delete(l);
  };
}

/** Fire a transition in the token game; returns whether it did. */
export function fireTransition(transitionId: string, binding: Binding): boolean {
  const s = get();
  const cn = compiled(s.net);
  const t = cn.transitions.find((x) => x.id === transitionId);
  const M = currentMarking();
  if (!t || !M) return false;
  try {
    const label = `${t.name}${showBinding(binding) ? " " + showBinding(binding) : ""}`;
    const ts = s.sim[s.simIndex]?.timed;
    let step: SimStep;
    if (ts) {
      const nt = timedFire(ts, t.index, binding);
      step = { marking: nt.marking, label: `${label} at t=${fmtTime(nt.time)}`, transitionId, timed: nt };
    } else step = { marking: fire(cn, t.index, binding, M), label, transitionId };
    addStep(step);
    const tr = s.net.transitions.find((x) => x.id === transitionId);
    if (tr) fireListeners.forEach((l) => l(tr));
    return true;
  } catch (e) {
    toast((e as Error).message, "error");
    return false;
  }
}

export function simGoto(index: number) {
  const s = get();
  if (index < 0 || index >= s.sim.length) return;
  set({ simIndex: index, bindingPicker: null });
}

/** Write the current simulation marking back into the net as its initial marking. */
export function adoptMarking() {
  if (locked()) return;
  const s = get();
  const M = currentMarking();
  if (!M) return;
  const cn = compiled(s.net);
  const text = (slot: number) => (cn.coloured ? M[slot].toString() : M[slot].size ? String(M[slot].size) : "");
  const slots = new Map(cn.places.map((p) => [p.id, p.slot]));
  const net = { ...s.net, places: s.net.places.map((p) => (slots.has(p.id) ? { ...p, marking: text(slots.get(p.id)!) } : p)) };
  set({ mode: "edit" });
  edit(() => net);
  // A timed net restarts its clocks too: time 0, every enabled transition newly enabled.
  let timed: TimedState | undefined;
  if (s.sim[s.simIndex]?.timed) {
    try {
      timed = timedInit(get().net);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  set({ mode: "simulate", sim: [{ marking: timed?.marking ?? M, label: "Initial marking", timed }], simIndex: 0, trailFrom: 0 });
  toast("Current marking saved as the initial marking");
}

export function fmtTime(t: number): string {
  return Number.isInteger(t) ? String(t) : String(Math.round(t * 1e6) / 1e6);
}

/** Timed nets: let time pass in the token game. With no argument, waits until something can fire. */
export function advanceTime(d?: number) {
  const s = get();
  const ts = s.sim[s.simIndex]?.timed;
  if (!ts) return;
  const info = timedEnabled(ts);
  const delay = d ?? info.minDelay;
  if (!Number.isFinite(delay)) {
    toast("Nothing is enabled, so waiting changes nothing");
    return;
  }
  try {
    const nt = timedDelay(ts, delay);
    addStep({ marking: nt.marking, label: `wait ${fmtTime(delay)} → t=${fmtTime(nt.time)}`, timed: nt });
  } catch (e) {
    toast((e as Error).message, "error");
  }
}

export { timedEnabled };

// ---------- edition ----------

/**
 * In the Production edition, a model of a class the edition hides (a fault tree, a fuzzy net…) opens
 * read-only: it can be viewed, exported and printed, but not edited, simulated or changed to another class.
 */
export function readOnly(s: Pick<State, "edition" | "net"> = get()): boolean {
  return !classInEdition(s.net.netClass, s.edition);
}

export function readOnlyText(netClass: NetClass): string {
  return `This ${NET_CLASS_LABELS[netClass]} model is read-only in the Production edition. Switch to the Experimental edition (Help > Edition) to edit it and use all its features.`;
}

let lockedToastAt = 0;
/** True (and says why, at most every few seconds, so a drag does not repeat it) when the model is read-only. */
function locked(): boolean {
  if (!readOnly()) return false;
  const now = Date.now();
  if (now - lockedToastAt > 3000) {
    lockedToastAt = now;
    toast(readOnlyText(get().net.netClass), "error");
  }
  return true;
}

/** Switch between the Production and Experimental editions (Help > Edition). */
export function setEdition(edition: Edition) {
  if (get().edition === edition) return;
  const s = get();
  // Leave the token game of a model that becomes read-only.
  if (edition === "production" && s.mode === "simulate" && !classInEdition(s.net.netClass, edition)) stopSimulation();
  set({ edition });
  const netClass = get().net.netClass;
  if (edition === "production" && !classInEdition(netClass, edition)) toast(`Production edition. This ${NET_CLASS_LABELS[netClass]} model is read-only here.`);
  else toast(edition === "production" ? "Production edition: Petri nets, time and rates, and ambient nets" : "Experimental edition: every net class and tool");
}
