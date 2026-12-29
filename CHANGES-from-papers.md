# Donwinne: what changed and how it was checked

Donwinne, improved from two publications:

- **Framework chapter:** Konios et al., *A Modular Framework for Modelling and Verification of Activities in Ambient Intelligent Systems*, HCII 2023, LNCS 14029.
- **Slicing survey:** Khan, Konios and Guelfi, *A Survey of Petri Nets Slicing*, ACM Computing Surveys 51(5), 2018.

## What was already there

The project already covered the thesis material the chapter builds on:

- APNs and T-APNs
- basic, root and one step nets
- forward and backward composition
- the construction φ, which matches the chapter's Post_NEW and M'0 exactly
- the equivalence check, the concurrent reachability graph, unfolding and CTL

All of it was kept as it was.

## What is new

1. **Petri net slicing.** The new file is `packages/analysis/src/slicing.ts`. It has the twelve algorithms of the survey:
   - Rakow's CTL\*-X (Alg. 1), safety (Alg. 2) and basic slicing (Fig. 7)
   - APNSlicing (Alg. 3), abstract slicing (Alg. 4), and abstract slicing that also drops parallel transitions (Sec. 8.4)
   - Llorens backward (Alg. 7), forward (Alg. 8), backward and forward together, and trace slicing (Alg. 9)
   - Wangyang slicing on the local reachability graph (Alg. 10) and concerned slicing (Alg. 11)

   Around the algorithms:
   - Lee's invariant slices (Alg. 5) and Chang's concurrency sets (Alg. 6).
   - The evolution check of Sec. 8.3, which says whether a change to the net keeps a verdict or needs a new check.
   - The criterion can be read from a CTL formula.
   - A slice can be turned back into an editable net, ready for PNML export.

   The algorithms work on every discrete net class:
   - Coloured nets, APNs and T-APNs are unfolded first, as the framework does.
   - Read, inhibitor, equal and reset arcs are handled, and so are marking-dependent weights, logical places and capacities.
   - A capacity counts only when the P-invariants can't show it is never reached. That is what lets abstract slicing reduce a T-APN the way Fig. 10 of the chapter does.
