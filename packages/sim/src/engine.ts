// One simulation run of a SimModel: Gillespie's direct method for stochastic transitions,
// immediate/deterministic/scheduled transitions as discrete events, and an ODE solver for
// continuous transitions. In hybrid nets the stochastic hazard is integrated along with the
// ODEs (dG/dt = a0(x)) and a stochastic transition fires when G reaches an Exp(1) threshold.

import { EvalEnv, evaluate, extent, firstFiringIndex, num } from "@pns/core";
import { SimArc, SimModel, SimTransition, SimulationError } from "./model";
import { MersenneTwister } from "./prng";
import { OdeSolverName, Stepper, makeStepper } from "./ode";

export interface EngineConfig {
  /** Output time points (evenly spaced, at least two). */
  times: Float64Array;
  solver: OdeSolverName;
  atol: number;
  rtol: number;
  /** Step size for fixed-step solvers and the initial step of adaptive ones. */
  step: number;
  /** Maximum number of ODE steps plus discrete events per run. */
  maxSteps: number;
}

export interface RunOutput {
  /** Marking per slot at each output point. */
  slots: Float64Array[];
  /** Per transition: firings in (t[k-1], t[k]] for discrete transitions, flux at t[k] for continuous ones. */
  trans: Float64Array[];
  /** Per observer (SimModel.observers): its value at each output point. */
  observers: Float64Array[];
  steps: number;
  events: number;
  truncated: boolean;
  /** Simulation time reached (end time unless truncated). */
  reached: number;
}

const ZERO_TIME_LIMIT = 100_000;

/** Rounds at most in which the outflows of empty places are fitted to their inflows. */
const MAX_FLOW_ROUNDS = 2_000;

/** An arc between a continuous place and the continuous transition with this index in `Engine.cont`. */
interface Pipe {
  i: number;
  arc: SimArc;
}

export class Engine {
  readonly n: number;
  readonly G: number;
  readonly stoch: SimTransition[];
  readonly imm: SimTransition[];
  readonly det: SimTransition[];
  readonly sched: SimTransition[];
  readonly cont: SimTransition[];
  /** For each transition, the stochastic transitions whose propensity may change when it fires. */
  private readonly deps: Int32Array[];
  /** Stochastic transitions that read places changed by continuous transitions. */
  private readonly stochCont: SimTransition[];
  private readonly stochStatic: SimTransition[];
  /** Immediate/deterministic transitions that read places changed by continuous transitions. */
  private readonly watch: SimTransition[];
  private readonly props: Float64Array;
  private readonly timers: Float64Array;
  private readonly schedIdx: Float64Array; // firing index per scheduled transition; may exceed 2^31
  private readonly y: Float64Array;
  private readonly y1: Float64Array;
  private readonly yt: Float64Array;
  private readonly yhi: Float64Array;
  /** The state at the start of the last accepted ODE step (for locating discrete changes). */
  private readonly yprev: Float64Array;
  private readonly scratch: Float64Array;
  private readonly contActive: Int32Array;
  /** Speed of each continuous transition (index in `cont`), worked out by `flows`. */
  private readonly speeds: Float64Array;
  /** 1 for each continuous transition that takes from an empty place and so waits for its inflow. */
  private readonly waits: Uint8Array;
  /** 1 for each place that stays empty because everything that flows in flows out again. */
  private readonly passing: Uint8Array;
  /** For each continuous place that is not fixed, the continuous transitions that fill it and those that drain it. */
  private readonly pipes: { slot: number; into: Pipe[]; out: Pipe[] }[];
  private readonly stepper: Stepper | null;
  private a0Static = 0;

