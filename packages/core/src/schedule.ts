// Validation of scheduled transitions: FixedTimedFiring_Single(t), FixedTimedFiring_Periodic(begin,
// repetition, end) and the plain "begin, repetition, end" text of a transition of kind "scheduled".
//
// A schedule is the list of times begin, begin + rep, begin + 2 rep, ... up to end. It is malformed
// when a value is not a finite number, the repetition is not positive, end lies before begin, or
// it asks for more firings than a simulation can take. Both the static net check (compile) and the
// simulator (parameterize) use these rules, so the editor reports a bad schedule before a run.

/** Most firings one scheduled transition may ask for in one simulation. */
export const MAX_SCHEDULED_FIRINGS = 10_000_000;

/** The evaluated schedule: a single time has rep 0 and end = begin. */
export interface Schedule {
  begin: number;
  rep: number;
  end: number;
}

/** How many expressions a schedule may have, by its form. */
export function scheduleArity(form: "single" | "periodic" | "text"): [min: number, max: number] {
  return form === "single" ? [1, 1] : form === "periodic" ? [2, 3] : [1, 3];
}

/**
 * Check evaluated schedule values. `values` holds 1 value (a single time) or 2-3 values (begin,
 * repetition and optionally end). `simEnd` is the end of the simulation, used when end is absent;
 * without it, a two-value schedule is only checked for begin and repetition. Returns a message
 * describing the first problem, or null when the schedule is well formed.
 */
export function scheduleProblem(values: number[], simEnd?: number): string | null {
  if (values.length < 1 || values.length > 3)
    return `a schedule has 1 value (a time) or 2-3 values (begin, repetition, end), not ${values.length}`;
  const label = values.length === 1 ? ["time"] : ["begin", "repetition", "end"];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v !== "number" || !Number.isFinite(v)) return `the ${label[i]} must be a finite number, not ${String(v)}`;
  }
  if (values.length === 1) return null;
  const [begin, rep] = values;
  if (!(rep > 0)) return `the repetition must be positive, not ${rep}`;
  const end = values.length === 3 ? values[2] : simEnd;
  if (end === undefined) return null;
  if (!Number.isFinite(end)) return `the end must be a finite number, not ${String(end)}`;
  if (end < begin) return `the end (${end}) lies before the begin (${begin})`;
  // Only firings at time 0 or later happen; count those.
  const first = Math.max(begin, 0);
  if (end >= first && (end - first) / rep > MAX_SCHEDULED_FIRINGS)
    return `it fires more than ${MAX_SCHEDULED_FIRINGS.toLocaleString("en")} times (repetition ${rep} between ${first} and ${end})`;
  return null;
}

/** The evaluated schedule for checked values (see scheduleProblem). */
export function toSchedule(values: number[], simEnd: number): Schedule {
  return values.length === 1 ? { begin: values[0], rep: 0, end: values[0] } : { begin: values[0], rep: values[1], end: values[2] ?? simEnd };
}

/**
 * The index of the first firing at or after time `from` (0 for none skipped): computed directly so
 * that a schedule that began long before `from` costs no loop over the skipped firings.
 */
export function firstFiringIndex(s: Schedule, from: number): number {
  if (s.begin >= from) return 0;
  if (!(s.rep > 0)) return 1; // a single time before `from` never fires
  let k = Math.max(0, Math.ceil((from - s.begin) / s.rep));
  // Correct rounding either way (a few steps at most; none once k is beyond exact integers).
  for (let i = 0; i < 4 && k > 0 && k - 1 !== k && s.begin + (k - 1) * s.rep >= from; i++) k--;
  for (let i = 0; i < 4 && k + 1 !== k && s.begin + k * s.rep < from; i++) k++;
  return k;
}