2. **Stubborn-set reduction.** The new file is `packages/analysis/src/stubborn.ts`. The reduced state space keeps every deadlock. When you give it the places a property reads (the visibility condition plus Valmari's ignoring proviso), it also keeps every reachable marking of those places, so AG and EF properties over them keep their verdicts.
3. **The framework pipeline.** The new file is `packages/editor/src/framework.ts`. It runs the chapter's Fig. 1 end to end: APN, then T-APN, then the unfolding, then the slice. For each stage it measures the state space with single steps, single steps with stubborn sets, and maximal steps (Sec. 6). It checks every property on both the whole net and the slice. When the whole net is too big, AG and EF properties are checked on the stubborn-set graph instead.
4. **Editor.** There are two new dialogs:
   - **Analyse > Slice the net…**: pick the algorithm and the criterion (places or a CTL formula), compare the state spaces, highlight the slice, open it as a new net, or export it as PNML.
   - **Analyse > Ambient > Framework pipeline…**: has a button that fills in the chapter's properties φ1 and φ2.

   Both dialogs are also in the desktop app's menus.
5. **Speed and memory for big models.** State-space exploration was rewritten:
   - Markings are stored in chunked Int32 arrays with an open-addressing hash table, with no string keys.
   - Each step is applied and undone in place, and the hash is updated incrementally.
   - Only the transitions whose input places changed are tried at each marking.

   Measured results:

   | Model | Before | After |
   | --- | --- | --- |
   | Net with 131,000 states | 1215 ms, 231 MB | 447 ms, 39 MB |
   | Net with 3,000 dead transitions | 3.2 s | 1.3 s |

   The maximal-step graph uses the same store.
6. **Docs and benchmarks.**
   - New page `docs/slicing.md`.
   - README, `docs/analysis.md` and `docs/architecture.md` are updated.
   - The slicing and stubborn-set runs are added to `bench/engine.bench.ts`.

## How it was checked

- **Tests:** 637 pass (613 before, plus 24 new ones). `pnpm typecheck` is clean, the desktop app typechecks, and `pnpm build` succeeds.
- **The chapter's example (Figs 7–10).** The construction gives Post_NEW and M'0 exactly. Abstract slicing for Q = {p3b, p3w, p3g, p3l} keeps 16 places and the 10 transitions of t1, t2, t4, t5 and t7, as in Fig. 10. The state space drops from 256 to 16 states with single steps, and from 5 to 4 with maximal steps. φ1 and φ2 are true on both the net and the slice, and N and φ(N) are equivalent.
- **The survey's Fig. 7.** The basic, CTL\*-X and safety slices contain exactly the places and transitions in the figure.
- **Random nets.** The slices were compared against the full state space on 300 random nets with read and inhibitor arcs and capacities:
  - Every model-checking slice reaches exactly the same criterion markings as the full net.
  - Backward slicing keeps every transition that feeds the criterion, and forward slicing keeps every transition that can fire.
  - Stubborn sets find exactly the same deadlocks and, for the given places, exactly the same markings.
- **In the browser.** The chapter's example was loaded in the built web app and both dialogs were run. Opening the slice works, and there were no console errors.
- **Benchmarks** (`pnpm bench`):

  | Run | Time |
  | --- | --- |
  | Abstract slice of the garage T-APN | 31 ms |
  | Stubborn-set graph of the garage T-APN | 14 ms, 355 states, where the full graph has over 2 million |

## Known differences

- **Survey Fig. 7 state counts.** The slices match the figure, but the survey's state counts (60/24/12/9) don't. The figure doesn't fully give the initial marking. With every place marked once, the counts are 112/28/14/14, in the same order as Table 1.
- **Setup.** Run `pnpm install` before building or testing.

## Update 2: Help > Docs

**Help > Docs** (F1, also in the desktop app's Help menu) opens the full user guide inside Donwinne. It works offline.

**The viewer** (`packages/editor/src/docs/`):

- **Pages.** 12 pages in 4 groups: Start here, Using Donwinne, Analysis and verification, and Reference. The left side lists every page, with the open page's headings under its name. Back (Alt+←) and previous/next buttons move between pages. Each heading has a **#** link that copies its address.
- **Search.** Every section of every page is searched as you type (press / or Ctrl+K to jump to the box):
  - It matches the start of words and ignores plurals.
  - It knows other spellings, so *color* finds *colour*.
  - Quotes search for an exact phrase.
  - Each result shows the page, the section and a snippet with the words marked. Arrow keys and Enter open a result, and the searched words stay highlighted on the page.
- **Safety.** The markdown is rendered without innerHTML. Links to other sites and to source files are checked.
- **Layout.** It works on phones, where the page list becomes a drawer, and in dark mode.

**New pages:**

- **Getting started:** the screen, a first net in five steps, saving, the examples, and how to use the docs.
- **Every feature, A to Z:** each menu item, button, key and option, with a link to its details (177 links).
- **Questions and troubleshooting:** what each message means and what to do about it, plus known limitations.

**Updated pages:** the editor, net classes and slicing pages were updated for the new features.

**New pictures:** 9 screenshots (the five getting-started steps, docs search, the slicing dialog, the framework pipeline, an opened slice) and 3 diagrams (the firing rule, slicing, stubborn sets).

**Bugs found and fixed during the sweep:**

- **Fig. 3.1 example (from Konios's thesis).** "Net properties" and the framework pipeline failed with "b is not in colour set W of p5". The unfolding now skips bindings whose arcs would put a colour outside a place's colour set. Inhibitor arcs on such colours are ignored.
- **APNs that are not composite step nets.** The framework pipeline now carries on with the APN itself when the construction φ doesn't apply, and says so.
- **Clearer error message.** "Unknown criterion place" now shows how place names are written in the open net.

**How it was checked:**

- 653 tests pass, including 14 new docs tests. They check that every page is registered and renders, that every internal link, anchor and image resolves, and how search ranks results. They also check that every toolbar menu item can be found by search.
- `pnpm typecheck` is clean and `pnpm build` succeeds.
- A browser sweep of the built app covered:
  - all 13 examples with every Analyse dialog, and the token game
  - all 12 docs pages: 0 broken images, all 177 feature-index links working, 0 console errors
  - phone width and dark mode

**Docker fix.** The Docker build failed because `.dockerignore` left out the whole `docs` folder, which the docs test and Help > Docs need. The image now copies `docs/` but still leaves out `docs/examples` and `docs/thesis`. The test that checks links to source files runs only in a full checkout, because the image doesn't contain every source file. Building the image now runs 653 tests, with that one test skipped, and the web build succeeds. In the running container, Help > Docs, search and pictures all work.

## Update 3: UI bugs, security, unused code and a full robustness review

**Slice dialog layout.** In the Slice dialog the fields ran into each other: the shared form grid gave each field a 150px column, but the inputs had fixed pixel widths and spilled into the next column. The grid is fixed for every dialog that uses it: each field now fills its column and wraps on narrow screens.

**Every screen size.** An automatic layout check was built. It opens every menu, every dialog and the token game for 7 examples, on phone (390px), tablet (820px), laptop (1366px), desktop (1920px) and ultrawide (3440px) screens. It looks for overlapping controls, sideways scrolling, dialogs larger than the screen, and text cut off inside buttons.
- It catches the Slice dialog bug above.
- It found one more real bug: on phones the last bottom-panel tab ran under the Hide button. The tabs now scroll on their own, with a fade at the edge to show there is more.
- Everything else is clean.

**Accessibility** was checked with axe-core against WCAG 2.2 AA, on every dialog in both themes. These were fixed:
- **Contrast.** Selected tabs and buttons, the Yes/No pills, the Edit/Simulate switch and error messages in dark mode were all below 4.5:1.
- **Bottom panel.** Its tab bar was built wrongly for screen readers.
- **Targets.** Two click targets were smaller than 24px.
- **Keyboard.** Scrolling panels couldn't be reached with the keyboard, and Escape on a menu lost the keyboard focus.
- **Reachability graph.** It nested its clickable states inside an "image".

The result is 0 issues in light and dark mode.

**Security.**
- **Dependencies.** `pnpm audit` found 38 known vulnerabilities (3 critical), all in development tools (vitest and its bundled vite, and the desktop packager). Upgrades:
  - vitest 2 → 4
  - vite 5 → 7
  - Electron 44.9 → 44.11 and electron-builder 26.15 → 26.18
  - two transitive packages pinned to patched versions

  Result: 0 known vulnerabilities. Vite 7 needs Node 20.19 or newer, which the docs and `package.json` now say.
- **Desktop app.**
  - It now denies camera, microphone, location, notification and other device access; only clipboard writing is allowed.
  - Every IPC call is checked to come from the app's own page.
  - Export data is type-checked.
- **Web.** The page's Content Security Policy also blocks plugins, `<base>` changes and form posts. nginx hides its version and sends `Cross-Origin-Opener-Policy`.

**Unused and redundant code.**
- Removed 13 functions nothing called, plus 18 unused variables, parameters and imports.
- Made 93 exported names that were only used inside their own file private.
- Removed a duplicate list of net classes that could drift from the real rule.
- The compiler now rejects unused code (`noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`).

**Robustness.**
- **Fuzzing.** A new test feeds damaged files to all five importers (native, PNML, Snoopy, ANDL/CANDL, DNF); each net that still loads is then analysed and saved again. 15,000 damaged files caused no crashes. It runs in the normal suite at a smaller size.
- **A real crash, fixed.** Expressions or CTL formulas nested about 1,000 deep, or with 5,000 chained terms, crashed with a stack overflow. They now get a clear message.
- **Random-click testing.** Thousands of random clicks, keys, drags and typing in the built app, on laptop and phone sizes, recorded no errors.

**From the papers.** All 12 slicing algorithms of the survey were already in the app. Three more techniques from the survey were only in the engine, and are now in **Analyse > Slice the net…**:
- **Divide the net into parts.** Lee's invariant slices (Alg. 5) and Chang's concurrency sets (Alg. 6), each part with a Highlight button.
- **The evolution check (Sec. 8.3).** The dialog remembers its last slice while you edit the same model. Reopen it after a change and it answers "Does this change need a new check?" with Yes or No, listing the changes and marking those inside the slice.

**Checks.**
- 662 tests pass (8 new).
- Typecheck is clean, also with the stricter settings and for the desktop app.
- The web build succeeds, and 0 vulnerabilities are known.
- The browser sweep of every example, dialog and docs page found 0 errors.
- The Docker steps pass from a clean copy with the frozen lockfile.

## Update 4: the full Fig. 1 loop of the framework chapter

The question was whether the chapter's Fig. 1 (Model APNs → T-APNs → Unfolded T-APNs → Slicing → Sliced net → Model checking → Property fulfilled?, with Properties feeding slicing and model checking, and "no" looping back to modelling) is implemented.

**Before this update:** every forward box was there (Analyse > Ambient > Framework pipeline…), but the decision and the "no" arrow were not. The dialog printed true/false per property, with no overall answer, no counterexample and no way back to the model.

**Now:**

| Fig. 1 box or arrow | Where it is |
| --- | --- |
| Model APNs | The open APN (building blocks, forward/backward composition) |
| T-APNs | `constructTapn` (φ, Def. 10) plus the CRG isomorphism check |
| Unfolded T-APNs | `toPTNet` (Sec. 4.2) |
| Properties → Slicing | The places of the CTL properties form the criterion (`criterionFromCtl`) |
| Slicing → Sliced net | Abstract slicing by default (Sec. 5); 7 other model-checking slicers selectable |
| Properties → Model checking | `checkCtl` on the whole net (stubborn-set fallback for AG/EF) and on the slice |
| Property fulfilled? | New: a Yes/No/Unknown banner for all properties and a Fulfilled? column per property, saying which graph decided |
| yes → end / no → back to modelling | New: a counterexample (or witness) per property, **Replay on the model** in the token game (APN names and modes), **Open the slice and replay** when only the slice could decide, **Back to modelling**, and the dialog remembers properties and runs so you can **Run again on the changed model**; **Runs on this model** lists each answer |

Other changes:
- The dialog draws Fig. 1 as a row of boxes that fill in as the run gets there (wraps on phones).
- When the whole net is too big, the slice now decides a property, but only if the slicing algorithm preserves that kind of property (`slicePreserves`, survey Table 3). Otherwise the answer is Unknown, with the reason.
- A violated AG or reachable EF is now answered from the explored part of the full graph before falling back to stubborn sets, which gives shorter counterexamples.
- The stage-size table (Figs 11 and 12) moved into a collapsible section.
- "History (1 steps)" in the token game now says "1 step".
- Docs: slicing.md (Property fulfilled?, Back to modelling), feature-index, FAQ, and two new screenshots.

**Checked:** 665 tests pass (3 new framework tests), typecheck clean, build OK. In the browser on Fig. 4.10, `AG(p3[b] == 0)` gives No with a one-step counterexample; Replay puts the APN at step {(t1,b)} with a b token on p3. On the garage with a 200-state limit, the slice decides `AG(EF(exit[1] == 0))` and its 5-step counterexample replays on the opened slice. axe shows no violations in either theme, and nothing overflows on phone, laptop or desktop.

## Update 5: the source-code audit

Each finding was checked against the code, the slicing survey and the chapter before changing anything.

| Finding | Verdict | What was done |
| --- | --- | --- |
| EF classed as a safety property (critical) | **Not a bug, kept.** EF s is reachability, the negation of the safety property AG ¬s, not liveness. Rakow's safety slice reaches exactly the criterion markings the net reaches: a slice firing sequence runs unchanged in the net, and a net sequence without the dropped transitions (which only take tokens away) runs in the slice. So AG ¬s, and with it EF s, keeps its verdict. Liveness (AF, EG, AG EF) is not kept and was never classed as safety. | New tests: EF/AG verdicts equal on 200 random nets with every arc kind; AF shown to change on a safety slice and classed as not safety. The reasoning is now written in the code and docs, so it isn't "fixed" by mistake later. |
| Evaluation errors become false deadlocks (critical) | **Real bug, fixed.** A marking-dependent weight that is negative or fractional at a marking made that state "dead" in a "complete" graph. | Such states are now *unresolved*: never dead, marked open, and the graph is incomplete. Fixed in the interleaving explorer, stubborn sets (no reduction at those states either), the properties report, the conflict check, and both reachability-graph builders. Verdicts that depend on them are now Unknown. |
| Wangyang slicing and weighted inhibitor arcs (high) | **Real bug, fixed.** The local reachability graph only knows "marked or not", but treated any token as blocking an inhibitor arc of weight 2 or more, dropping transitions that can fire. | Inhibitor arcs block only at weight 1, equal arcs of weight 0 need an empty place, and marking-dependent weights no longer block. Tests for each case. |
| Maximal steps not used for verdicts (high) | **Real gap, fixed.** The chapter verifies φ1 and φ2 under single and maximal steps (Sec. 6, Figs 11 and 12), but the pipeline only counted maximal-step states. | New "Check with single steps / maximal steps" option. Under maximal steps, the net is checked on its maximal-step graph (the CRG of φ(N) for ambient nets: 5 states on Fig. 4.10, as in Fig. 12). Slices never decide there, since slicing changes which steps are maximal. Counterexamples replay as steps on APNs. |
| Errors making incomplete exploration look complete (high) | **Same root as the deadlock bug**, fixed with it. "Too many bindings" errors now also mark a state unresolved. | Covered by the tests above. |
| Extended-arc slicing cases (medium) | **Now tested.** | The random-net test that compares each exact slice with the full state space now also covers reset arcs, equal arcs and inhibitor arcs of weight up to 3, and checks those arc kinds actually occur. All six model-checking slicers pass. |
| Partial unfolding / testing (medium) | **No change needed.** The survey says Khan et al. used a partial unfolding but "any unfolding technique can be used". The chapter uses Liu et al.'s transition unfolding, which Donwinne follows: the unfolded Fig. 9 net has the chapter's 28 places and 16 transitions. The testing-context slicers (backward, forward, Llorens, Wangyang, concerned, trace) are all present. | None. |

**Checked:** 676 tests pass (11 new), typecheck clean, build OK. In the browser, Fig. 4.10 with maximal steps gives a one-step counterexample {(t1,b),(t1,w)} that replays on the APN. No accessibility issues or overflow on phone and laptop.

## Update 6: version 0.4.0 and the desktop release workflow

- **Version 0.4.0** in every package.json, `packages/editor/src/version.ts` (shown in Help > About and written into exported files), the README badge and the file-formats doc. The existing test that checks the versions agree passes.
- **`.github/workflows/desktop-release.yml`**: on each push to `main` (or by hand from the Actions tab) it reads the version. If no tag `v<version>` exists, it:
  1. checks every package.json has the same version,
  2. runs the type check and all tests,
  3. builds the installers on GitHub's Linux, Windows and macOS machines (AppImage and deb; NSIS .exe; dmg for Apple silicon and Intel),
  4. creates the GitHub release `v<version>` with the installers and generated release notes.

  If the tag already exists, nothing is built, so ordinary pushes don't make releases. Signing and notarisation are optional; the secrets are listed at the top of the workflow.
- **Fixed on the way:** the Linux .deb build failed ("Please specify project homepage"). `homepage` is now set in `apps/desktop/package.json`. A local Linux build produced `donwinne-0.4.0-linux-x86_64.AppImage` and `donwinne-0.4.0-linux-amd64.deb`. The Windows and macOS builds can only run on GitHub's machines.

## Update 7: the v0.4.0 deep code audit

Based on the "Update V0.4.0" commit. Each finding was checked against the code first. All of them were real; one was worse than reported.

| Finding | Verdict | What was done |
| --- | --- | --- |
| Maximal-step search can run away (critical) | **Real.** The step limit only counted steps found, but the search visited every combination: 20 independent transitions took 5.7 s for one step, 30 would take hours. | A search-node budget (`maxSearchNodesPerState`, default 1,000,000) with cancellation checks inside the search. Candidates that nothing competes with are only tried at their largest count. Measured: 15/20/25/30 independent transitions now take 17/22/27/32 search nodes and under 3 ms (before: 91 ms and 5.7 s for 15 and 20). A state that hits the step or search limit is left open, and the notes say which limit stopped it. |
| Maximality with capacities (found while fixing the above) | **Real bug, not in the audit.** A step was called maximal when no *single* transition could be added. With capacities, a step can sometimes be extended by two transitions together (one makes room for the other) but by neither alone. | The check now looks for any enabled extension. A brute-force test enumerates every multiset on 300 random nets (normal, read, inhibitor and equal arcs, capacities, with and without auto-concurrency) and the step graphs match exactly. |
| `findReachable` says "unreachable" after evaluation errors (critical) | **Real.** | Evaluation errors now make the search incomplete (`complete: false`, with `unresolved` and the first `error`). Regression test with an invalid marking-dependent weight. |
| Wangyang slicing drops tokens (high) | **Real.** "Marked or not" emptied a place with 3 tokens after taking 1. | The local reachability graph now holds token counts and uses the net's own firing rule on the backward slice. On safe ordinary nets this is the same as the paper. Above the node limit, or if a weight can't be evaluated, it falls back to concerned slicing with a note. Tests: 3 tokens minus 1 keeps 2, weights, the fallback, and EF verdicts equal to the full state space on 300 random nets (half with reset, equal and inhibitor arcs). |
| `isLiveMarking` and `liveTransitions` on partial graphs (high) | **Real.** | `isLiveMarking` returns Yes / No / Unknown. Yes needs every transition seen firing; No needs nothing unexplored reachable. `liveTransitions` gives `null` for unknown, and `false` only when a fully explored dead end proves it. `isLive` can now say No on a partial graph when that is proven. Graphs now list their open states. |
| Observed vs proven bounds (medium) | **Real.** | `placeBounds` gives the seen maxima plus `provenPerColour` / `provenTotal`. These are exact on a complete graph; otherwise only the capacity proves a bound. `isKBounded` says Yes on a partial graph when every capacity is at most k. The APN properties dialog shows a "proven bound" column, and a dead-state count of 0 on a partial CRG is no longer green. |
| Unsupported arcs under maximal steps (high/feature) | **Real.** Reset arcs and marking-dependent weights threw mid-run. | `stepSemanticsSupport(pt)` lists each arc in the way and why. `stepSystem` and the framework refuse such nets up front with that message. Equal arcs are now supported (a test before the step, like read and inhibitor arcs). The docs have a table of what maximal steps support. |
| Differential tests (validation) | **Added.** | The P/T maximal-step graph matches the APN's maximal-step CRG on 500 random one-colour APNs (with self-loops, several inputs and inhibitor arcs): markings, steps, deadlocks and EF/AG/AG EF verdicts all match. The APN CRG, the T-APN CRG and the unfolded nets' step graphs also agree on Figs 4.9, 4.10, 3.1 and the garage fragment. One documented difference: the thesis's capacity rule (M + Post(U) ≤ K) is stricter than the result-based rule the P/T graph and token game use (the footnote's weak rule). |
| Same runaway in the APN step search | **Real, not in the audit.** 30 independent transitions hit the 200,000-node limit and left the state open. | Independent structured transitions are added to every maximal step directly: 30 of them now give one complete step. |

Every test the audit listed is in: 30 independent transitions; invalid weight leaves reachability incomplete; 3 tokens minus 1; liveness on a partial APN graph is Unknown; reset plus normal arcs rejected clearly; equal arc of weight 2; read plus normal arc on one place; inhibitor of weight 2; capacity while reducing a full place (and an over-full start is an error, so it can't happen); auto-concurrency multiplicities; maximal steps vs the APN CRG.

**Checked:** 712 tests pass (36 new), typecheck clean, build OK. In the browser, APN properties on Fig. 4.10 with a 10-state limit shows Live as Unknown, 1-bounded as Yes (by capacity) and the proven-bound column, with no axe issues in light or dark mode.

**Version 0.4.1.** This audit is released as 0.4.1: every package.json, `packages/editor/src/version.ts`, the README badge and the file-formats doc. The release workflow builds and publishes `v0.4.1` on the next push to `main`.

## Update 8: every paper read again, the classic analyses, and a bug sweep

Sources this time: the thesis, the slicing survey, the framework chapter, and a fourth document from
the papers folder, A. Halder, *A Study of Petri Nets: Modeling, Analysis and Simulation* (2006), the
general textbook material (liveness levels, fairness, synchronic distance, structural properties).
Every finding below was checked against the source and has a test.

**From the 2006 study: analyses that were missing.**

| Concept (report section) | Where |
| --- | --- |
| Liveness levels L0–L4 of each transition and of the net (§5.2.1.3) | Net properties, new **Liveness and fairness** tab; `analyseDynamics` |
| Repetitive, partially repetitive; consistent, partially consistent (behavioural) | Properties tab |
| Conservative and strictly conservative over the reachable markings, with the weights | Properties tab |
| Persistence (the same as DCF, now also under its own name) | Properties tab |
| B-fairness with its classes, unconditional fairness (§5.2.1.11) | Liveness and fairness tab |
| Synchronic distance of every pair of transitions (§5.2.1.10) | Liveness and fairness tab |
| Structural boundedness (with the places some marking makes unbounded), structural conservation, repetitivity, consistency (and their partial forms), structural liveness, controllability (rank condition and complete controllability), structural B-fairness (§5.2.2) | Properties tab; `analyseAlgebra`, decided exactly by a whole-number simplex (`rational.ts`) |
| Reachability of a marking and the state equation (§5.2.1.1, §5.2.2 III–IV) | New **Reachability** tab; `checkReachability` |
| Directed circuits and pure directed circuits (§4.2.5, §4.2.7) | Structure tab |
| Reversed (inverse) net and dual net (§4.3.3, §4.2.12) | Analyse > Open the reversed net, Open the dual net (also in the desktop menus); `reverseNet`, `dualNet` |

How they are decided: bounded nets exactly from the reachability graph; unbounded nets from the
Karp–Miller coverability graph, where "can this repeat forever?" is a small exact linear program over
its cycles (so L2 and L3 are told apart correctly); otherwise only what the explored part proves,
the rest Unknown. The matrix answers are theorems for P/T nets: with inhibitor or equal arcs or
capacities the "can happen" answers become Unknown, and with reset arcs or marking-dependent
weights they are n/a. The modelling constructs of chapter 3 and the sub-net definitions of chapter 4
are definitions, not analyses, and need no code. 27 tests (`classic.test.ts`) use textbook nets,
among them one net with a transition at each of the levels L0, L1, L2 and L3.

**From the thesis: bugs fixed.**

- **The construction φ broke Theorem 1 on some nets.** Def. 21 (iii) as printed adds Post_NEW arcs to
  control places that inhibit nothing; such a place collects f(c) tokens nothing consumes, so a place
  reached by two different steps gives two markings of φ(N) but one of N. Only inhibitor places get
  them now, as clause (xi) of M'0 already assumes. A self-loop step's control place also gets its
  Pre_REP arc. A new test builds 21 random composite step nets and checks CRG(N) ≅ CRG(φ(N)) on each:
  the old construction failed on one. This changed one of Donwinne's own numbers: the conference room's
  colour-blind maximal-step graph has 366 states and 1,740 edges (was 314 and 1,620); the thesis draws
  82 states, and that difference is still explained in the docs.
- **Steps with a repeated structured transition** such as {(t,b),(t,b)} were read as {(t,b)}. The
  thesis (Sec. 3.3, Fig. 3.1) says that step is not enabled, for lack of a second black token; it now
  counts with its multiplicity.
- **Gluing conditions of Defs 8 and 12** compared colour set names and raw capacities; they now compare
  the colours and K(g, c), where no capacity means K = 1.
- **Structural boundedness of APNs (Def. 17)** said Unknown for places without an explicit capacity,
  though their K is 1.
- **Two property templates** (Sec. 7.1): "Goal reachable after ignoring advices" now joins its scenarios
  with | as Fig. 7.7 does, and "an advice follows the user's action" accepts the conference room's
  entering_room > 1. One template had been given the same field twice by mistake; a test now forbids it.

**From the survey and the chapter.**

- **A slice could decide AF, EG, AU and EU properties wrongly.** The survey's Table 3 and Rakow's
  CTL\*-X result hold under weak fairness, which the model checker does not assume: in the whole net the
  dropped transitions can fire forever. With a → t → c and an independent loop, AF(c > 0) is false on
  the net and true on the slice. The framework pipeline now lets a slice stand in only for formulas
  built from AG and EF (any nesting); everything else is checked on the whole net. Regression test in
  `framework.test.ts`.
- **Concerned slicing (Alg. 11)** left out output places of kept transitions outside the backward
  slice; **abstract slicing's neutral-transition merge** was blocked by transitions outside the slice
  and allowed next to inhibitor or equal arcs on the merged-into place. All three now follow the
  algorithms, with the extra soundness conditions written in the code.
- **The survey's two case studies are now examples:** the insurance claim system (Fig. 2) and the
  WSU-CASAS smart apartment (Fig. 21, 45 places, 106 transitions). The CTL\*-X slice of the insurance
  net is exactly Fig. 2(b), and every CASAS state and edge count of the survey's charts is reproduced.
  Where the survey's own numbers disagree with its figures, docs/slicing.md says how.
- Not reproducible: the chapter's evaluation also uses an extra care home and a smart kitchen, whose
  models are only in papers that are not in the repository.

**Other bugs found by differential and fuzz tests.**

- **Exporters:** PRISM and SBML mass-action rates left out read arcs (the simulator counts them);
  PRISM clashed with its own keywords as place names and wrote some functions PRISM does not have;
  LoLA mishandled a read arc next to a normal arc on the same place; the SBML compartment's id could
  clash with a place; ANDL, TINA and CSV details. Every exporter is now compared with the firing rule
  on random nets, and PNML, native and Snoopy files round-trip every example.
- **Fault trees:** a doubled connection was counted twice in XOR and k-of-n gates; minimal path sets of
  non-coherent trees; DNF export of trees with no or empty cut sets, and of names with spaces; tidy
  layout reordered PAND, SPARE and FDEP inputs (whose order matters). BDD probabilities, cut sets and
  Monte Carlo are now compared on random trees.
- **Editor:** copying a subnet left its contents behind; pasting Petri net nodes into a fault tree;
  editing one copy of a logical place did not update the others; arc kinds the net class forbids could
  still be drawn by key or after opening another model; "Keep this marking" stopped a timed token game
  being timed; the token trail after firing from an earlier step; an ungrouped subnet left its page open;
  switching to a coloured class without a Dot colour set.

**Checked:** 821 tests pass (712 before), typecheck clean for the web and desktop apps, web build OK.

## Update 9: release checks

**Scheduled transitions are validated.** A schedule (`FixedTimedFiring_Single`, `FixedTimedFiring_Periodic` or a text schedule `begin, repetition, end`) used to be taken as written. Extra values were dropped without a word, a repetition of 0 or a negative one, an end before the begin, or a value that is not a finite number gave a run that hung or fired at the wrong times. Now:

- Too many or too few values, values that are not finite, a repetition that is not positive and an end before the begin are reported in the Problems panel (`Schedule of t: …`) and stop the simulation with the same message.
- A schedule that would fire more than 10,000,000 times is rejected instead of running out of memory.
- A schedule whose firing times all lie before the start is reported as a warning: the transition never fires.
- The first firing at or after the start is computed directly, so a schedule that began long before the start no longer steps through every earlier firing.

**Duplicate declarations are rejected.** An enum colour set that lists a value twice, a constant or variable declared twice, and an enum value with the name of a constant, colour set or variable are now errors. The same value in two different enum sets is still allowed, as in Fig. 3.1 of the thesis. Opening a native, ANDL or CANDL file with a colour set declared twice, or with a value listed twice, gives a clear error.

**Bugs found by the new tests and fixed.**

- Hybrid simulation: a discrete transition enabled when a continuous place crosses a threshold fired at the end of the solver step, which could be much later than the crossing. The crossing is now found by bisection, and the transition fires there.
- Hybrid simulation: a flow that emptied a continuous place within one step drove it below zero, and clamping it back to zero created mass. The step is now shortened to the moment the place reaches zero.
- Snoopy: a logical place drawn only once lost its logical flag on import, and the exporter did not write it. Both directions keep it now.

**New tests.**

| Area | Tests | What they check |
| --- | --- | --- |
| Schedules | `schedule` (51) | Every rule above, in the checker and in the simulator |
| Declarations | `declarations` (12) | Duplicate colour sets, values, constants and variables, in the editor and on import |
| APN and T-APN | `oracle` (242) | A second, independent implementation of the step rules, written from the definitions, compared with the library on 40 random APNs and T-APNs: enabled steps, maximal and multiset steps, conflicts and the CRG, under the strict, weak and automatic capacity rules |
| Hybrid simulation | `hybrid-edge` (40) | Threshold events between steps, pulses on flows against the closed form, non-negativity and conservation, very small and very large values, zero rates and delays, stiff flows and output grids |
| Snoopy | `snoopy-interop` (77) | The nine real Snoopy files and a hand-written one: import, export and re-import keep structure, attributes and simulation results; the published models match an independent solver or their closed form |
| Exporters | `semantic-roundtrip` (335) | The reachability graph of every exported net equals the original's (native, PNML, Snoopy, ANDL, CANDL), and LoLA, TINA, APNN, SBML and PRISM output read back by independent readers |
| Large state spaces | `scale` (10) and `bench/statespace.bench.ts` | Nets with known numbers of markings (2^16 toggles, a token ring with 352,716 markings, dining philosophers with Lucas numbers), CTL and stubborn sets at that size; the benchmark goes to 1.86 million markings |
| Deployment | `deploy-config` (28) and `pnpm test:deploy` | The PWA manifest, icons, service worker and nginx headers; desktop packaging, versions, window security and IPC; the release workflow. `pnpm test:deploy` builds both apps, checks the PWA offline in Chromium and starts the desktop app |

Benchmarks on one development machine: 1,352,078 markings of a token ring in 2.1 s; 1,860,498 markings of 30 dining philosophers in 13.9 s; on 18 independent one-shot transitions, stubborn sets explore 19 states in 0.3 ms against 0.5 s for the full graph.

**Tooling.** `pnpm typecheck` now also checks the tests, benchmarks and scripts, and the desktop app. `@types/node` and `playwright` are new development dependencies.

**Checked:** 1616 tests in 60 files pass (821 before), typecheck clean, web and desktop builds OK, `pnpm test:deploy` passes, and the desktop app starts and draws the editor.

## Update 10: a release on every push

**Every push builds and publishes a release.** `.github/workflows/desktop-release.yml` no longer waits for a hand-raised version: each push runs the type check and the tests, builds the Windows, macOS and Linux installers and publishes them as a GitHub release.

**Versions are worked out automatically** by `scripts/release-version.mjs`, with semantic versioning:

- A push to `main` releases the newest tag `vX.Y.Z` raised by a patch (`v0.4.3` → `v0.4.4`). It becomes the latest release, the one installed apps update to.
- A push to another branch publishes a pre-release of the next version, named after the branch and the run number (`v0.4.4-my-branch.57`). Installed apps never update to pre-releases.
- **Run workflow** on the Actions tab can raise the minor or the major part instead (`v0.5.0`, `v1.0.0`). A version written by hand in the `package.json` files that is newer than every tag is used as it is.
- The workflow writes the version into every `package.json` and `packages/editor/src/version.ts` for the build only; nothing is committed back, and the tag is the record.
- The tag is pushed before the build starts. A run that picked the same version at the same time is refused, reads the tags again and takes the next one, so simultaneous pushes never share a version. If the tests, a build or the upload fail, or the run is cancelled, the tag and any half-made release are removed and the version goes to the next push.
- A run that finishes after a newer version was released does not take over the "latest" mark.
- The README version badge shows the newest GitHub release.

**Desktop packaging.** `detectUpdateChannel` is off, so pre-release builds write the usual `latest*.yml` update files and an installed pre-release updates to the next regular release.

**New tests.** `release-version` (10) checks the version rules (patch, minor and major steps, versions set by hand, tags compared as numbers, pre-release and other tags ignored, branch names turned into valid identifiers), the command line, and that setting the version changes only the version in each file. `deploy-config` checks that the workflow runs on every push, reserves the tag, sets the version in the test and build jobs, and frees the version after a failed run.

**Checked:** 1627 tests in 61 files pass (1616 before), typecheck clean; the version step of the workflow was run against a test repository, including two runs at once (they got `v0.4.6` and `v0.4.7`); a Linux build with a pre-release version gives `donwinne-0.4.4-feat-x.7-linux-x86_64.AppImage`, the deb and `latest-linux.yml`.

## Update 11: Production and Experimental editions, and more analysis-tool exports

**Two editions.** **Help > Edition** switches between **Production** and **Experimental** (in the web app's Help menu and the desktop app's native Help menu). Production keeps the "Petri nets", "Time and rates" and "Ambient" groups of the new-model dialog: place/transition, extended, coloured, timed, stochastic, continuous, hybrid, ambient and transformed ambient nets, with the ambient building blocks and analyses. It hides the other groups (coloured with rates, fuzzy, special and reliability) and the cut-set export. Experimental shows everything. The choice is kept with the other preferences. In Production, a model of a hidden class still opens, but read-only: editing, undo, the token game and changing its class are refused with a note to switch to the Experimental edition, and a banner offers **Switch to Experimental**. Creating a new model of a hidden class asks for the Experimental edition too.

**One build, one release.** The edition is a switch inside the app, not a separate build: there is one branch (`main`), one release workflow and one update channel for everyone, and a new install starts in Production. The desktop app keeps the edition in `edition.json` in its data folder so the native menus match it from the start (`apps/desktop/src/edition.ts`). Pushes to other branches no longer publish pre-releases; `desktop-release.yml` runs for `main` only.

**The new-model dialog** names the group "Ambient" without the author's name, and so do the menus. The thesis is still credited under About and in the docs.

**New exports for analysis tools.** **File > Export as** gains INA (`.pnt`), PROD (`.net`), Maria (`.pn`), PEP low-level nets (`.ll_net`) and MC-Kit (the PEP format, for 1-safe nets), written as Snoopy writes them, and **SBML Level 2 Version 3** next to Level 2 Version 4. Read arcs become a consume/produce pair; inhibitor, reset and equal arcs are refused; PROD refuses capacities, and MC-Kit refuses markings and weights above 1. Maria, PEP and MC-Kit files carry the "Exported from Donwinne" comment; INA and PROD have no comment syntax and carry none. Charlie is served by the ANDL export, and LoLA and TINA were already there. DSSZ-CTL and DSSZ-LTL are formula languages for which no published grammar was found; they are not exported yet.

**New tests.**

- `analysis-tools` (212): independent readers for INA (after the manual's grammar), PEP (after the reading rules of PEP-based tools), Maria and PROD read every export back, and the reachability graph is compared with the original on 25 random P/T nets and 25 nets with read arcs per format; nets the formats cannot hold are refused; golden files match Snoopy's layout.
- `semantic-roundtrip` and `exporters`: SBML Level 2 Version 3 gives the same model as Version 4. All SBML files of the examples and of random stochastic and continuous nets pass libSBML's consistency check in both versions.
- `edition` (7): Production refuses new fault trees and coloured stochastic nets but allows ambient nets, Experimental allows everything, a model of a hidden class opens read-only in Production (no edits, undo, token game or class change; exporting still works) until switching to Experimental, models of the Production classes stay editable, and the examples list follows the edition.
- `editions` (1): the classes of each edition.
- `deploy-config`: releases from `main` only; one release workflow and update channel for both editions; the desktop app keeps the edition for its menus and starts in Production.

**Checked:** 1875 tests in 64 files pass (1627 before), typecheck clean.

## Update 12: a review of the whole code

Every source file was read line by line. Each bug that was found was first shown by a test and then fixed; the new tests are listed at the end. The pages in `docs/` describe the behaviour as it is now.

**What may look different.**

- In coloured nets, equal and reset arcs act on the colours that they name, colour by colour, as in Snoopy. A reset arc without colours still empties the whole place.
- A colour that an output place cannot hold disables the binding that would put it there, as in Snoopy. It used to stop the whole transition with an error.
- An inhibitor arc whose marking-dependent weight becomes 0 blocks the transition. A constant weight of 0 still has no effect and gives a warning.
- Unknown names in weights and guards are errors in the Problems panel. The transition used to stay silent and never fire. Dividing by zero is an error too, also with `%` and `div`.
- `<` and `>` compare the values of an enumeration in the order in which they are declared, not by the alphabet.
- An empty continuous place passes on what flows into it. Read, inhibitor and equal arcs of continuous transitions are thresholds.
- Exports to tools without capacities add a place with the free room, so that the exported net behaves like the original. Whatever a file does not hold is listed after the export.
- A PRISM file gives each place room for as many tokens as the net can hold. The limit used to be 100 for every net, which cut off states or refused the net.
- Spares cannot be shared between two SPARE gates, and trees with a very large number of minimal cut sets are analysed without listing all of them.
- Very large nets, colour sets and state spaces are refused with a reason, where the app used to freeze or run out of memory.

**Nets and expressions (core).** Coloured transitions with several variables are matched by a search that drops a branch as soon as the guard is false, so a published model with 13 million combinations per transition now opens and runs. Places and constants may be called `constructor` or `toString`. A function that calls another one no longer passes on its own parameters. Different markings no longer share one key, which could merge states. Functions that call each other many times, product colour sets and numbers beyond 2^53 cannot freeze the app any more.

**Simulation.** Constants may refer to constants declared after them. Mass action counts each place once, also when several arcs lead from it. Events of hybrid nets that fall into one solver step happen in the right order. Places that run empty no longer slow the solvers down or end in wrong numbers. An adaptive solver repeats a step that is too long with a shorter one when a rate overflows or has no value in it; the run used to end with an error although the model was fine. Names stay unique when a coloured net is unfolded, and the unfolding has a size limit.

**Analysis.** Token counts beyond 32 bits, invariants with products beyond 2^53 and the conservation check no longer give wrong answers. Stubborn sets, maximal steps, the colour-blind view and slicing are correct for several arcs between two nodes, for arcs with weight 0, for `fireable(t)` and for marking-dependent weights. In CTL, `sum(p, 2)` is an error instead of a silent omission, and quoted names may have a colour.

**Files.** Snoopy, ANDL and CANDL files are written and read in the syntax of Snoopy's source code and of published models; coloured declarations, markings, arcs and rates are translated in both directions. PNML files hold the net twice, for other tools in the elements of the standard and for Donwinne as it is, and the import knows high-level terms, reference nodes and the special arcs of TAPAAL, PIPE and PM4Py. Coloured continuous nets with parts of tokens no longer stop the export. LoLA, TINA, INA, PROD, Maria, PEP, MC-Kit, APNN, PRISM and SBML files keep the behaviour of nets with capacities, parallel arcs, equal arcs and unusual names; kinetic laws in SBML say when a reaction cannot take place, and its tokens are items, where COPASI used to take 100 tokens for 100 moles. Files are read in the encoding that they name. TikZ pictures compile whatever the names contain.

**Published results.** All 43 CTL verdicts of the thesis that can be transcribed are now decided on complete state spaces: 41 agree. The conference room's graph has 8,444,887 states and 90,397,074 edges; 19 of its 21 verdicts agree and the two differences were already known. The worm model of Razzaq and Ahmad (2015), for which they used Snoopy, Charlie and PRISM, gives the 56 states, 273 edges and properties that they report from Charlie, and the exported PRISM file gives the same probabilities as the PRISM file that they published.

**Fault trees.** Cut sets are counted in the decision diagram and listed up to 10,000, so a tree with 10^29 minimal cut sets takes a fraction of a second. k-of-n and XOR gates become counting places in the Petri net of a fault tree.

**Editor and desktop app.** Long analyses run in a Web Worker and **Stop** ends them at once. Unsaved changes are still marked as unsaved after a reload, and a model that cannot be read no longer stops the app from starting. Ctrl+O, Ctrl+S and the other shortcuts work in the desktop app. Verdicts and plots of an older version of the model are marked as such. Number fields take what is typed. The drawing of a wide reachability graph opens on the initial marking, and the bar of the token game no longer covers the top of a net. The desktop app writes a file beside the old one before it replaces it. Pasting into another net class adapts the nodes and leaves out arcs that the class does not have. Offline, the web app opens as the app again after one of its pictures was opened in a tab.

**Ambient nets.** Composing two nets refuses functions, observers and names that mean different things in the two nets, and logical places that would be joined by accident; the observers of both nets are kept.

**Security.** Names and values cannot start formulas in CSV files or commands in TeX files. A file with many comments in front no longer takes hours to recognise. The desktop app only trusts files in its own folder as its page, and follows `PNS_DEV_URL` only in development. All libraries with known vulnerabilities were replaced (they were part of the packaging tools of the desktop app), new versions of libraries are used only after a week, and the release workflow names its actions by commit, gives Apple's secrets to the macOS build only and has a time limit for each job. The installers no longer contain source maps.

**Sources of the two papers.** `docs/Published Papers` now has a README that names the survey of Petri net slicing and the HCII 2023 paper with their DOIs.

**New tests.** 687 tests, 666 of them in 21 new files (and one more that runs on request), among them `edge-cases` in every engine package, `export-edge-cases` (263), `snoopy-edge-cases` (58), `andl-edge-cases` (57) and `pnml-edge-cases` (52) for the file formats, and `files`, `jobs`, `runs`, `autosave`, `numbers`, `replay`, `plot`, `declarations`, `reachability` and `desktop-files` for the editor and the desktop app.

**Checked:** 2562 tests in 86 files pass (1875 before), typecheck clean, `pnpm test:deploy` passes and `pnpm audit` finds no known vulnerabilities. The 1,040 models in `docs/examples` were exported to PNML and to nine formats of other tools, read back with independent readers and played side by side with the original, without a difference in behaviour. PNML files take the same steps in pm4py and SNAKES, and PRISM files give the same Markov chains in Storm. Of 512 models with rates, 499 give the same curves in COPASI and 504 in libRoadRunner; the others have rates that jump. Of 908 PNML files from public collections 903 open without errors, and the other five contain mistakes themselves. The 22 coloured nets of the Model Checking Contest that can be counted have the published number of states.