  constructor(private readonly model: SimModel, private readonly cfg: EngineConfig) {
    const ts = model.transitions;
    this.n = model.slotCount;
    this.G = this.n;
    this.stoch = ts.filter((t) => t.kind === "stochastic");
    this.imm = ts.filter((t) => t.kind === "immediate");
    this.det = ts.filter((t) => t.kind === "deterministic");
    this.sched = ts.filter((t) => t.kind === "scheduled");
    this.cont = ts.filter((t) => t.kind === "continuous");
    const readers: number[][] = Array.from({ length: this.n }, () => []);
    for (const t of this.stoch) for (const s of t.reads) readers[s].push(t.index);
    this.deps = ts.map((t) => {
      const set = new Set<number>();
      for (const s of t.changes) for (const i of readers[s]) set.add(i);
      return Int32Array.from([...set].sort((a, b) => a - b));
    });
    const contChanged = new Uint8Array(this.n);
    for (const t of this.cont) for (const s of t.changes) contChanged[s] = 1;
    const readsCont = (t: SimTransition) => t.reads.some((s) => contChanged[s]);
    this.stochCont = this.stoch.filter(readsCont);
    this.stochStatic = this.stoch.filter((t) => !readsCont(t));
    this.watch = [...this.imm, ...this.det].filter(readsCont);
    this.props = new Float64Array(ts.length);
    this.timers = new Float64Array(ts.length);
    this.schedIdx = new Float64Array(ts.length);
    const nY = this.n + 1;
    this.y = new Float64Array(nY);
    this.y1 = new Float64Array(nY);
    this.yt = new Float64Array(nY);
    this.yhi = new Float64Array(nY);
    this.yprev = new Float64Array(nY);
    this.scratch = new Float64Array(Math.max(1, extent(ts.map((t) => t.inputs.length + t.outputs.length))[1]));
    const active: number[] = [];
    for (let s = 0; s < this.n; s++) if (contChanged[s]) active.push(s);
    this.contActive = Int32Array.from(active);
    this.speeds = new Float64Array(this.cont.length);
    this.waits = new Uint8Array(this.cont.length);
    this.passing = new Uint8Array(this.n);
    const pipes = new Map(active.map((slot) => [slot, { slot, into: [] as Pipe[], out: [] as Pipe[] }]));
    this.cont.forEach((t, i) => {
      for (const arc of t.inputs) if (arc.kind === "normal") pipes.get(arc.slot)?.out.push({ i, arc });
      for (const arc of t.outputs) pipes.get(arc.slot)?.into.push({ i, arc });
    });
    this.pipes = [...pipes.values()].filter((p) => p.out.length);
    if (this.cont.length) {
      const act = this.stoch.length ? [...active, this.G] : active;
      this.stepper = makeStepper(cfg.solver, nY, (yy, dy) => this.rhs(yy, dy), Int32Array.from(act), cfg.atol, cfg.rtol);
    } else this.stepper = null;
    const env = model.env;
    env.weight = (a) => this.w(a as SimArc);
  }

  // ---- evaluation helpers -------------------------------------------------

  private w(a: SimArc): number {
    if (!a.dynamic) return a.w;
    const v = num(evaluate(a.expr!, this.model.env));
    if (!(v >= 0)) throw new SimulationError(`An arc weight evaluated to ${v}`);
    return v;
  }

  private rate(t: SimTransition, x: Float64Array): number {
    const env = this.model.env;
    env.x = x;
    env.ctx = t;
    let v: number;
    try {
      v = num(evaluate(t.rate!, env));
    } catch (e) {
      throw new SimulationError(`${t.kind === "immediate" ? "Weight" : t.kind === "deterministic" ? "Delay" : "Rate"} of ${t.name}: ${(e as Error).message}`, t.id);
    }
    if (Number.isNaN(v)) throw new SimulationError(`Rate of ${t.name} is not a number`, t.id);
    return v;
  }

