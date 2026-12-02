// Scalability of state-space exploration, CTL model checking and stubborn-set reduction on net
// families with known state counts (see packages/analysis/test/families.ts), from 10^4 to over
// 10^6 states. Run with `pnpm bench`; absolute times depend on the machine, so compare runs on one
// machine before and after a change. Correctness at these sizes is tested in scale.test.ts.
import { bench, describe } from "vitest";
import { checkCtl, explore, interleavingSystem, stubbornSystem, toPTNet } from "@pns/analysis";
import { oneShots, philosophers, ring, toggles } from "../packages/analysis/test/families";

const LIMIT = 5_000_000;
const opts = { iterations: 3, warmupIterations: 1 };

describe("reachability graph (explore)", () => {
  const t14 = toPTNet(toggles(14));
  const t18 = toPTNet(toggles(18));
  const r12 = toPTNet(ring(12, 10));
  const r13 = toPTNet(ring(13, 11));
  const ph24 = toPTNet(philosophers(24));
  const ph30 = toPTNet(philosophers(30));
  bench("toggles(14): 16,384 states, 229,376 edges", () => void explore(t14, LIMIT), opts);
  bench("toggles(18): 262,144 states, 4,718,592 edges", () => void explore(t18, LIMIT), opts);
  bench("ring(12, 10): 352,716 states", () => void explore(r12, LIMIT), opts);
  bench("ring(13, 11): 1,352,078 states", () => void explore(r13, LIMIT), opts);
  bench("philosophers(24): 103,682 states", () => void explore(ph24, LIMIT), opts);
  bench("philosophers(30): 1,860,498 states", () => void explore(ph30, LIMIT), { iterations: 1, warmupIterations: 0 });
});

describe("CTL on large transition systems", () => {
  const ts14 = interleavingSystem(toPTNet(toggles(14)), { maxStates: LIMIT });
  const allOff = Array.from({ length: 14 }, (_, i) => `off${i} = 1`).join(" & ");
  const ph = interleavingSystem(toPTNet(philosophers(24)), { maxStates: LIMIT });
  bench("AG EF (all off) on toggles(14), 16,384 states", () => void checkCtl(ts14, `AG(EF(${allOff}))`), opts);
  bench("AG !deadlock on philosophers(24), 103,682 states", () => void checkCtl(ph, "AG(!deadlock)"), opts);
  bench("AG !(eat0 & eat1) on philosophers(24)", () => void checkCtl(ph, "AG(!(eat0 = 1 & eat1 = 1))"), opts);
});

describe("stubborn sets versus the full graph", () => {
  const one = toPTNet(oneShots(18));
  const ph = toPTNet(philosophers(20));
  bench("oneShots(18), full graph: 262,144 states", () => void explore(one, LIMIT), opts);
  bench("oneShots(18), stubborn graph: 19 states", () => void stubbornSystem(one), opts);
  bench("philosophers(20), full graph: 15,127 states", () => void explore(ph, LIMIT), opts);
  bench("philosophers(20), stubborn graph", () => void stubbornSystem(ph), opts);
});
