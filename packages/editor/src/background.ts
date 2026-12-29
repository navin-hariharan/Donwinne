// Long computations (jobs.ts) away from the page: they run in a worker, which can be ended at any
// moment. Where a worker cannot be started, they run on the page after all.

import { useEffect, useMemo, useState } from "react";
import { Answer, Input, Job, Output, Progress, Question, answerTo, forget } from "./jobs";

interface Asked {
  question: Question;
  progress?: Progress;
  resolve: (result: unknown) => void;
  reject: (e: Error) => void;
}

/** Workers cannot be used here: none at all, or not for a page like this one (opened from a disk, say). */
let withoutWorker = typeof Worker === "undefined";

function stopped(): Error {
  const e = new Error("Stopped");
  e.name = "AbortError";
  return e;
}

export class Background {
  private worker: Worker | null = null;
  private readonly open = new Map<number, Asked>();
  private last = 0;

  /** Do a job. What a job keeps is there for the next one. Fails with an AbortError when it is stopped. */
  readonly ask = <K extends Job>(job: K, input: Input<K>, progress?: Progress): Promise<Output<K>> =>
    new Promise((resolve, reject) => {
      const id = ++this.last;
      this.open.set(id, { question: { id, job, input }, progress, resolve: resolve as Asked["resolve"], reject });
      this.send(id);
    });

  /** End everything that runs, at once, and forget what was kept. */
  readonly stop = () => {
    this.worker?.terminate();
    this.worker = null;
    if (withoutWorker) forget();
    const open = [...this.open.values()];
    this.open.clear();
    for (const { reject } of open) reject(stopped());
  };

  private send(id: number) {
    const { question } = this.open.get(id)!;
    this.worker ??= this.start();
    if (this.worker) this.worker.postMessage(question);
    // On the page: after a moment, so that it can show first that it is busy.
    else setTimeout(() => this.open.has(id) && this.take(answerTo(question)), 30);
  }

  private start(): Worker | null {
    if (withoutWorker) return null;
    try {
      const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      let loaded = false;
      worker.onmessage = ({ data }: MessageEvent<Answer>) => {
        loaded = true;
        this.take(data);
      };
      worker.onerror = (e) => {
        const open = [...this.open.keys()];
        worker.terminate();
        this.worker = null;
        if (loaded) return open.forEach((id) => this.take({ id, error: e.message || "The computation failed" }));
        // It never came up.
        withoutWorker = true;
        open.forEach((id) => this.send(id));
      };
      return worker;
    } catch {
      withoutWorker = true;
      return null;
    }
  }

  private take(answer: Answer) {
    const asked = this.open.get(answer.id);
    if (!asked) return;
    if ("progress" in answer) return asked.progress?.(answer.progress);
    this.open.delete(answer.id);
    if ("error" in answer) asked.reject(new Error(answer.error));
    else asked.resolve(answer.result);
  }
}

/** The long computations of a dialog: whether one runs, what went wrong, a way to stop. They end when the dialog closes. */
export function useBackground() {
  const background = useMemo(() => new Background(), []);
  const [running, setRunning] = useState(0);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => background.stop, [background]);

  /** Do something that asks for jobs, and show what goes wrong with it. */
  const work = async (task: () => Promise<void>) => {
    setRunning((n) => n + 1);
    setError(null);
    try {
      await task();
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setRunning((n) => n - 1);
    }
  };
  return { ask: background.ask, stop: background.stop, work, busy: running > 0, error, setError };
}