  /** Discrete enabling (stochastic, immediate, deterministic, scheduled transitions). */
  enabledDiscrete(t: SimTransition, x: Float64Array): boolean {
    const env = this.model.env;
    env.x = x;
    env.ctx = t;
    for (const a of t.inputs) {
      if (a.kind === "reset") continue;
      const v = x[a.slot];
      const w = this.w(a);
      switch (a.kind) {
        case "normal":
        case "read":
          if (v < w) return false;
          break;
        case "inhibitor":
          // A constant weight of 0 has no effect; one that became 0 in this marking blocks.
          if ((w > 0 || a.dynamic) && v >= w) return false;
          break;
        case "equal":
          if (Math.abs(v - w) > 1e-9) return false;
          break;
      }
    }
    if (t.capacitySlots.length) {
      const cap = this.model.capacity;
      for (const s of t.capacitySlots) {
        let v = x[s];
        for (const a of t.inputs) if (a.slot === s && a.kind === "normal") v -= this.w(a);
        if (t.inputs.some((a) => a.slot === s && a.kind === "reset")) v = 0;
        for (const a of t.outputs) if (a.slot === s) v += this.w(a);
        if (v > cap[s] + 1e-9) return false;
      }
    }
    return true;
  }

  /**
   * Continuous enabling: test arcs act as thresholds, and continuous pre-places must not be empty.
   * "waiting" means that only empty places are missing, which something may flow into.
   */
  private enabledContinuous(t: SimTransition, x: Float64Array): boolean | "waiting" {
    const env = this.model.env;
    env.x = x;
    env.ctx = t;
    const { slotContinuous, slotFixed } = this.model;
    let enabled: boolean | "waiting" = true;
    for (const a of t.inputs) {
      if (a.kind === "reset") continue;
      const v = x[a.slot];
      const w = this.w(a);
      switch (a.kind) {
        case "normal":
          if (!slotContinuous[a.slot]) {
            if (v < w) return false;
          } else if (v <= 0 && w > 0) {
            if (slotFixed[a.slot]) return false;
            enabled = "waiting";
          }
          break;
        case "read":
          if (v < w) return false;
          break;
        case "inhibitor":
          // A constant weight of 0 has no effect; one that became 0 in this marking blocks.
          if ((w > 0 || a.dynamic) && v >= w) return false;
          break;
        case "equal":
          if (Math.abs(v - w) > 1e-9) return false;
          break;
      }
    }
    return enabled;
  }

  propensity(t: SimTransition, x: Float64Array): number {
    if (!this.enabledDiscrete(t, x)) return 0;
    const r = this.rate(t, x);
    return r > 0 && Number.isFinite(r) ? r : r === Infinity ? Number.MAX_VALUE : 0;
  }

  /** The speed of a continuous transition at x. */
  flux(t: SimTransition, x: Float64Array): number {
    return this.flows(x)[this.cont.indexOf(t)];
  }

