import { useLayoutEffect, useRef } from "react";
import { simGoto, stepNumber, useStore } from "./store";

/** So many steps before and after the current one are in the list: drawing thousands of them would slow a run down. */
const AROUND = 250;

/** The steps of the token game so far. A click on one goes back to it. */
export function StepHistory() {
  const sim = useStore((s) => s.sim);
  const simIndex = useStore((s) => s.simIndex);
  const list = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    list.current?.querySelector(".current")?.scrollIntoView({ block: "nearest" });
  }, [simIndex]);

  const entry = (i: number) => (
    <li key={i} className={i === simIndex ? "current" : i > simIndex ? "future" : ""} onClick={() => simGoto(i)}>
      <span className="step-no">{stepNumber(sim, i)}</span>
      {sim[i].label}
    </li>
  );
  /** Stands for steps that are not listed. A click goes to the one next to the list, and so shows them. */
  const more = (i: number, text: string) => (
    <li key={text} className="muted" onClick={() => simGoto(i)} title="Show them">
      <span className="step-no">…</span>
      {text}
    </li>
  );
  const from = Math.max(0, simIndex - AROUND);
  const to = Math.min(sim.length - 1, simIndex + AROUND);
  const steps = stepNumber(sim, sim.length - 1);
  return (
    <div className="sim-col" tabIndex={0}>
      <h4>
        History ({steps} {steps === 1 ? "step" : "steps"})
      </h4>
      <ol className="history" ref={list} data-testid="step-history">
        {from > 0 && entry(0)}
        {from > 1 && more(from - 1, `${from - 1} earlier steps`)}
        {Array.from({ length: to - from + 1 }, (_, k) => entry(from + k))}
        {to < sim.length - 1 && more(to + 1, `${sim.length - 1 - to} later steps`)}
      </ol>
    </div>
  );
}
