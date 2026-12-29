import React, { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { FTNodeType, Point, disabledReasons, enabledBindings, hasInscription, initialMarking, isFaultTree, isPlace, showTokens } from "@pns/core";
import { CSS_PALETTE, NetDrawing, useLayoutStableNet } from "./NetDrawing";
import { GRID, PLACE_R, arcPath, boundaryPoint, cullBox, distToSegment, edgePan, ftSize, labelCutoff, netBounds, pageView, shapeOf, snap, transSize } from "./geometry";
import {
  Tool,
  addArc,
  addConnectedNode,
  addFTEdge,
  addFTNode,
  addNote,
  addPlace,
  addTransition,
  compiled,
  problemsOf,
  currentMarking,
  edit,
  endCoalesce,
  enterPage,
  fireTransition,
  moveSelection,
  reconnectArc,
  requestFit,
  select,
  simGoto,
  snapSelection,
  timedEnabled,
  toast,
  updateArc,
  updatePlace,
  updateTransition,
  useStore,
} from "./store";
import { InlineEditor, commitInlineEdit } from "./InlineEditor";
import { ContextMenu } from "./ContextMenu";
import { Minimap } from "./Minimap";
import { Breadcrumbs, SelectionBar } from "./Overlays";
import { SimControls } from "./Toolbar";
import { propsDocked, useCoarsePointer, useScreenClass } from "./responsive";
import { PropsPeek } from "./PropsSheet";
import { blockingInhibitors, enabledAt, isAmbientNet, useAmbient } from "./ambient";
import { StepPicker, StepTray, ambientTransitionClick } from "./AmbientSim";
import { tokenTrail } from "./trail";

type Drag =
  | { kind: "move"; ids: string[]; last: Point; key: string; moved: boolean; startScreen: Point; slop: number }
  | {
      kind: "pan";
      startScreen: Point;
      startView: { x: number; y: number };
      moved: boolean;
      context: boolean;
      world: Point;
      targetId: string | null;
      /** Touch only: a tap here adds this tool's node; a drag pans instead. */
      placeTool?: Tool;
      /** Touch only: a long press opened the context menu; dragging on now selects an area. */
      long?: boolean;
      touch?: boolean;
    }
  | { kind: "band"; start: Point; current: Point; additive: boolean }
  | { kind: "bend"; arcId: string; index: number; key: string }
  /** Pressed on a segment's midpoint handle: becomes a new bend point once the pointer has moved past the slop. */
  | { kind: "segment"; arcId: string; segment: number; startScreen: Point; slop: number }
  | { kind: "connect"; source: string; start: Point }
  | { kind: "arcend"; arcId: string; end: "source" | "target" }
  | { kind: "label"; id: string; start: Point; orig: Point; key: string }
  | null;

/** MIME type used when dragging a tool from the palette onto the canvas. */
export const TOOL_MIME = "application/x-pns-tool";

/** Add what the tool stands for, if this kind of model has it: only fault trees have events and gates, and nothing else but notes. */
export function placeTool(tool: Tool, p: Point): string | null {
  if (tool === "note") return addNote(p.x, p.y);
  if (isFaultTree(useStore.getState().net.netClass)) return tool.startsWith("ft:") ? addFTNode(tool.slice(3) as FTNodeType, p.x, p.y) : null;
  if (tool === "place") return addPlace(p.x, p.y);
  if (tool === "transition") return addTransition(p.x, p.y);
  return null;
}

export function Canvas() {
  const net = useStore((s) => s.net);
  const page = useStore((s) => s.page);
  const selection = useStore((s) => s.selection);
  const tool = useStore((s) => s.tool);
  const view = useStore((s) => s.view);
  const mode = useStore((s) => s.mode);
  const sim = useStore((s) => s.sim);
  const simIndex = useStore((s) => s.simIndex);
  const fitRequest = useStore((s) => s.fitRequest);
  const snapOn = useStore((s) => s.snapToGrid);
  const inlineEdit = useStore((s) => s.inlineEdit);
  const highlight = useStore((s) => s.highlight);
  const ftFailed = useStore((s) => s.ftFailed);
  const showMinimap = useStore((s) => s.showMinimap);
  const showTrail = useStore((s) => s.showTrail);
  const trailFrom = useStore((s) => s.trailFrom);

  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag>(null);
  const [band, setBand] = useState<{ a: Point; b: Point } | null>(null);
  const [arcDraft, setArcDraft] = useState<{ source: string; points: Point[]; cursor: Point } | null>(null);
  const arcDraftRef = useRef(arcDraft);
  arcDraftRef.current = arcDraft;
  const [cursor, setCursor] = useState<Point | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const spaceDown = useRef(false);
  const coarse = useCoarsePointer();
  const screen = useScreenClass();
  // Touch gestures: fingers on the canvas, the pinch in progress, the pending long press and the last tap.
  const touches = useRef(new Map<number, Point>());
  const pinch = useRef<{ d0: number; anchor: Point; zoom0: number } | null>(null);
  /** Set from a second finger landing until every finger is lifted: nothing but the pinch runs meanwhile. */
  const gestureLock = useRef(false);
  const longPress = useRef<{ timer: ReturnType<typeof setTimeout>; start: Point; pointerId: number } | null>(null);
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const lastPointerType = useRef("mouse");
  const longPressFired = useRef(false);
  /** The selection before the first finger came down, restored if that finger turns out to start a pinch. */
  const selBeforeTouch = useRef<string[] | null>(null);
  // Edge auto-scroll: the pending animation frame and where the dragging pointer last was.
  const scrollFrame = useRef<number | null>(null);
  const lastPointer = useRef<{ clientX: number; clientY: number } | null>(null);
  /** The current render's dragTo, for the animation frames of the edge auto-scroll. */
  const dragToLatest = useRef<(e: { clientX: number; clientY: number }) => void>(() => undefined);
  // The canvas size, for culling. Until it is measured the window's size stands in: the canvas is no bigger.
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));

  useEffect(() => setHover(null), [net, page]);
  const pv = pageView(net, page);
  const vnet = pv.net;
  // While editing, a drag only moves things: keep the compiled net (and the marking and problems drawn from it).
  const stableNet = useLayoutStableNet(net);
  const cn = compiled(mode === "edit" ? stableNet : net);
  const editMarking = useMemo(() => initialMarking(cn), [cn]);
  const marking = mode === "simulate" ? sim[simIndex]?.marking ?? null : editMarking;
  const ambient = isAmbientNet(net);
  const pending = useAmbient((s) => s.pending);
  const enabled = useMemo(() => {
    if (mode !== "simulate" || !marking) return new Set<string>();
    if (ambient) return new Set(enabledAt(net, marking).map((st) => st.transition));
    const ts = sim[simIndex]?.timed;
    if (ts) return new Set(timedEnabled(ts).fireable.map((t) => t.id));
    return new Set(cn.transitions.filter((t) => enabledBindings(cn, t.index, marking).bindings.length > 0).map((t) => t.id));
  }, [mode, marking, cn, sim, simIndex, ambient, net]);
  // Step token game: colour-sensitive inhibitor arcs that block a colour mode right now.
  const blocking = useMemo(() => (ambient && mode === "simulate" && marking ? blockingInhibitors(net, marking) : undefined), [ambient, mode, marking, net]);
  const errorIds = useMemo(() => new Set(problemsOf(mode === "edit" ? stableNet : net).filter((p) => p.severity === "error" && p.elementId).map((p) => p.elementId!)), [cn]);
  // In the step token game the transitions of the step being collected are drawn as selected.
  const selSet = useMemo(() => new Set(mode === "simulate" && ambient ? [...selection, ...pending.map((st) => st.transition)] : selection), [selection, mode, ambient, pending]);
  const hlSet = useMemo(() => new Set(highlight), [highlight]);
  const failedSet = useMemo(() => new Set(ftFailed), [ftFailed]);
  const lastFired = mode === "simulate" ? sim[simIndex]?.transitionIds ?? sim[simIndex]?.transitionId : undefined;
  // Dead: nothing can fire now, and (in timed nets) waiting would not change that.
  const dead = useMemo(() => {
    if (mode !== "simulate" || !marking || enabled.size) return false;
    const ts = sim[simIndex]?.timed;
    return !(ts && Number.isFinite(timedEnabled(ts).minDelay));
  }, [mode, marking, enabled, sim, simIndex]);
  // The red trail of the tokens; in a deadlock the whole route to it is drawn at full strength.
  const trail = useMemo(
    () => (mode === "simulate" && showTrail ? tokenTrail(net, sim, trailFrom, simIndex, dead).strength : undefined),
    [mode, showTrail, net, sim, trailFrom, simIndex, dead],
  );
  // Places (and the subnets holding them) whose tokens are stuck in the deadlock.
  const stuck = useMemo(() => {
    if (!dead || !showTrail || !marking) return undefined;
    const out = new Set<string>();
    const parentOf = new Map([...net.places, ...net.transitions].map((n) => [n.id, n.parent] as const));
    for (const p of cn.places) {
      if (!marking[p.slot]?.size) continue;
      for (let cur: string | undefined = p.id, n = 0; cur && n < 64; cur = parentOf.get(cur), n++) out.add(cur);
    }
    return out;
  }, [dead, showTrail, marking, cn, net]);
  // The same places as a list for the deadlock navigator, with their tokens and the transitions that
  // wait on them (and why each can't fire). Independent of the trail, so it works with it off too.
  const stuckList = useMemo<StuckPlace[]>(() => {
    if (!dead || !marking) return [];
    const placeById = new Map(net.places.map((p) => [p.id, p] as const));
    const transById = new Map(net.transitions.map((t) => [t.id, t] as const));
    const cnTrans = new Map(cn.transitions.map((t) => [t.id, t] as const));
    const pageName = (id: string | undefined) => (id ? (placeById.get(id)?.name ?? transById.get(id)?.name ?? "") : "");
    const seen = new Set<number>();
    const out: StuckPlace[] = [];
    for (const p of cn.places) {
      const m = marking[p.slot];
      if (!m?.size || seen.has(p.slot)) continue;
      seen.add(p.slot);
      const np = placeById.get(p.id);
      if (!np) continue;
      const waiting: StuckPlace["waiting"] = [];
      for (const a of net.arcs) {
        if (a.source !== p.id || waiting.some((w) => w.id === a.target)) continue;
        const t = transById.get(a.target);
        const ct = cnTrans.get(a.target);
        if (!t) continue;
        waiting.push({ id: t.id, name: t.name, why: ct ? disabledReasons(cn, ct.index, marking)[0] ?? "" : "" });
      }
      out.push({ id: p.id, name: p.name, tokens: showTokens(cn, m) || String(m.size), page: pageName(np.parent), waiting });
    }
    return out;
  }, [dead, marking, cn, net]);
  const ft = isFaultTree(net.netClass);

  useEffect(() => {
    if (!fitRequest) return;
    // Wait a frame so the canvas has its final size after a layout change.
    requestAnimationFrame(fit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitRequest]);

  /** How far down the bar of the token game reaches into the canvas. A canvas too low to spare that much ignores it. */
  function barBottom() {
    const r = svgRef.current?.getBoundingClientRect();
    const bar = svgRef.current?.parentElement?.querySelector(".sim-bar")?.getBoundingClientRect();
    return r && bar && bar.bottom - r.top < r.height / 2 ? bar.bottom - r.top : 0;
  }

  /** Is the whole drawing in view on a canvas of this size, below `top`? */
  function allVisible(w: number, h: number, top = 0) {
    const s = useStore.getState();
    const b = netBounds(pageView(s.net, s.page).net, 0);
    const v = s.view;
    if (!b.w && !b.h) return true;
    const x0 = b.x * v.zoom + v.x;
    const y0 = b.y * v.zoom + v.y;
    return x0 >= -1 && y0 >= top - 1 && x0 + b.w * v.zoom <= w + 1 && y0 + b.h * v.zoom <= h + 1;
  }

  function fit() {
    const el = svgRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const top = barBottom();
    const h = r.height - top;
    const s = useStore.getState();
    const b = netBounds(pageView(s.net, s.page).net);
    const zoom = Math.min(1.6, Math.max(0.1, Math.min(r.width / b.w, h / b.h)));
    useStore.setState({ view: { zoom, x: (r.width - b.w * zoom) / 2 - b.x * zoom, y: top + (h - b.h * zoom) / 2 - b.y * zoom } });
    // A jump into another page waits for this fit, then shows its target.
    const then = afterFit;
    afterFit = null;
    then?.();
  }

  // When a panel opens or grows and squeezes the canvas, keep a drawing that was fully in view
  // in view (re-fit), instead of leaving part of it hidden under the panel.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    let prev = el.getBoundingClientRect();
    setSize({ w: prev.width, h: prev.height });
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const shrank = r.height < prev.height - 4 || r.width < prev.width - 4;
      if (shrank && r.width > 0 && r.height > 0 && allVisible(prev.width, prev.height) && !allVisible(r.width, r.height)) fit();
      prev = r;
      setSize({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      stopEdgeScroll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The same goes for the bar of the token game: it must not cover a transition that is there to be clicked.
  useEffect(() => {
    const r = svgRef.current?.getBoundingClientRect();
    if (mode === "simulate" && r && allVisible(r.width, r.height) && !allVisible(r.width, r.height, barBottom())) fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === "Space" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        if (!e.repeat) spacePan.used = false;
        spaceDown.current = true;
      }
      if (e.key === "Escape" && arcDraftRef.current) {
        // Escape cancels the arc being drawn and nothing else: the Arc tool and the selection stay.
        setArcDraft(null);
        e.preventDefault();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") spaceDown.current = false;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  useEffect(() => {
    if (tool !== "arc") setArcDraft(null);
  }, [tool]);

  // Wheel: pan, or zoom with Ctrl/Cmd (and trackpad pinch, which sets ctrlKey).
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = useStore.getState().view;
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect();
        const sx = e.clientX - r.left;
        const sy = e.clientY - r.top;
        const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.002));
        const zoom = Math.min(4, Math.max(0.1, v.zoom * factor));
        const k = zoom / v.zoom;
        useStore.setState({ view: { zoom, x: sx - (sx - v.x) * k, y: sy - (sy - v.y) * k } });
      } else {
        const mul = e.deltaMode === 1 ? 20 : 1;
        useStore.setState({ view: { ...v, x: v.x - (e.shiftKey ? e.deltaY : e.deltaX) * mul, y: v.y - (e.shiftKey ? 0 : e.deltaY) * mul } });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  function toWorld(e: { clientX: number; clientY: number }): Point {
    const r = svgRef.current!.getBoundingClientRect();
    const v = useStore.getState().view;
    return { x: (e.clientX - r.left - v.x) / v.zoom, y: (e.clientY - r.top - v.y) / v.zoom };
  }

  interface Hit {
    id: string;
    kind: string;
    bend?: number;
    handle?: boolean;
    arcEnd?: "source" | "target";
    segment?: number;
    label?: string;
  }

  function hitEl(target: Element | null): Hit | null {
    if (!target) return null;
    const handle = target.closest("[data-handle]");
    if (handle) return { id: handle.getAttribute("data-handle")!, kind: "handle", handle: true };
    const arcEnd = target.closest("[data-arcend]");
    if (arcEnd) return { id: arcEnd.getAttribute("data-arcid")!, kind: "arcend", arcEnd: arcEnd.getAttribute("data-arcend") as "source" | "target" };
    const seg = target.closest("[data-segment]");
    if (seg) return { id: seg.getAttribute("data-arcid")!, kind: "segment", segment: Number(seg.getAttribute("data-segment")) };
    const label = target.closest("[data-label]");
    if (label) return { id: label.getAttribute("data-label")!, kind: "label", label: label.getAttribute("data-label")! };
    const bend = target.closest("[data-bend]");
    const g = target.closest("[data-id]");
    if (!g) return null;
    return { id: g.getAttribute("data-id")!, kind: g.getAttribute("data-kind")!, bend: bend ? Number(bend.getAttribute("data-bend")) : undefined };
  }
  const hit = (e: { target: EventTarget }) => hitEl(e.target as Element);
  /** Hit test by position: needed after pointer capture, when events target the canvas itself. */
  const hitAt = (e: { clientX: number; clientY: number }) => hitEl(document.elementFromPoint(e.clientX, e.clientY));

  /** The node under a screen point, ignoring the drag preview. */
  function nodeAt(e: { clientX: number; clientY: number }): string | null {
    const els = document.elementsFromPoint(e.clientX, e.clientY);
    for (const el of els) {
      const g = el.closest?.("[data-id]");
      const k = g?.getAttribute("data-kind");
      if (g && (k === "place" || k === "transition" || k === "ft")) return g.getAttribute("data-id");
    }
    return null;
  }

  const isNodeKind = (k: string) => k === "place" || k === "transition" || k === "ft";
  const isGhost = (id: string) => id.startsWith("ghost:");

  function cancelLongPress() {
    if (longPress.current) clearTimeout(longPress.current.timer);
    longPress.current = null;
  }

  function screenPoint(q: Point): Point {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: q.x - r.left, y: q.y - r.top };
  }

  /** A second finger turns whatever the first one started into a pinch: zoom and pan together. */
  function startPinch() {
    cancelLongPress();
    stopEdgeScroll();
    const d = drag.current;
    if (d?.kind === "move" && d.moved) {
      snapSelection(d.ids);
      endCoalesce();
    } else if (d?.kind === "bend" || d?.kind === "label") endCoalesce();
    if (!(d?.kind === "move" && d.moved) && selBeforeTouch.current) select(selBeforeTouch.current);
    selBeforeTouch.current = null;
    drag.current = null;
    setBand(null);
    setDropTarget(null);
    if (d?.kind === "connect") setArcDraft(null);
    gestureLock.current = true;
    const [a, b] = [...touches.current.values()];
    const mid = screenPoint({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const v = useStore.getState().view;
    pinch.current = { d0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), anchor: { x: (mid.x - v.x) / v.zoom, y: (mid.y - v.y) / v.zoom }, zoom0: v.zoom };
  }

  function movePinch() {
    const pc = pinch.current;
    if (!pc || touches.current.size < 2) return;
    const [a, b] = [...touches.current.values()];
    const mid = screenPoint({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const zoom = Math.min(4, Math.max(0.1, (pc.zoom0 * Math.hypot(a.x - b.x, a.y - b.y)) / pc.d0));
    useStore.setState({ view: { zoom, x: mid.x - pc.anchor.x * zoom, y: mid.y - pc.anchor.y * zoom } });
  }

  /** Long press with a finger: the context menu, as a right-click would open it. */
  function onLongPress(e: { clientX: number; clientY: number }, h: Hit | null) {
    longPress.current = null;
    if (useStore.getState().mode !== "edit") return;
    const d = drag.current;
    if (d?.kind === "move" && d.moved) return;
    if (d?.kind === "pan" && d.moved) return;
    longPressFired.current = true;
    const r = svgRef.current!.getBoundingClientRect();
    const targetId = h && !isGhost(h.id) && !h.handle ? h.id : null;
    if (targetId && !useStore.getState().selection.includes(targetId)) select([targetId]);
    useStore.setState({ contextMenu: { x: e.clientX - r.left, y: e.clientY - r.top, world: toWorld(e), targetId } });
    lastTap.current = null;
    // On empty canvas, keep the press alive: dragging on selects an area. On a node, the press is over.
    if (d?.kind === "pan") d.long = true;
    else {
      drag.current = null;
      setBand(null);
    }
  }

  function onPointerDown(e: React.PointerEvent) {
    const el = svgRef.current!;
    lastPointerType.current = e.pointerType;
    const touch = e.pointerType === "touch";
    if (mode === "simulate" && useAmbient.getState().picker) useAmbient.setState({ picker: null });
    if (touch) {
      // A primary pointer means no other finger is down: forget any touch whose end went unseen.
      if (e.isPrimary) {
        touches.current.clear();
        pinch.current = null;
        gestureLock.current = false;
      }
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.current.size >= 2) {
        el.setPointerCapture(e.pointerId);
        startPinch();
        return;
      }
      if (gestureLock.current) return;
      selBeforeTouch.current = useStore.getState().selection;
    }
    const p = toWorld(e);
    const h = hit(e);
    const v = useStore.getState().view;
    useStore.setState({ contextMenu: null });
    // Save what was typed: closing the box here would remove it before its blur could save.
    if (inlineEdit) commitInlineEdit();
    longPressFired.current = false;
    // Fingers and pens have no right button: holding still opens the context menu.
    if (e.pointerType !== "mouse" && mode === "edit") {
      cancelLongPress();
      const at = { clientX: e.clientX, clientY: e.clientY };
      longPress.current = { timer: setTimeout(() => onLongPress(at, h), 500), start: { x: e.clientX, y: e.clientY }, pointerId: e.pointerId };
    }

    // A finger on empty canvas pans (or, with a node tool, adds a node when it lifts without moving).
    const creating = tool === "place" || tool === "transition" || tool === "note" || tool.startsWith("ft:");
    if (touch && !h && mode === "edit" && (tool === "select" || creating)) {
      drag.current = {
        kind: "pan",
        startScreen: { x: e.clientX, y: e.clientY },
        startView: { x: v.x, y: v.y },
        moved: false,
        context: false,
        world: p,
        targetId: null,
        placeTool: creating ? tool : undefined,
        touch: true,
      };
      el.setPointerCapture(e.pointerId);
      return;
    }

    if (e.button === 1 || e.button === 2 || spaceDown.current || (mode === "simulate" && !h)) {
      // Space was held to pan, so releasing it shouldn't also start or stop the token game.
      if (spaceDown.current) spacePan.used = true;
      drag.current = {
        kind: "pan",
        startScreen: { x: e.clientX, y: e.clientY },
        startView: { x: v.x, y: v.y },
        moved: false,
        context: e.button === 2,
        world: p,
        targetId: h && !isGhost(h.id) && h.kind !== "handle" ? h.id : null,
        touch,
      };
      el.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;

    if (mode === "simulate") {
      if (h?.kind === "transition") simulateClick(isGhost(h.id) ? h.id.slice(6) : h.id, e);
      return;
    }

    // Connector handle: drag out a new arc.
    if (h?.handle) {
      drag.current = { kind: "connect", source: h.id, start: p };
      setArcDraft({ source: h.id, points: [], cursor: p });
      el.setPointerCapture(e.pointerId);
      return;
    }
    if (h?.arcEnd) {
      drag.current = { kind: "arcend", arcId: h.id, end: h.arcEnd };
      el.setPointerCapture(e.pointerId);
      return;
    }
    if (h?.segment !== undefined) {
      // Drag the middle of a segment to create a bend point there. Not before the pointer really moves:
      // a click or double-click on the handle leaves the arc as it is.
      drag.current = { kind: "segment", arcId: h.id, segment: h.segment, startScreen: { x: e.clientX, y: e.clientY }, slop: touch ? 8 : 3 };
      el.setPointerCapture(e.pointerId);
      return;
    }

    if (tool === "place" || tool === "transition" || tool === "note" || tool.startsWith("ft:")) {
      if (!h) {
        // Stay in the tool so several can be added; Esc or V returns to select.
        placeTool(tool, p);
        if (tool === "note") useStore.setState({ tool: "select" });
      } else select([h.id]);
      return;
    }

    if (tool === "arc") {
      if (h && isNodeKind(h.kind)) {
        if (!arcDraft) {
          setArcDraft({ source: h.id, points: [], cursor: p });
          drag.current = { kind: "connect", source: h.id, start: p };
          el.setPointerCapture(e.pointerId);
        } else if (h.id !== arcDraft.source) {
          finishArc(arcDraft.source, h.id, arcDraft.points);
          setArcDraft(null);
        }
      } else if (arcDraft) {
        setArcDraft({ ...arcDraft, points: [...arcDraft.points, { x: snap(p.x, snapOn), y: snap(p.y, snapOn) }] });
      }
      return;
    }

    // Select tool.
    if (h?.label) {
      const n = vnet.places.find((x) => x.id === h.id) ?? vnet.transitions.find((x) => x.id === h.id);
      if (n) {
        select([h.id]);
        drag.current = { kind: "label", id: h.id, start: p, orig: n.labelOffset ?? { x: 0, y: 0 }, key: `label-${Date.now()}` };
        el.setPointerCapture(e.pointerId);
        return;
      }
    }
    if (h?.bend !== undefined) {
      if (e.altKey) {
        const arc = net.arcs.find((a) => a.id === h.id)!;
        updateArc(h.id, { points: arc.points!.filter((_, i) => i !== h.bend) });
        return;
      }
      drag.current = { kind: "bend", arcId: h.id, index: h.bend, key: `bend-${Date.now()}` };
      el.setPointerCapture(e.pointerId);
      return;
    }
    if (h && isGhost(h.id)) {
      select([]);
      return;
    }
    if (h) {
      let sel = selection;
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        sel = selSet.has(h.id) ? selection.filter((x) => x !== h.id) : [...selection, h.id];
        select(sel);
      } else if (!selSet.has(h.id)) {
        sel = [h.id];
        select(sel);
      }
      const movable = sel.filter((id) => shapeOf(vnet, id) || vnet.notes?.some((n) => n.id === id));
      if (h.kind !== "arc" && h.kind !== "ftedge" && movable.includes(h.id)) {
        drag.current = { kind: "move", ids: movable, last: p, key: `move-${Date.now()}`, moved: false, startScreen: { x: e.clientX, y: e.clientY }, slop: touch ? 8 : 3 };
        el.setPointerCapture(e.pointerId);
      }
      return;
    }
    drag.current = { kind: "band", start: p, current: p, additive: e.shiftKey };
    // Clicking empty canvas also clears search and analysis highlights.
    if (useStore.getState().highlight.length) useStore.setState({ highlight: [] });
    el.setPointerCapture(e.pointerId);
  }

  function finishArc(source: string, target: string, points: Point[] = []) {
    if (isGhost(target)) target = target.slice(6);
    if (isGhost(source)) source = source.slice(6);
    let err: string | null;
    if (ft) {
      // Fault tree edges always run from the lower node (input) up to the upper one (gate).
      const s = net.faultTree!.nodes.find((n) => n.id === source)!;
      const t = net.faultTree!.nodes.find((n) => n.id === target)!;
      err = s && t && s.y < t.y ? addFTEdge(target, source) : addFTEdge(source, target);
    } else err = addArc(source, target, points);
    if (err) toast(err, "error");
  }

  function simulateClick(transitionId: string, e: React.PointerEvent) {
    const M = currentMarking();
    if (!M) return;
    if (ambient) {
      const r = svgRef.current!.getBoundingClientRect();
      ambientTransitionClick(net, M, transitionId, { x: e.clientX - r.left, y: e.clientY - r.top });
      return;
    }
    const t = cn.transitions.find((x) => x.id === transitionId);
    if (!t) return;
    const res = enabledBindings(cn, t.index, M);
    if (res.error) toast(res.error, "error");
    if (!res.bindings.length) {
      if (!res.error) {
        const why = disabledReasons(cn, t.index, M);
        toast(`${t.name} cannot fire${why.length ? `: ${why.join("; ")}` : ""}`);
      }
      return;
    }
    if (res.bindings.length === 1) fireTransition(transitionId, res.bindings[0]);
    else {
      const r = svgRef.current!.getBoundingClientRect();
      useStore.setState({ bindingPicker: { transitionId, bindings: res.bindings, x: e.clientX - r.left, y: e.clientY - r.top } });
    }
  }

  function onPointerMove(e: React.PointerEvent) {
    if (e.pointerType === "touch") {
      if (touches.current.has(e.pointerId)) touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch.current) return movePinch();
      if (gestureLock.current) return;
    }
    const lp = longPress.current;
    if (lp && lp.pointerId === e.pointerId && Math.hypot(e.clientX - lp.start.x, e.clientY - lp.start.y) > 8) cancelLongPress();
    if (!drag.current) {
      const p = toWorld(e);
      if (e.pointerType === "mouse") {
        setCursor(p);
        useStore.setState({ pointer: p });
      }
      if (arcDraft) setArcDraft({ ...arcDraft, cursor: p });
      // Hover (handles, tips) only means something for a mouse or pen.
      if (e.pointerType === "touch") return;
      const h = hit(e);
      setHover(h && (isNodeKind(h.kind) || h.kind === "arc" || h.kind === "note") ? h.id : h?.handle ? h.id : null);
      return;
    }
    dragTo(e);
    edgeScroll(e);
  }

  /** Carry the drag on to a pointer position: from a pointer move, or after the view scrolled under a still pointer. */
  function dragTo(e: { clientX: number; clientY: number }) {
    const d = drag.current;
    if (!d) return;
    const p = toWorld(e);
    setCursor(p);
    setArcDraft((a) => a && { ...a, cursor: p });
    if (d.kind === "pan") {
      if (!d.moved && Math.hypot(e.clientX - d.startScreen.x, e.clientY - d.startScreen.y) < (d.touch ? 8 : 4)) return;
      d.moved = true;
      if (d.long) {
        // Long press, then drag: select an area, as a mouse drag on empty canvas does.
        useStore.setState({ contextMenu: null });
        drag.current = { kind: "band", start: d.world, current: p, additive: false };
        setBand({ a: d.world, b: p });
        return;
      }
      useStore.setState({ view: { ...useStore.getState().view, x: d.startView.x + e.clientX - d.startScreen.x, y: d.startView.y + e.clientY - d.startScreen.y } });
    } else if (d.kind === "move") {
      const dx = p.x - d.last.x;
      const dy = p.y - d.last.y;
      if (!d.moved && Math.hypot(e.clientX - d.startScreen.x, e.clientY - d.startScreen.y) < d.slop) return;
      d.moved = true;
      moveSelection(d.ids, dx, dy, d.key);
      d.last = p;
    } else if (d.kind === "band") {
      d.current = p;
      setBand({ a: d.start, b: p });
    } else if (d.kind === "segment") {
      if (Math.hypot(e.clientX - d.startScreen.x, e.clientY - d.startScreen.y) < d.slop) return;
      const arc = useStore.getState().net.arcs.find((a) => a.id === d.arcId);
      if (!arc) return;
      const points = [...(arc.points ?? [])];
      // An arc with no bends of its own may still be drawn with a sideways bulge (parallel arcs): its segment
      // handles then don't line up with stored points, and the new point simply becomes its first bend.
      const index = points.length ? d.segment : 0;
      points.splice(index, 0, { x: snap(p.x, snapOn), y: snap(p.y, snapOn) });
      const key = `bend-${Date.now()}`;
      updateArc(arc.id, { points }, key);
      drag.current = { kind: "bend", arcId: arc.id, index, key };
    } else if (d.kind === "bend") {
      const arc = useStore.getState().net.arcs.find((a) => a.id === d.arcId);
      if (!arc?.points) return;
      const pts = arc.points.map((q, i) => (i === d.index ? { x: snap(p.x, snapOn), y: snap(p.y, snapOn) } : q));
      updateArc(d.arcId, { points: pts }, d.key);
    } else if (d.kind === "connect" || d.kind === "arcend") {
      const over = nodeAt(e);
      setDropTarget(over);
    } else if (d.kind === "label") {
      const off = { x: Math.round(d.orig.x + p.x - d.start.x), y: Math.round(d.orig.y + p.y - d.start.y) };
      if (isPlace(net, d.id)) updatePlace(d.id, { labelOffset: off }, d.key);
      else updateTransition(d.id, { labelOffset: off }, d.key);
    }
  }

  // Dragging nodes, a selection band or an arc close to the canvas edge pans the view that way,
  // faster the closer the pointer gets, until the drag ends or the pointer moves back in.
  dragToLatest.current = dragTo;

  function edgeVelocity(): Point | null {
    const d = drag.current;
    const at = lastPointer.current;
    const el = svgRef.current;
    if (!d || !at || !el) return null;
    if (!((d.kind === "move" && d.moved) || d.kind === "band" || d.kind === "connect" || d.kind === "arcend" || d.kind === "bend")) return null;
    const r = el.getBoundingClientRect();
    const v = edgePan({ x: at.clientX - r.left, y: at.clientY - r.top }, r.width, r.height);
    return v.x || v.y ? v : null;
  }

  function edgeScroll(e: { clientX: number; clientY: number }) {
    lastPointer.current = { clientX: e.clientX, clientY: e.clientY };
    if (scrollFrame.current !== null || !edgeVelocity()) return;
    const frame = () => {
      scrollFrame.current = null;
      const v = edgeVelocity();
      if (!v || !lastPointer.current) return;
      const view = useStore.getState().view;
      useStore.setState({ view: { ...view, x: view.x + v.x, y: view.y + v.y } });
      dragToLatest.current(lastPointer.current);
      scrollFrame.current = requestAnimationFrame(frame);
    };
    scrollFrame.current = requestAnimationFrame(frame);
  }

  function stopEdgeScroll() {
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = null;
    lastPointer.current = null;
  }

  function onPointerUp(e: React.PointerEvent) {
    const touch = e.pointerType === "touch";
    if (longPress.current?.pointerId === e.pointerId) cancelLongPress();
    stopEdgeScroll();
    if (touch) {
      touches.current.delete(e.pointerId);
      if (pinch.current && touches.current.size < 2) pinch.current = null;
      if (gestureLock.current) {
        if (!touches.current.size) gestureLock.current = false;
        lastTap.current = null;
        return;
      }
    }
    const d = drag.current;
    // A finger tap that didn't drag anything: maybe the second tap of a double tap.
    const tapped = touch && (!d || ((d.kind === "move" || d.kind === "pan") && !d.moved && !(d.kind === "pan" && d.long)));
    const longFired = longPressFired.current;
    longPressFired.current = false;
    if (tapped && !longFired && !(d?.kind === "pan" && d.placeTool)) {
      const now = Date.now();
      const lt = lastTap.current;
      if (lt && now - lt.t < 350 && Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < 30) {
        lastTap.current = null;
        drag.current = null;
        // Synchronously, so the text box exists and can take focus (and the on-screen keyboard) during the tap.
        flushSync(() => onDoubleClick(e));
        return;
      }
      lastTap.current = { t: now, x: e.clientX, y: e.clientY };
    } else if (touch) lastTap.current = null;
    drag.current = null;
    setDropTarget(null);
    if (d) svgRef.current?.releasePointerCapture(e.pointerId);
    if (!d) return;
    const p = toWorld(e);
    if (d.kind === "connect") {
      const target = nodeAt(e);
      const moved = Math.hypot(p.x - d.start.x, p.y - d.start.y) > 12;
      if (!moved) {
        // A click (not a drag) on the arc tool starts click-click mode; on a handle, nothing.
        if (tool !== "arc") setArcDraft(null);
        return;
      }
      setArcDraft(null);
      if (target && target !== d.source) finishArc(d.source, target);
      else if (!target && !isGhost(d.source)) addConnectedNode(d.source, { x: snap(p.x, snapOn), y: snap(p.y, snapOn) });
      return;
    }
    if (d.kind === "arcend") {
      const target = nodeAt(e);
      if (target && !isGhost(target)) {
        const err = reconnectArc(d.arcId, d.end, target);
        if (err) toast(err, "error");
      }
      return;
    }
    if (d.kind === "pan") {
      if (d.touch && !d.moved && !d.long) {
        // A tap on empty canvas: add the chosen node there, or clear the selection.
        if (d.placeTool) {
          placeTool(d.placeTool, d.world);
          if (d.placeTool === "note") useStore.setState({ tool: "select" });
        } else if (mode === "edit") {
          select([]);
          if (useStore.getState().highlight.length) useStore.setState({ highlight: [] });
        }
        return;
      }
      if (d.context && !d.moved) {
        const r = svgRef.current!.getBoundingClientRect();
        if (d.targetId && !selSet.has(d.targetId)) select([d.targetId]);
        useStore.setState({ contextMenu: { x: e.clientX - r.left, y: e.clientY - r.top, world: d.world, targetId: d.targetId } });
      }
      return;
    }
    if (d.kind === "move") {
      if (d.moved) snapSelection(d.ids);
      endCoalesce();
    } else if (d.kind === "bend" || d.kind === "label") endCoalesce();
    else if (d.kind === "band") {
      setBand(null);
      const x0 = Math.min(d.start.x, d.current.x);
      const x1 = Math.max(d.start.x, d.current.x);
      const y0 = Math.min(d.start.y, d.current.y);
      const y1 = Math.max(d.start.y, d.current.y);
      const inside = [...vnet.places, ...vnet.transitions, ...(vnet.notes ?? []), ...(vnet.faultTree?.nodes ?? [])]
        .filter((n) => !isGhost(n.id) && n.x >= x0 && n.x <= x1 && n.y >= y0 && n.y <= y1)
        .map((n) => n.id);
      if (Math.abs(x1 - x0) < 3 && Math.abs(y1 - y0) < 3) select(d.additive ? selection : []);
      else select(d.additive ? [...new Set([...selection, ...inside])] : inside);
    }
  }

  /** The browser took the pointer away (or the touch was interrupted): drop the gesture, keep what was done so far. */
  function onPointerCancel(e: React.PointerEvent) {
    touches.current.delete(e.pointerId);
    cancelLongPress();
    stopEdgeScroll();
    if (touches.current.size < 2) pinch.current = null;
    if (!touches.current.size) gestureLock.current = false;
    const d = drag.current;
    drag.current = null;
    setBand(null);
    setDropTarget(null);
    if (d?.kind === "connect") setArcDraft(null);
    if (d?.kind === "move" && d.moved) snapSelection(d.ids);
    if (d?.kind === "move" || d?.kind === "bend" || d?.kind === "label") endCoalesce();
  }

  function onDoubleClick(e: React.MouseEvent | React.PointerEvent) {
    if (e.type === "dblclick" && lastPointerType.current === "touch") return; // handled as a double tap
    const h = hitAt(e);
    if (h && isGhost(h.id)) {
      // Jump to the real node.
      const real = h.id.slice(6);
      const n = net.places.find((x) => x.id === real) ?? net.transitions.find((x) => x.id === real);
      if (n) {
        enterPage(n.parent ?? null);
        select([real]);
      }
      return;
    }
    if (h && (h.kind === "place" || h.kind === "transition")) {
      const n = net.places.find((x) => x.id === h.id) ?? net.transitions.find((x) => x.id === h.id);
      if (n?.coarse) {
        enterPage(n.id);
        return;
      }
    }
    // Renaming and editing by double-click work whatever drawing tool is active (the Place tool stays
    // on after adding a place); only the Arc tool, whose clicks draw, and adding on empty canvas
    // need the Select tool.
    if (mode !== "edit" || tool === "arc") return;
    if (!h) {
      if (tool !== "select") return;
      // Double-click on empty canvas adds the node kind the user is most likely to want next.
      const p = toWorld(e);
      if (ft) addFTNode("basic", p.x, p.y);
      else {
        const id = addPlace(p.x, p.y);
        useStore.setState({ inlineEdit: { id, field: "name" } });
      }
      return;
    }
    // A segment's midpoint handle sits on its arc: double-clicking it edits the arc, as anywhere else on the line.
    if (h.kind === "arc" || h.kind === "segment") {
      const a = net.arcs.find((x) => x.id === h.id);
      if (a && hasInscription(a.kind, net.netClass)) useStore.setState({ selection: [h.id], inlineEdit: { id: h.id, field: "inscription" } });
      return;
    }
    if (h.kind === "note") {
      useStore.setState({ selection: [h.id], inlineEdit: { id: h.id, field: "note" } });
      return;
    }
    if (h.kind === "place" && !e.altKey && isPointInsidePlace(h.id, toWorld(e)) && net.netClass !== "freestyle") {
      useStore.setState({ selection: [h.id], inlineEdit: { id: h.id, field: "marking" } });
      return;
    }
    if (isNodeKind(h.kind) || h.label) {
      useStore.setState({ selection: [h.id], inlineEdit: { id: h.id, field: "name" } });
    }
  }

  function isPointInsidePlace(id: string, p: Point) {
    const pl = vnet.places.find((x) => x.id === id);
    return !!pl && Math.hypot(p.x - pl.x, p.y - pl.y) <= PLACE_R;
  }

  // ----- drag from the palette -----
  function onDragOver(e: React.DragEvent) {
    if (e.dataTransfer.types.includes(TOOL_MIME) && mode === "edit") {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setCursor(toWorld(e));
    }
  }
  function onDrop(e: React.DragEvent) {
    const t = e.dataTransfer.getData(TOOL_MIME) as Tool;
    if (!t || mode !== "edit") return;
    e.preventDefault();
    e.stopPropagation();
    const p = toWorld(e);
    placeTool(t, p);
    svgRef.current?.focus();
  }

  const draftLine = (() => {
    if (!arcDraft) return null;
    const s = shapeOf(vnet, arcDraft.source);
    if (!s) return null;
    const tgt = dropTarget ? shapeOf(vnet, dropTarget) : null;
    const endPt = tgt && dropTarget !== arcDraft.source ? { x: tgt.node.x, y: tgt.node.y } : arcDraft.cursor;
    const first = arcDraft.points[0] ?? endPt;
    const pts = [boundaryPoint(s, first), ...arcDraft.points, tgt && dropTarget !== arcDraft.source ? boundaryPoint(tgt, arcDraft.points[arcDraft.points.length - 1] ?? s.node) : endPt];
    return pts.map((q, i) => `${i ? "L" : "M"}${q.x},${q.y}`).join(" ");
  })();

  // Handles for the single selected node (connect) or arc (endpoints, segment midpoints).
  const single = selection.length === 1 && mode === "edit" ? selection[0] : null;
  const handleNode = (() => {
    const id = hover && !isGhost(hover) && shapeOf(vnet, hover) ? hover : single && shapeOf(vnet, single) ? single : null;
    if (!id || mode !== "edit" || (tool !== "select" && tool !== "arc")) return null;
    return shapeOf(vnet, id) ?? null;
  })();
  const selArc = single ? vnet.arcs.find((a) => a.id === single) : undefined;
  const selArcPts = selArc && !pv.remapped.has(selArc.id) ? arcPath(vnet, selArc) : null;
  const k = 1 / view.zoom;
  // Big nets: labels too small to read are left out, and only what is in view (and a margin around it) is drawn.
  // Both change in steps, so most pans and zooms leave the drawing's props as they were.
  const labelMin = labelCutoff(view.zoom);
  const box = size.w > 0 && size.h > 0 ? cullBox(view, size.w, size.h) : undefined;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const viewport = useMemo(() => box, [box?.x, box?.y, box?.w, box?.h]);

  const gridSize = GRID * view.zoom;
  const cursorStyle =
    mode === "simulate" ? "default" : tool === "select" ? "default" : tool === "arc" ? "crosshair" : "copy";
  const empty = vnet.places.length + vnet.transitions.length + (vnet.faultTree?.nodes.length ?? 0) + (vnet.notes?.length ?? 0) === 0;

  return (
    <div className="canvas-wrap" onDragOver={onDragOver} onDrop={onDrop}>
      <svg
        ref={svgRef}
        className="canvas"
        tabIndex={-1}
        style={{ cursor: cursorStyle }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={() => {
          setCursor(null);
          setHover(null);
        }}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
        data-testid="canvas"
      >
        <defs>
          <pattern id="grid" width={gridSize * 5} height={gridSize * 5} patternUnits="userSpaceOnUse" x={view.x} y={view.y}>
            <circle cx={0.75} cy={0.75} r={0.75} style={{ fill: "var(--grid)" }} />
          </pattern>
        </defs>
        {snapOn && gridSize * 5 > 12 && <rect width="100%" height="100%" fill="url(#grid)" />}
        <g transform={`translate(${view.x},${view.y}) scale(${view.zoom})`}>
          <NetDrawing
            net={vnet}
            cn={cn}
            palette={CSS_PALETTE}
            marking={marking}
            selection={selSet}
            enabled={enabled}
            errorIds={mode === "edit" ? errorIds : undefined}
            interactive
            lastFired={lastFired}
            blocking={blocking}
            highlight={hlSet}
            ghosts={pv.ghosts}
            editing={inlineEdit && inlineEdit.field !== "inscription" && inlineEdit.field !== "marking" ? inlineEdit.id : null}
            failed={failedSet}
            trail={trail}
            stuck={stuck}
            labelMin={labelMin}
            hover={labelMin ? hover : undefined}
            shortNames
            viewport={viewport}
          />
          {dropTarget && dropTarget !== arcDraft?.source && <DropRing shape={shapeOf(vnet, dropTarget)} k={k} />}
          {selArcPts && selArc && (
            <g>
              {selArcPts.slice(1).map((q, i) => {
                const a = selArcPts[i];
                const mid = { x: (a.x + q.x) / 2, y: (a.y + q.y) / 2 };
                if (Math.hypot(q.x - a.x, q.y - a.y) < 30) return null;
                return (
                  <g key={`s${i}`} data-segment={i} data-arcid={selArc.id}>
                    {coarse && <circle cx={mid.x} cy={mid.y} r={16 * k} className="handle-pad" />}
                    <circle cx={mid.x} cy={mid.y} r={(coarse ? 6 : 4) * k} className="seg-handle">
                      <title>Drag to bend the arc</title>
                    </circle>
                  </g>
                );
              })}
              {(["source", "target"] as const).map((end) => {
                const q = end === "source" ? selArcPts[0] : selArcPts[selArcPts.length - 1];
                return (
                  <g key={end} data-arcend={end} data-arcid={selArc.id}>
                    {coarse && <circle cx={q.x} cy={q.y} r={18 * k} className="handle-pad" />}
                    <circle cx={q.x} cy={q.y} r={(coarse ? 7.5 : 5) * k} className="end-handle">
                      <title>Drag onto another node to reconnect</title>
                    </circle>
                  </g>
                );
              })}
            </g>
          )}
          {handleNode && !drag.current && <ConnectHandles shape={handleNode} k={k} coarse={coarse} />}
          {draftLine && <path d={draftLine} style={{ fill: "none", stroke: "var(--accent)", strokeWidth: 1.5 * k, strokeDasharray: "5 4", pointerEvents: "none" }} />}
          {band && (
            <rect
              x={Math.min(band.a.x, band.b.x)}
              y={Math.min(band.a.y, band.b.y)}
              width={Math.abs(band.b.x - band.a.x)}
              height={Math.abs(band.b.y - band.a.y)}
              style={{ fill: "var(--accent)", fillOpacity: 0.08, stroke: "var(--accent)", strokeWidth: k, strokeDasharray: "4 3" }}
            />
          )}
        </g>
      </svg>
      {empty && mode === "edit" && <EmptyHint ft={ft} subnet={!!page} touch={coarse} below={screen === "phone"} />}
      <Breadcrumbs />
      <SelectionBar />
      {mode === "simulate" && <SimControls />}
      {dead && <DeadlockBanner stuck={stuck} places={stuckList} firings={simIndex - Math.min(trailFrom, simIndex)} onShowAll={() => zoomTo(stuck ?? new Set(stuckList.map((p) => p.id)))} />}
      <InlineEditor />
      <ContextMenu />
      <BindingPicker />
      {mode === "simulate" && ambient && <StepPicker />}
      {mode === "simulate" && ambient && <StepTray />}
      {hover && !drag.current && <HoverTip id={hover} />}
      {showMinimap && <Minimap />}
      {!propsDocked(screen) && <PropsPeek sheet={screen === "phone"} />}
      <div className="statusbar">
        <span>{mode === "simulate" ? (ambient ? `Step token game: ${coarse ? "tap" : "click"} a green transition to fire it or add it to a step` : `Simulating: ${coarse ? "tap" : "click"} a green transition to fire it`) : coarse ? touchHintFor(tool, !!arcDraft, ft) : hintFor(tool, !!arcDraft, ft)}</span>
        <span className="spacer" />
        {cursor && !coarse && (
          <span className="mono">
            {Math.round(cursor.x)}, {Math.round(cursor.y)}
          </span>
        )}
        <span className="mono">{Math.round(view.zoom * 100)}%</span>
      </div>
    </div>
  );
}

function ConnectHandles({ shape, k, coarse }: { shape: NonNullable<ReturnType<typeof shapeOf>>; k: number; coarse: boolean }) {
  const n = shape.node;
  const half =
    shape.kind === "place" ? { w: PLACE_R, h: PLACE_R } : shape.kind === "transition" ? (({ w, h }) => ({ w: w / 2, h: h / 2 }))(transSize(shape.node)) : (({ w, h }) => ({ w: w / 2, h: h / 2 }))(ftSize(shape.node));
  // Fingers need bigger handles, further from the node so they don't cover it.
  const grow = coarse ? 1.6 : 1;
  const gap = 12 * grow * Math.min(1.5, Math.max(0.8, k));
  const spots: Point[] =
    shape.kind === "ft"
      ? // Event and gate names sit above or below the symbol: handles go on the sides.
        [{ x: n.x + half.w + gap, y: n.y }, { x: n.x - half.w - gap, y: n.y }]
      : shape.kind === "place"
        ? // Names sit below places, so the third handle goes on top where it can't cover the label.
          [{ x: n.x + half.w + gap, y: n.y }, { x: n.x - half.w - gap, y: n.y }, { x: n.x, y: n.y - half.h - gap }]
        : // Transitions carry their name above and their rate or note below: handles go on the sides.
          [{ x: n.x + half.w + gap, y: n.y }, { x: n.x - half.w - gap, y: n.y }];
  return (
    <g>
      {spots.map((s, i) => (
        <g key={i} data-handle={n.id} className="connect-handle">
          {/* The hit area reaches back to the node's edge, so the pointer never crosses a gap on its way out and the handles stay up. */}
          <circle cx={s.x} cy={s.y} r={coarse ? 22 * k : Math.max(9 * Math.max(0.7, Math.min(1.4, k)), gap + 1)} style={{ fill: "transparent" }} />
          <circle cx={s.x} cy={s.y} r={5.5 * grow * Math.max(0.7, Math.min(1.4, k))} className="connect-dot" />
          <path
            d={`M${s.x - 2.5 * grow * k},${s.y} H${s.x + 2.5 * grow * k} M${s.x},${s.y - 2.5 * grow * k} V${s.y + 2.5 * grow * k}`}
            style={{ stroke: "var(--accent-ink)", strokeWidth: 1.4 * Math.min(1, k), pointerEvents: "none" }}
          />
          <title>Drag to connect, or drop on empty space to add a connected node</title>
        </g>
      ))}
    </g>
  );
}

function DropRing({ shape, k }: { shape: ReturnType<typeof shapeOf>; k: number }) {
  if (!shape) return null;
  const n = shape.node;
  if (shape.kind === "place") return <circle cx={n.x} cy={n.y} r={PLACE_R + 6} className="drop-ring" style={{ strokeWidth: 2.5 * k }} />;
  const { w, h } = shape.kind === "transition" ? transSize(shape.node) : ftSize(shape.node);
  return <rect x={n.x - w / 2 - 6} y={n.y - h / 2 - 6} width={w + 12} height={h + 12} rx={4} className="drop-ring" style={{ strokeWidth: 2.5 * k }} />;
}

/** A place still holding tokens in a deadlock, for the stuck-token navigator. */
interface StuckPlace {
  id: string;
  name: string;
  /** Its tokens as the token game writes them ("3", "2'red + 1'blue"). */
  tokens: string;
  /** The subnet it sits in ("" on the top page). */
  page: string;
  /** Transitions it feeds, each with the first reason it can't fire. */
  waiting: { id: string; name: string; why: string }[];
}

/** Go to a place at a readable zoom (entering its subnet) and select it. */
function focusPlace(id: string) {
  const s = useStore.getState();
  const n = s.net.places.find((p) => p.id === id);
  if (!n) return;
  const changed = (n.parent ?? null) !== s.page;
  if (changed) enterPage(n.parent ?? null);
  select([id]);
  // Let a page switch's fit run first, then centre the place in the canvas area the banner leaves
  // free, so neither the banner nor its list covers it.
  afterPageChange(changed, () => {
    const canvas = document.querySelector<SVGSVGElement>("svg.canvas")?.getBoundingClientRect();
    const banner = document.querySelector(".deadlock-banner")?.getBoundingClientRect();
    let at: Point | undefined;
    if (canvas && banner && banner.bottom > canvas.top && banner.top < canvas.bottom) {
      // The larger free band: below the banner (desktop, where it hangs from the top) or above it
      // (phones, where it sits at the bottom).
      const above = banner.top - canvas.top;
      const below = canvas.bottom - banner.bottom;
      at = below >= above ? { x: canvas.width / 2, y: banner.bottom - canvas.top + Math.max(60, below / 2) } : { x: canvas.width / 2, y: Math.max(40, above / 2) };
    }
    centerOn({ x: n.x, y: n.y }, READABLE_ZOOM, at);
  });
}

/** "3 tokens" for a plain count, the colours as written otherwise ("2'red + 1'blue"). */
function tokensLabel(tokens: string): string {
  return /^\d+$/.test(tokens) ? `${tokens} ${tokens === "1" ? "token" : "tokens"}` : tokens;
}

/**
 * Shown on the canvas when the token game reaches a marking where nothing can fire. Its navigator
 * steps through the places still holding tokens one at a time, at a size where the tokens can be
 * read, and its list shows each one's tokens and what waits on them.
 */
function DeadlockBanner({ stuck, places, firings, onShowAll }: { stuck: Set<string> | undefined; places: StuckPlace[]; firings: number; onShowAll: () => void }) {
  const showTrail = useStore((s) => s.showTrail);
  const simIndex = useStore((s) => s.simIndex);
  // Hidden for this marking only: stepping back and reaching a deadlock again shows it again.
  const [hiddenAt, setHiddenAt] = useState<number | null>(null);
  const [index, setIndex] = useState(-1);
  const [listOpen, setListOpen] = useState(false);
  // A new deadlock starts the navigator over.
  useEffect(() => {
    setIndex(-1);
    setListOpen(false);
  }, [simIndex]);
  // Keep the place being shown visible in the list.
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    listRef.current?.querySelector(".current")?.scrollIntoView({ block: "nearest" });
  }, [index, listOpen]);
  if (hiddenAt === simIndex) return null;

  const go = (i: number) => {
    const n = places.length;
    if (!n) return;
    const next = ((i % n) + n) % n;
    setIndex(next);
    focusPlace(places[next].id);
  };
  const current = index >= 0 ? places[index] : undefined;
  const count = places.length;

  return (
    <div className="deadlock-banner" role="status" data-testid="deadlock-banner">
      <div className="deadlock-row">
        <span className="deadlock-text">
          <strong>Deadlock:</strong> nothing can fire.{" "}
          {count === 0
            ? "No tokens are left."
            : `${count === 1 ? "1 place still holds" : `${count} places still hold`} tokens.`}{" "}
          {showTrail
            ? firings
              ? `The red trail shows the ${firings === 1 ? "firing" : `${firings} firings`} that led here.`
              : ""
            : "Turn on the red trail to see how the tokens got here."}
        </span>
        <button className="icon small deadlock-close" onClick={() => setHiddenAt(simIndex)} title="Hide this message" aria-label="Hide this message">
          ×
        </button>
      </div>
      <div className="deadlock-row deadlock-actions">
        {count > 0 && (
          <div className="stuck-nav" role="group" aria-label="Stuck tokens">
            <button className="small stuck-arrow" onClick={() => go(index - 1)} title="Previous place with stuck tokens" aria-label="Previous place with stuck tokens">
              ‹
            </button>
            <button className="small stuck-current" onClick={() => (current ? focusPlace(current.id) : go(0))} title={current ? "Show this place again" : "Go to the first place with stuck tokens"}>
              {current ? (
                <>
                  <span className="stuck-name">{current.name}</span>
                  <span className="stuck-tokens mono">{tokensLabel(current.tokens)}</span>
                  <span className="muted">
                    {index + 1}/{count}
                  </span>
                </>
              ) : (
                "Show stuck tokens"
              )}
            </button>
            <button className="small stuck-arrow" onClick={() => go(index + 1)} title="Next place with stuck tokens" aria-label="Next place with stuck tokens">
              ›
            </button>
            <button className={`small${listOpen ? " active" : ""}`} aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)} title="List every place with stuck tokens">
              List
            </button>
          </div>
        )}
        <span className="spacer" />
        {simIndex > 0 && (
          <button className="small" onClick={() => simGoto(simIndex - 1)} title="Go back one firing (←)">
            Step back
          </button>
        )}
      </div>
      {current && current.waiting.length > 0 && !listOpen && (
        <div className="stuck-why">
          {current.waiting.slice(0, 3).map((w) => (
            <span key={w.id}>
              <b>{w.name}</b> {w.why ? `can't fire: ${w.why}` : "can't fire"}
            </span>
          ))}
          {current.waiting.length > 3 && <span className="muted">and {current.waiting.length - 3} more</span>}
        </div>
      )}
      {listOpen && (
        <div className="stuck-list-wrap">
          <ul className="stuck-list" ref={listRef}>
            {places.map((p, i) => (
              <li key={p.id}>
                <button className={i === index ? "current" : ""} onClick={() => go(i)}>
                  <span className="stuck-name">{p.name}</span>
                  <span className="stuck-tokens mono">{tokensLabel(p.tokens)}</span>
                  {p.page && <span className="muted small">in {p.page}</span>}
                  {p.waiting.length > 0 && (
                    <span className="stuck-waits muted small">
                      waits for {p.waiting.slice(0, 3).map((w) => w.name).join(", ")}
                      {p.waiting.length > 3 ? ` +${p.waiting.length - 3}` : ""}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {(stuck?.size ?? count) > 1 && (
            <button className="small ghost" onClick={onShowAll} title="Fit every place with stuck tokens on this page into view">
              Show all on this page
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function EmptyHint({ ft, subnet, touch, below }: { ft: boolean; subnet: boolean; touch: boolean; below: boolean }) {
  const where = below ? "below" : "the left";
  return (
    <div className="empty-hint">
      <strong>{subnet ? "This subnet is empty" : "Start drawing"}</strong>
      {touch ? (
        <span>
          Tap a {ft ? "gate or event" : "place or transition"} {below ? "below" : "on the left"}, then tap here; or drag it here. Then drag the <b>+</b> handle
          of a node to connect it.
        </span>
      ) : ft ? (
        <span>Drag a gate or event from {where} onto the canvas. Drag the + handle of a node to connect it.</span>
      ) : (
        <span>
          Drag a place or transition from {where}, or double-click here. Then drag the <b>+</b> handle on a node to draw an arc, or drop it on
          empty space to create the next node.
        </span>
      )}
    </div>
  );
}

function HoverTip({ id }: { id: string }) {
  const net = useStore((s) => s.net);
  const view = useStore((s) => s.view);
  const mode = useStore((s) => s.mode);
  const M = useStore((s) => (s.mode === "simulate" ? s.sim[s.simIndex]?.marking ?? null : null));
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setVisible(false);
    const t = setTimeout(() => setVisible(true), 650);
    return () => clearTimeout(t);
  }, [id]);
  if (!visible) return null;
  const real = id.startsWith("ghost:") ? id.slice(6) : id;
  const p = net.places.find((x) => x.id === real);
  const t = net.transitions.find((x) => x.id === real);
  const a = net.arcs.find((x) => x.id === real);
  const f = net.faultTree?.nodes.find((x) => x.id === real);
  const lines: string[] = [];
  let why: string[] | null = null;
  let at: Point | null = null;
  if (p) {
    at = { x: p.x, y: p.y + PLACE_R };
    lines.push(`Place ${p.name}${p.logical ? " (logical)" : ""}${p.coarse ? " (subnet)" : ""}`);
    const cp = M && !p.coarse ? compiled(net).places.find((x) => x.id === p.id) : undefined;
    if (cp && M) lines.push(`Tokens now: ${showTokens(compiled(net), M[cp.slot]) || "none"}`);
    if (p.marking) lines.push(`Initial marking: ${p.marking}`);
    if (p.colourSet) lines.push(`Colour set: ${p.colourSet}`);
    if (p.capacity) lines.push(`Capacity: ${p.capacity}`);
    if (p.comment) lines.push(p.comment);
  } else if (t) {
    at = { x: t.x, y: t.y + 22 };
    lines.push(`Transition ${t.name}${t.coarse ? " (subnet)" : ""}${t.kind ? ` · ${t.kind}` : ""}`);
    if (t.guard) lines.push(`Guard: ${t.guard}`);
    if (t.rate) lines.push(`${t.kind === "immediate" ? "Weight" : t.kind === "deterministic" ? "Delay" : "Rate"}: ${t.rate}`);
    if (t.interval) lines.push(`Interval: [${t.interval[0]}, ${t.interval[1]}]`);
    if (t.sound) lines.push(`Plays ${t.sound.note}`);
    if (t.comment) lines.push(t.comment);
    if (M && !t.coarse) {
      const cn = compiled(net);
      const ct = cn.transitions.find((x) => x.id === t.id);
      if (ct) {
        why = isAmbientNet(net) ? null : disabledReasons(cn, ct.index, M);
        if (why?.length) lines.push(...why.map((r) => `Cannot fire: ${r}`));
      }
    }
  } else if (f) {
    at = { x: f.x, y: f.y + 24 };
    lines.push(`${f.type === "kofn" ? `${f.k}-out-of-n gate` : f.type} ${f.name}`);
    if (f.failureRate) lines.push(`Failure rate: ${f.failureRate}`);
    if (f.probability) lines.push(`Probability: ${f.probability}`);
    if (f.comment) lines.push(f.comment);
  } else if (a) {
    const s = net.places.find((x) => x.id === a.source) ?? net.transitions.find((x) => x.id === a.source);
    const d = net.places.find((x) => x.id === a.target) ?? net.transitions.find((x) => x.id === a.target);
    if (!s || !d) return null;
    at = { x: (s.x + d.x) / 2, y: (s.y + d.y) / 2 + 12 };
    lines.push(`${a.kind === "normal" ? "Arc" : `${a.kind[0].toUpperCase()}${a.kind.slice(1)} arc`} ${s.name} → ${d.name}`);
    if (a.inscription && hasInscription(a.kind, net.netClass)) lines.push(`Inscription: ${a.inscription}`);
  }
  if (!at || !lines.length) return null;
  return (
    <div className="hover-tip" style={{ left: at.x * view.zoom + view.x + 8, top: at.y * view.zoom + view.y + 8 }}>
      {lines.map((l, i) => (
        <div key={i} className={i ? "" : "hover-title"}>
          {l}
        </div>
      ))}
      {hoverHint(mode, !!t, !!p, why)}
    </div>
  );
}

function hoverHint(mode: string, isT: boolean, isP: boolean, why: string[] | null) {
  if (mode === "simulate") return isT && !why?.length ? <div className="hover-hint">Click to fire</div> : null;
  if (isP) return <div className="hover-hint">Double-click inside to edit tokens, on the name to rename</div>;
  if (isT) return <div className="hover-hint">Double-click to rename, right-click for more</div>;
  return null;
}

function hintFor(tool: string, drafting: boolean, ft: boolean): string {
  if (tool.startsWith("ft:")) return "Click to add. Esc returns to the select tool.";
  switch (tool) {
    case "place":
      return "Click to add places. Esc returns to the select tool.";
    case "transition":
      return "Click to add transitions. Esc returns to the select tool.";
    case "note":
      return "Click to add a note.";
    case "arc":
      return drafting ? "Click the target, or empty space to add a bend. Esc cancels." : ft ? "Drag from an event to the gate it feeds." : "Drag from one node to another, or click both.";
    default:
      return "Drag nodes to move · drag the + handle to connect · double-click to edit · right-click for options · Ctrl+wheel zooms";
  }
}

function touchHintFor(tool: string, drafting: boolean, ft: boolean): string {
  if (tool.startsWith("ft:") || tool === "place" || tool === "transition") return "Tap to add · drag to pan · Select tool to finish";
  switch (tool) {
    case "note":
      return "Tap to add a note";
    case "arc":
      return drafting ? "Tap the target, or empty space to add a bend" : ft ? "Drag from an event to the gate it feeds" : "Drag from one node to another, or tap both";
    default:
      return "Tap to select · drag the + handle to connect · double-tap to edit · long-press for options · pinch to zoom";
  }
}

function BindingPicker() {
  const picker = useStore((s) => s.bindingPicker);
  const ref = useRef<HTMLDivElement>(null);
  // Keep the list inside the canvas.
  React.useLayoutEffect(() => {
    const el = ref.current;
    const box = el?.offsetParent as HTMLElement | null;
    if (!picker || !el || !box) return;
    el.style.left = `${Math.max(4, Math.min(picker.x + 12, box.clientWidth - el.offsetWidth - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(picker.y + 12, box.clientHeight - el.offsetHeight - 4))}px`;
  }, [picker]);
  if (!picker) return null;
  return (
    <div className="binding-picker" ref={ref} style={{ left: picker.x + 12, top: picker.y + 12 }} role="menu">
      <div className="binding-title">Choose a binding</div>
      {picker.bindings.map((b, i) => (
        <button key={i} role="menuitem" onClick={() => fireTransition(picker.transitionId, b)}>
          {Object.entries(b)
            .map(([k, v]) => `${k} = ${Array.isArray(v) ? `(${v.join(",")})` : String(v)}`)
            .join(", ") || "(no variables)"}
        </button>
      ))}
      <button className="ghost" onClick={() => useStore.setState({ bindingPicker: null })}>
        Cancel
      </button>
    </div>
  );
}

/** Bring the given elements of the current page into view, zooming in no further than 1.2. False if none of them is there. */
function zoomTo(ids: Set<string>): boolean {
  const el = document.querySelector<SVGSVGElement>("svg.canvas");
  if (!el) return false;
  const s = useStore.getState();
  const v = pageView(s.net, s.page).net;
  const real = (id: string) => (id.startsWith("ghost:") ? id.slice(6) : id);
  const has = (id: string) => ids.has(id) || ids.has(real(id));
  const sub = {
    ...v,
    places: v.places.filter((p) => has(p.id)),
    transitions: v.transitions.filter((t) => has(t.id)),
    arcs: v.arcs.filter((a) => has(a.id)),
    notes: v.notes?.filter((n) => has(n.id)),
    faultTree: v.faultTree && { nodes: v.faultTree.nodes.filter((n) => has(n.id)), edges: [] },
  };
  if (!sub.places.length && !sub.transitions.length && !sub.notes?.length && !sub.faultTree?.nodes.length) return false;
  const r = el.getBoundingClientRect();
  const b = netBounds(sub, 80);
  const zoom = Math.min(1.2, Math.max(0.1, Math.min(r.width / b.w, r.height / b.h)));
  useStore.setState({ view: { zoom, x: (r.width - b.w * zoom) / 2 - b.x * zoom, y: (r.height - b.h * zoom) / 2 - b.y * zoom } });
  return true;
}

/**
 * Highlight elements found by a dialog (analysis, slicing...), close it and bring them into view:
 * on this page when any of them (or a subnet holding them) is here, otherwise on the top page.
 */
export function showHighlighted(ids: string[]): void {
  if (!ids.length) return;
  const s = useStore.getState();
  const parentOf = new Map<string, string | undefined>([...s.net.places, ...s.net.transitions, ...(s.net.notes ?? [])].map((n) => [n.id, n.parent]));
  for (const a of s.net.arcs) parentOf.set(a.id, parentOf.get(a.source));
  // The elements and every subnet holding them, so a subnet node stands in for what is inside it.
  const wanted = new Set<string>();
  for (const id of ids) for (let cur: string | undefined = id, n = 0; cur && n < 64; cur = parentOf.get(cur), n++) wanted.add(cur);
  const here = [...wanted].some((id) => (parentOf.get(id) ?? null) === s.page);
  useStore.setState({ highlight: ids, dialog: null });
  const changed = !here && s.page !== null;
  if (changed) enterPage(null);
  afterPageChange(changed, () => void zoomTo(wanted));
}

/** View › Zoom to selection: the selected elements (an arc with its two nodes), or the whole page when nothing is selected. */
export function zoomToSelection() {
  const s = useStore.getState();
  const v = pageView(s.net, s.page).net;
  const ids = new Set(s.selection);
  for (const a of v.arcs) if (ids.has(a.id)) ids.add(a.source).add(a.target);
  for (const e of v.faultTree?.edges ?? []) if (ids.has(e.id)) ids.add(e.source).add(e.target);
  if (!ids.size || !zoomTo(ids)) requestFit();
}

export function zoomBy(factor: number) {
  const v = useStore.getState().view;
  const el = document.querySelector<SVGSVGElement>("svg.canvas");
  const r = el?.getBoundingClientRect() ?? { width: 800, height: 600 };
  const cx = r.width / 2;
  const cy = r.height / 2;
  const zoom = Math.min(4, Math.max(0.1, v.zoom * factor));
  const k = zoom / v.zoom;
  useStore.setState({ view: { zoom, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k } });
}

/**
 * Scroll so a world point is centred. With `minZoom`, a view zoomed out further than that zooms in to
 * it, so the element shown there can be read (labels and tokens are drawn at 100%).
 */
export function centerOn(p: Point, minZoom?: number, at?: Point) {
  const v = useStore.getState().view;
  const el = document.querySelector<SVGSVGElement>("svg.canvas");
  const r = el?.getBoundingClientRect() ?? { width: 800, height: 600 };
  const zoom = minZoom !== undefined && v.zoom < minZoom ? Math.min(4, minZoom) : v.zoom;
  // `at`: where on the canvas (in its own pixels) the point should land; the middle by default.
  const sx = at?.x ?? r.width / 2;
  const sy = at?.y ?? r.height / 2;
  useStore.setState({ view: { zoom, x: sx - p.x * zoom, y: sy - p.y * zoom } });
}

/** Zoom that makes nodes, names and tokens comfortable to read when jumping to one element. */
export const READABLE_ZOOM = 1;

/** Whether the canvas was panned while Space was held (set by the canvas, read when Space is released). */
export const spacePan = { used: false };

/** Runs once after the next fit of the page (entering a page fits it). */
let afterFit: (() => void) | null = null;

/**
 * Show something after a possible page change: entering a page fits it to the screen, which would
 * undo a view set before it, so `show` then waits for that fit; on the same page it runs next frame.
 */
export function afterPageChange(changedPage: boolean, show: () => void): void {
  if (changedPage) {
    afterFit = show;
    // If no fit comes (the canvas isn't there), don't leave it waiting for the next one.
    setTimeout(() => {
      if (afterFit === show) {
        afterFit = null;
        show();
      }
    }, 500);
  } else requestAnimationFrame(show);
}

export { edit, distToSegment };