  /**
   * The speeds of all continuous transitions at x (in a buffer that the next call overwrites).
   *
   * An empty place passes on what flows into it, and no more: the transitions that take from it are
   * slowed down by the same factor. This is the limit of switching them on and off whenever the
   * place holds a little or nothing, which a solver can only follow in endless tiny steps.
   */
  private flows(x: Float64Array): Float64Array {
    const { speeds, waits, passing, cont } = this;
    let waiting = false;
    for (let i = 0; i < cont.length; i++) {
      const t = cont[i];
      speeds[i] = waits[i] = 0;
      const enabled = this.enabledContinuous(t, x);
      if (!enabled) continue;
      const r = this.rate(t, x);
      if (!Number.isFinite(r)) throw new SimulationError(`Rate of ${t.name} is ${r}`, t.id);
      if (!(r > 0)) continue;
      speeds[i] = r;
      if (enabled === "waiting") {
        waits[i] = 1;
        waiting = true;
      }
    }
    if (!waiting) return speeds;
    this.model.env.x = x;
    passing.fill(0);
    const weight = (p: Pipe) => {
      this.model.env.ctx = cont[p.i];
      return this.w(p.arc);
    };
    // The empty places something may be taken from, with the weights at x.
    const empty = this.pipes
      .filter((p) => x[p.slot] <= 0 && p.out.some(({ i }) => waits[i]))
      .map((p) => ({
        slot: p.slot,
        into: p.into.map((q) => ({ i: q.i, w: weight(q) })).filter((q) => q.w > 0 && speeds[q.i] > 0),
        out: p.out.map((q) => ({ i: q.i, w: weight(q) })).filter((q) => q.w > 0 && speeds[q.i] > 0),
      }));
    // A transition runs if something flows into each empty place it takes from, coming in the end
    // from a transition that does not wait. (Tokens cannot run round a circle of empty places.)
    const missing = new Map<number, number>();
    for (const p of empty) for (const q of p.out) missing.set(q.i, (missing.get(q.i) ?? 0) + 1);
    const running = new Set<number>();
    for (let i = 0; i < cont.length; i++) if (speeds[i] > 0 && !waits[i]) running.add(i);
    const dry = new Set(empty);
    for (let found = true; found; ) {
      found = false;
      for (const p of dry) {
        if (!p.into.some((q) => running.has(q.i))) continue;
        dry.delete(p);
        found = true;
        for (const q of p.out) {
          const left = missing.get(q.i)! - 1;
          missing.set(q.i, left);
          if (!left) running.add(q.i);
        }
      }
    }
    for (let i = 0; i < cont.length; i++) if (!running.has(i)) speeds[i] = 0;
    // Slow down the outflow of each empty place to its inflow, until no place needs it any more.
    const inflow = (p: (typeof empty)[number]) => p.into.reduce((s, q) => s + q.w * speeds[q.i], 0);
    const outflow = (p: (typeof empty)[number]) => p.out.reduce((s, q) => s + q.w * speeds[q.i], 0);
    for (let round = 0, change = 1; change > 1e-13 && round < MAX_FLOW_ROUNDS; round++) {
      change = 0;
      for (const p of empty) {
        const [a, b] = [inflow(p), outflow(p)];
        if (b <= a) continue;
        for (const i of new Set(p.out.map((q) => q.i))) speeds[i] *= a / b;
        change = Math.max(change, 1 - a / b);
      }
    }
    for (const p of empty) {
      const [a, b] = [inflow(p), outflow(p)];
      if (Math.abs(a - b) <= 1e-9 * a) passing[p.slot] = 1;
    }
    return speeds;
  }

  private rhs(yy: Float64Array, dy: Float64Array): void {
    dy.fill(0);
    const fx = this.model.slotFixed;
    this.passing.fill(0);
    const speeds = this.flows(yy);
    const env = this.model.env;
    for (let i = 0; i < this.cont.length; i++) {
      const v = speeds[i];
      if (v === 0) continue;
      const t = this.cont[i];
      env.ctx = t;
      for (const a of t.inputs) if (a.kind === "normal" && !fx[a.slot]) dy[a.slot] -= this.w(a) * v;
      for (const a of t.outputs) if (!fx[a.slot]) dy[a.slot] += this.w(a) * v;
    }
    for (const p of this.pipes) if (this.passing[p.slot]) dy[p.slot] = 0;
    if (this.stoch.length) {
      let a0 = this.a0Static;
      for (const t of this.stochCont) a0 += this.propensity(t, yy);
      dy[this.G] = a0;
    }
  }

  /** Fire a discrete transition on the current state. Weights are taken at the marking before firing. */
  private fire(t: SimTransition): void {
    const y = this.y;
    const env = this.model.env;
    env.x = y;
    env.ctx = t;
    const sc = this.scratch;
    let i = 0;
    for (const a of t.inputs) sc[i++] = a.kind === "normal" ? this.w(a) : 0;
    for (const a of t.outputs) sc[i++] = this.w(a);
    i = 0;
    const fx = this.model.slotFixed;
    for (const a of t.inputs) {
      if (a.kind === "normal" && !fx[a.slot]) y[a.slot] -= sc[i];
      i++;
    }
    for (const a of t.inputs) if (a.kind === "reset" && !fx[a.slot]) y[a.slot] = 0;
    for (const a of t.outputs) {
      if (!fx[a.slot]) y[a.slot] += sc[i];
      i++;
    }
  }

