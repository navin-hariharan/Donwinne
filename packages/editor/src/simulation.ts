import { useEffect } from "react";
import { Binding, enabledBindings } from "@pns/core";
import { advanceTime, compiled, currentMarking, fireTransition, onFire, timedEnabled, toast, useStore } from "./store";
import { playNote } from "./music";
import { isAmbientNet, stepRandomAmbient } from "./ambient";

/** Fire one enabled transition, chosen uniformly among all enabled bindings. Returns false if none could fire. */
export function stepRandom(): boolean {
  const s = useStore.getState();
  const M = currentMarking();
  if (!M) return false;
  // Ambient nets fire steps of structured transitions (Konios Sec. 3.3).
  if (isAmbientNet(s.net)) return stepRandomAmbient();
  const ts = s.sim[s.simIndex]?.timed;
  if (ts) {
    // Timed nets: fire something that may fire now, otherwise let time pass until something can.
    const info = timedEnabled(ts);
    if (!info.enabled.length) {
      toast("No transition is enabled: the net is dead in this marking");
      useStore.setState({ running: false });
      return false;
    }
    if (!info.fireable.length) {
      advanceTime(info.minDelay);
      return true;
    }
    const opts = info.fireable.flatMap((t) => t.bindings.map((b) => ({ id: t.id, b })));
    const pick = opts[Math.floor(Math.random() * opts.length)];
    return fireTransition(pick.id, pick.b);
  }
  const cn = compiled(s.net);
  const options: { id: string; b: Binding }[] = [];
  let problem: string | undefined;
  for (const t of cn.transitions) {
    const { bindings, error } = enabledBindings(cn, t.index, M);
    for (const b of bindings) options.push({ id: t.id, b });
    if (error) problem ??= `${t.name}: ${error}`;
  }
  if (!options.length) {
    if (problem) toast(problem, "error");
    else toast("No transition is enabled: the net is dead in this marking");
    useStore.setState({ running: false });
    return false;
  }
  const pick = options[Math.floor(Math.random() * options.length)];
  return fireTransition(pick.id, pick.b);
}

/** Drives the run/pause loop and music playback. Mount once. */
export function useSimulationRunner() {
  const running = useStore((s) => s.running);
  const speed = useStore((s) => s.speed);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      if (useStore.getState().mode !== "simulate" || !stepRandom()) useStore.setState({ running: false });
    }, 1000 / speed);
    return () => clearInterval(id);
  }, [running, speed]);

  useEffect(
    () =>
      onFire((t) => {
        const s = useStore.getState();
        if (s.net.netClass === "music" && s.sound && t.sound?.note) playNote(t.sound.note, t.sound.duration ?? 0.3, t.sound.instrument ?? "piano");
      }),
    [],
  );
}
