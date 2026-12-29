// The conference room of Konios (2015), chapter 7, on its complete sequential state space. thesis.test.ts
// explores a part of it, on which 11 of the 21 verdicts stay open; here all of them are decided.
// The graph needs about 11 GB of memory and five minutes, so this file runs on request only:
//
//   THESIS_COMPLETE=1 NODE_OPTIONS=--max-old-space-size=9000 npx vitest run packages/analysis/test/thesis-complete.test.ts

import { expect, it } from "vitest";
import { CtlChecker, buildTransitionSystem, deadStates, findPaths } from "@pns/analysis";
import { ambientConferenceRoomTapn } from "../../apn/src/cases";
import { THESIS_FORMULAS, THESIS_PATHS } from "./thesis-formulas";

/** The two formulas whose verdict differs from the thesis; the reasons are in thesis.test.ts. */
const DIFFERENT = ["7.11/conference", "7.17a/conference"];

it.skipIf(!process.env.THESIS_COMPLETE)("conference room, colour-blind and one transition at a time: 19 of 21 verdicts and all path lengths", { timeout: 1_800_000 }, () => {
  const ts = buildTransitionSystem(ambientConferenceRoomTapn(), { projection: "colourBlind", semantics: "interleaving", maxStates: 9_000_000 });
  expect(ts.complete).toBe(true);
  expect([ts.markings.length, ts.edgeTo.length, deadStates(ts).length]).toEqual([8_444_887, 90_397_074, 1]);
  const checker = new CtlChecker(ts);
  const formulas = THESIS_FORMULAS.filter((f) => f.net === "conference" && !f.untranscribable);
  expect(formulas).toHaveLength(21);
  const different = formulas.filter((f) => checker.check(f.text).status !== String(f.expected)).map((f) => f.id);
  expect(different).toEqual(DIFFERENT);
  for (const p of THESIS_PATHS) if (p.net === "conference") expect(findPaths(ts, { target: p.target }).shortestLength, p.id).toBe(p.length);
});