  private refreshAll(): void {
    const y = this.y;
    let s = 0;
    for (const t of this.stoch) {
      const p = this.propensity(t, y);
      this.props[t.index] = p;
      if (!this.stochCont.includes(t)) s += p;
    }
    this.a0Static = s;
  }

  private afterFire(t: SimTransition): void {
    const d = this.deps[t.index];
    if (!d.length) return;
    const ts = this.model.transitions;
    for (let k = 0; k < d.length; k++) this.props[d[k]] = this.propensity(ts[d[k]], this.y);
    let s = 0;
    for (const u of this.stochStatic) s += this.props[u.index];
    this.a0Static = s;
  }

  private refreshCont(): void {
    for (const t of this.stochCont) this.props[t.index] = this.propensity(t, this.y);
  }

  private nextSched(t: SimTransition): number {
    const s = t.sched;
    const k = this.schedIdx[t.index];
    if (k > 0 && !(s.rep > 0)) return Infinity;
    const tm = s.begin + k * s.rep;
    return tm > s.end + 1e-12 * Math.max(1, Math.abs(s.end)) ? Infinity : tm;
  }

  private discreteChanged(y: Float64Array = this.y): boolean {
    for (const t of this.watch) {
      const en = this.enabledDiscrete(t, y);
      if (t.kind === "immediate") {
        if (en && this.rate(t, y) > 0) return true;
      } else if (en === Number.isNaN(this.timers[t.index])) return true;
    }
    return false;
  }

  /**
   * One step of size h from the current y into y1. Returns the scaled error. A step that is too long
   * can try amounts at which a rate overflows or is not defined, although it is fine at every amount
   * the net really has. An adaptive solver then has to take a shorter step.
   */
  private tryStep(h: number, adaptive: boolean): number {
    try {
      return this.stepper!.step(this.y, h, this.y1);
    } catch (e) {
      if (!adaptive || !(e instanceof SimulationError)) throw e;
      this.flows(this.y); // throws again if the rate has no value at the start of the step either
      return Infinity;
    }
  }

  /**
   * A watched immediate or deterministic transition changed (became enabled or disabled) somewhere
   * in the last ODE step of size h, which went from yprev to the current y. Find the first point
   * where it has changed by bisection over steps of size s from yprev, set y to the state there and
   * return s. Without this the change would only be seen at the end of the step, which may be far
   * past the threshold crossing (adaptive steps grow up to the next output point).
   */
  private locateChange(h: number, t0: number): number {
    const y = this.y, yt = this.yt, yhi = this.yhi, yprev = this.yprev;
    const stepper = this.stepper!;
    const a = this.contActive;
    yhi.set(y);
    let lo = 0;
    let hi = h;
    const tol = 1e-12 * Math.max(1, Math.abs(t0) + h);
    for (let it = 0; it < 80 && hi - lo > tol; it++) {
      const s = 0.5 * (lo + hi);
      stepper.step(yprev, s, yt);
      for (let i = 0; i < a.length; i++) if (yt[a[i]] < 0) yt[a[i]] = 0;
      if (this.discreteChanged(yt)) {
        hi = s;
        yhi.set(yt);
      } else lo = s;
    }
    y.set(yhi);
    return hi;
  }

  // ---- the run --------------------------------------------------------------

  /**
   * Simulate once from x0. Yields the current time now and then (for progress and abort);
   * returns the sampled trajectory.
   */
  *run(x0: Float64Array, rng: MersenneTwister): Generator<number, RunOutput, void> {
    const { times, maxSteps } = this.cfg;
    const P = times.length;
    const start = times[0];
    const dt = (times[P - 1] - start) / (P - 1);
    const ts = this.model.transitions;
    const slots = Array.from({ length: this.n }, () => new Float64Array(P));
    const trans = ts.map(() => new Float64Array(P));
    const y = this.y;
    const G = this.G;
    y.set(x0);
    y[G] = 0;
    this.timers.fill(NaN);
    this.schedIdx.fill(0);
    // Firings scheduled before time 0 are skipped, computed directly rather than one by one.
    for (const t of this.sched) this.schedIdx[t.index] = firstFiringIndex(t.sched, 0);
    let now = 0;
    let k = 0;
    let steps = 0;
    let events = 0;
    let truncated = false;
    let iter = 0;
    let zeroTime = 0;
    let lastEventTime = -1;
    let xi = rng.exp1();
    let hCur = this.cfg.step;
    const adaptive = this.stepper?.adaptive ?? false;
    this.refreshAll();

    const count = (t: SimTransition) => {
      events++;
      steps++;
      if (now === lastEventTime) {
        if (++zeroTime > ZERO_TIME_LIMIT)
          throw new SimulationError(`Transitions keep firing at time ${now} without time passing (check immediate transitions such as ${t.name})`, t.id);
      } else {
        zeroTime = 0;
        lastEventTime = now;
      }
      let b = Math.ceil((now - start) / dt - 1e-9);
      if (b < 0) b = 0;
      if (b < P) trans[t.index][b]++;
    };
    const fireDiscrete = (t: SimTransition) => {
      this.fire(t);
      count(t);
      this.afterFire(t);
    };
    const record = (i: number) => {
      for (let s = 0; s < this.n; s++) slots[s][i] = y[s];
      const speeds = this.flows(y);
      this.cont.forEach((t, j) => (trans[t.index][i] = speeds[j]));
    };

    main: while (true) {
      if ((++iter & 1023) === 0) yield now;
      if (steps > maxSteps) {
        truncated = true;
        break;
      }
      // 1. Immediate transitions fire at once, chosen by their weights.
      if (this.imm.length) {
        while (true) {
          let total = 0;
          for (const t of this.imm) {
            const wgt = this.enabledDiscrete(t, y) ? this.rate(t, y) : 0;
            this.props[t.index] = wgt > 0 ? wgt : 0;
            total += this.props[t.index];
          }
          if (total <= 0) break;
          let r = rng.random() * total;
          let pick = this.imm[this.imm.length - 1];
          for (const t of this.imm) {
            if (this.props[t.index] <= 0) continue;
            r -= this.props[t.index];
            if (r < 0) {
              pick = t;
              break;
            }
          }
          fireDiscrete(pick);
          if (steps > maxSteps) continue main;
        }
      }
      // 2. Deterministic transitions: start the clock when enabled, stop it when disabled.
      for (const t of this.det) {
        const en = this.enabledDiscrete(t, y);
        if (!en) this.timers[t.index] = NaN;
        else if (Number.isNaN(this.timers[t.index])) {
          const d = this.rate(t, y);
          if (!(d >= 0)) throw new SimulationError(`Delay of ${t.name} must not be negative`, t.id);
          this.timers[t.index] = now + d;
        }
      }
      // 3. Next timed event.
      let tDisc = Infinity;
      let due: SimTransition | null = null;
      for (const t of this.det) {
        const tm = this.timers[t.index];
        if (tm < tDisc) {
          tDisc = tm;
          due = t;
        }
      }
      for (const t of this.sched) {
        const tm = this.nextSched(t);
        if (tm < tDisc) {
          tDisc = tm;
          due = t;
        }
      }
      if (tDisc <= now && due) {
        if (due.kind === "scheduled") this.schedIdx[due.index]++;
        else this.timers[due.index] = NaN;
        if (this.enabledDiscrete(due, y)) fireDiscrete(due);
        else steps++;
        continue;
      }
      // 4. Output points reached.
      while (k < P && times[k] <= now) record(k++);
      if (k >= P) break;
      const tStop = Math.min(tDisc, times[k]);

      // 5. Let time pass until tStop or a stochastic event.
      if (!this.stepper) {
        let a0 = 0;
        for (const t of this.stoch) a0 += this.props[t.index];
        if (a0 > 0) {
          const tEv = now + (xi - y[G]) / a0;
          if (tEv < tStop) {
            now = tEv;
            this.stochasticEvent(rng, a0, fireDiscrete);
            xi = rng.exp1();
            y[G] = 0;
            continue;
          }
        }
        y[G] += a0 * (tStop - now);
        now = tStop;
        continue;
      }
      const stepper = this.stepper;
      const y1 = this.y1;
      while (now < tStop) {
        if (steps > maxSteps) continue main;
        const left = tStop - now;
        if (left <= 1e-13 * Math.max(1, Math.abs(tStop))) {
          now = tStop;
          break;
        }
        const h = Math.min(hCur, left);
        const err = this.tryStep(h, adaptive);
        steps++;
        if (adaptive && !(err <= 1)) {
          hCur = h * (Number.isFinite(err) ? Math.max(0.1, 0.9 * Math.pow(err, -stepper.exponent)) : 0.1);
          if (hCur < 1e-14 * Math.max(1, Math.abs(now)))
            throw new SimulationError(`Step size too small at time ${now}; the system may be stiff (try the rosenbrock solver)`);
          continue;
        }
        // The step may hold several events; it ends at the first of them.
        const tPrev = now;
        let hDone = h;
        this.yprev.set(y);
        let stochastic = this.stoch.length > 0 && y1[G] >= xi;
        if (stochastic) {
          hDone = this.locate(h, xi);
          now = tPrev + hDone;
        } else {
          y.set(y1);
          now = h === left ? tStop : now + h;
        }
        // A place driven below zero: end the step where it reaches zero instead of clamping the
        // overshoot away, which would create mass (the flow's output already received it).
        if (this.negative()) {
          const s = this.locateZero(hDone, tPrev);
          if (s < hDone) {
            hDone = s;
            now = tPrev + s;
            stochastic = false;
          }
        }
        this.clamp();
        if (adaptive && !stochastic) hCur = h * (err > 0 ? Math.min(5, Math.max(0.2, 0.9 * Math.pow(err, -stepper.exponent))) : 5);
        const changed = this.watch.length > 0 && this.discreteChanged();
        if (changed) {
          // Move back to where the change happened, so the discrete event fires on time.
          const s = this.locateChange(hDone, tPrev);
          if (s < hDone) {
            now = tPrev + s;
            stochastic = false;
          }
        }
        if (!changed && !stochastic) continue;
        this.refreshCont();
        if (stochastic) {
          let a0 = 0;
          for (const t of this.stoch) a0 += this.props[t.index];
          if (a0 > 0) this.stochasticEvent(rng, a0, fireDiscrete);
          xi = rng.exp1();
          y[G] = 0;
        }
        continue main;
      }
      if (this.stochCont.length) this.refreshCont();
    }
    if (truncated) {
      for (let i = k; i < P; i++) {
        for (const s of slots) s[i] = NaN;
        for (const tr of trans) tr[i] = NaN;
      }
    }
    const observers = this.observe(slots, trans, truncated ? k : P);
    return { slots, trans, observers, steps, events, truncated, reached: truncated ? now : times[P - 1] };
  }

  /**
   * Observer values at the first `valid` output points (NaN after them), computed from the recorded
   * markings. Transition names in transition observers stand for the transition's current rate:
   * the hazard of a stochastic transition, the flux of a continuous one, and the firings in the
   * output interval for immediate, deterministic and scheduled transitions.
   */
  observe(slots: Float64Array[], trans: Float64Array[], valid: number): Float64Array[] {
    const obs = this.model.observers;
    const P = this.cfg.times.length;
    const out = obs.map(() => new Float64Array(P).fill(NaN));
    if (!obs.length) return out;
    const env = this.model.env;
    const x = new Float64Array(this.n);
    const byName = new Map(this.model.transitions.map((t) => [t.name, t]));
    let point = 0;
    const transEnv: EvalEnv = {
      lookup: (name) => {
        const t = byName.get(name);
        if (!t) return env.lookup(name);
        if (t.kind === "stochastic") return this.propensity(t, x);
        // Recorded: the flux of a continuous transition, the firings of the others.
        return trans[t.index][point];
      },
      call: (name, args) => env.call(name, args),
      functions: env.functions,
    };
    for (point = 0; point < valid; point++) {
      for (let s = 0; s < this.n; s++) x[s] = slots[s][point];
      obs.forEach((o, j) => {
        env.x = x;
        env.ctx = null;
        let v: number;
        try {
          v = num(evaluate(o.expr, o.kind === "place" ? env : transEnv));
        } catch (e) {
          throw new SimulationError(`Observer ${o.name}: ${(e as Error).message}`);
        }
        out[j][point] = v;
      });
    }
    return out;
  }

  private stochasticEvent(rng: MersenneTwister, a0: number, fire: (t: SimTransition) => void): void {
    let r = rng.random() * a0;
    let pick: SimTransition | null = null;
    for (const t of this.stoch) {
      const p = this.props[t.index];
      if (p <= 0) continue;
      pick = t;
      r -= p;
      if (r < 0) break;
    }
    if (pick) fire(pick);
  }

  /** Find the step size s in (0, h] at which the integrated hazard reaches xi; leaves y at that point. */
  private locate(h: number, xi: number): number {
    const y = this.y, G = this.G, yt = this.yt, yhi = this.yhi;
    const stepper = this.stepper!;
    yhi.set(this.y1);
    let lo = 0, glo = y[G] - xi;
    let hi = h, ghi = yhi[G] - xi;
    let ghiTrue = ghi;
    let side = 0;
    for (let it = 0; it < 60; it++) {
      if (hi - lo <= 1e-12 * Math.max(1, h) || ghiTrue <= 1e-12 * Math.max(1, xi)) break;
      let s = lo - (glo * (hi - lo)) / (ghi - glo);
      if (!(s > lo && s < hi)) s = 0.5 * (lo + hi);
      stepper.step(y, s, yt);
      const g = yt[G] - xi;
      if (g >= 0) {
        hi = s;
        ghi = ghiTrue = g;
        yhi.set(yt);
        if (side === 1) glo /= 2;
        side = 1;
      } else {
        lo = s;
        glo = g;
        if (side === -1) ghi /= 2;
        side = -1;
      }
    }
    y.set(yhi);
    return hi;
  }

  /** Some continuous place is below zero (by more than rounding). */
  private negative(y: Float64Array = this.y): boolean {
    const a = this.contActive;
    for (let i = 0; i < a.length; i++) {
      const v = y[a[i]];
      if (v < 0 && v < -1e-12 * Math.max(1, Math.abs(this.yprev[a[i]]))) return true;
    }
    return false;
  }

  /**
   * The last ODE step of size h (from yprev to y) drove a continuous place below zero. Find by
   * bisection the step size s at which the first place reaches zero, set y to the state there
   * and return s. The remaining overshoot is within rounding, so clamping it changes no mass.
   */
  private locateZero(h: number, t0: number): number {
    const y = this.y, yt = this.yt, yhi = this.yhi, yprev = this.yprev;
    const stepper = this.stepper!;
    yhi.set(y);
    let lo = 0;
    let hi = h;
    const tol = 1e-13 * Math.max(1, Math.abs(t0) + h);
    for (let it = 0; it < 80 && hi - lo > tol; it++) {
      const s = 0.5 * (lo + hi);
      stepper.step(yprev, s, yt);
      if (this.negative(yt)) {
        hi = s;
        yhi.set(yt);
      } else lo = s;
    }
    y.set(yhi);
    return hi;
  }

  private clamp(): void {
    const y = this.y;
    const a = this.contActive;
    for (let i = 0; i < a.length; i++) if (y[a[i]] < 0) y[a[i]] = 0;
  }
}
