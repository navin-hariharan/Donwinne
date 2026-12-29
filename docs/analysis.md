# Analysis

Donwinne can answer questions about a net without you playing it by hand: which markings can be reached, whether the net can deadlock, whether token counts are bounded, which weighted sums of tokens never change, and more. For fault trees it computes cut sets, probabilities and importance measures. This page explains each analysis, how it is computed, and how to read the results.

For model checking temporal logic formulas, see [CTL model checking](ctl.md). For the analyses specific to ambient nets (concurrent reachability graph, APN properties, equivalence), see [Ambient Petri nets](ambient-petri-nets.md).

## Contents

- [Reachability graph](#reachability-graph)
- [Net properties and invariants](#net-properties-and-invariants)
  - [How the analysis sees a net](#how-the-analysis-sees-a-net)
  - [Behavioural properties](#behavioural-properties)
  - [Invariants](#invariants)
  - [Siphons and traps](#siphons-and-traps)
  - [Liveness levels and fairness](#liveness-levels-and-fairness)
  - [Matrix-based structural properties](#matrix-based-structural-properties)
  - [Is a marking reachable?](#is-a-marking-reachable)
  - [Reversed and dual nets](#reversed-and-dual-nets)
  - [Structural properties](#structural-properties)
  - [Incidence matrix](#incidence-matrix)
  - [Show: highlighting results](#show-highlighting-results)
  - [The text report](#the-text-report)
- [Fault tree analysis](#fault-tree-analysis)
  - [Running the analysis](#running-the-analysis)
  - [Minimal cut sets](#minimal-cut-sets)
  - [Top event probability](#top-event-probability)
  - [Importance measures](#importance-measures)
  - [Unreliability over the mission](#unreliability-over-the-mission)
  - [Dynamic gates and Monte Carlo simulation](#dynamic-gates-and-monte-carlo-simulation)
  - [Converting a fault tree to a Petri net](#converting-a-fault-tree-to-a-petri-net)
- [Model checking](#model-checking)
- [Slicing and state space reduction](#slicing-and-state-space-reduction)

## Reachability graph

The **reachability graph** has one node for each marking that can be reached from the initial marking, and an edge for each firing that leads from one marking to another. It contains every possible behaviour of the net (as long as it is finite).

![The reachability graph dialog](assets/images/reachability-graph.png)

Open it with **Analyse > Reachability graph…**. The model must have no errors ("Fix the problems in the model first"). Donwinne explores the markings breadth first, firing every enabled transition (and every binding, in coloured nets) with the token game's firing rule. In timed, stochastic and hybrid nets, time and rates are ignored; the dialog says so. **Stop** ends a long exploration and shows the part found so far.

| Control or result | Meaning |
| --- | --- |
| Stop after [5000] states | The exploration limit, from 10 to 200,000. Change it and press **Explore again**. |
| states | The number of markings found; "(stopped early)" when the limit was reached. |
| edges | The number of firings between them. |
| dead states | Markings in which nothing is enabled. |
| max tokens in one place | The largest number of tokens seen in a single place (shown with ≥ when the exploration stopped early). |
| deadlock-free | Yes, No, or ? when the exploration stopped early before finding a dead state. |

Below the figures, **Graph** and **Table** switch between two views. Graphs of up to 150 states open as a drawing, the way Snoopy shows them: one box per state with its name (M0 is the initial marking, at the top) and the places that hold tokens (`busy:2` means two tokens in *busy*), and one arrow per firing labelled with the transition. Dead states have a red border. Larger graphs open as the table, which lists the first 300 states: the state number, the marking of each place, and a **Next** column with up to six successors written as `transition → state`. Dead states are marked there too.

**Export** saves the graph as an SVG or PNG picture, a GraphViz DOT file or a CSV table of states (see [Reachability graphs](file-formats.md#reachability-graphs)).

**Click a state** (a box in the graph or a row in the table) to see how it is reached: the dialog closes and the token game starts with the shortest firing sequence from M0 to that state already in its history, so you can step through it with ← and →. In a timed net a state cannot be replayed, because the graph does not know when each transition fires.

## Net properties and invariants

**Analyse > Net properties and invariants…** runs a qualitative analysis in the style of the Charlie tool, with the same abbreviations as Charlie and Konios (2015, §7.2). It combines the state space (behaviour) with structural methods (invariants, siphons and traps, structural classes) that work on the net's graph and incidence matrix.

![The net properties report](assets/images/net-properties.png)

At the top:

- **Explore up to [100000] states** sets the state space limit (100 to 2,000,000); **Analyse again** reruns the analysis and **Save report** saves it as text. The analysis runs in the background: the rest of the app stays usable, and **Stop** ends it at once. The last report is kept when the dialog is closed, so opening it again does not repeat the work.
- A row of figures: **bounded**, **live**, **deadlock-free** and **reversible** (Yes, No, ? or –), the number of **reachable states** (with + when the exploration stopped at the limit), and the numbers of **P-invariants** and **T-invariants**.
- Errors that stop parts of the analysis, and a collapsible list "N notes on what the analysis covers" (see the next section).
- Tabs: **Properties**, **Invariants**, **Siphons and traps**, **Structure** and **Incidence matrix**.

If you change the model, a line says "The model changed since this analysis. Press Analyse again."

### How the analysis sees a net

The analysis works on an ordinary place/transition view of the net. The notes list exactly what was simplified:

| Net | What is analysed |
| --- | --- |
| Coloured classes, APN, T-APN | The [unfolding](simulation.md#unfolding). Results name unfolded places and transitions, and highlighting maps them back to the coloured elements. |
| Timed, stochastic | The untimed net. Rates, delays and priorities are ignored; its behaviour includes every timed run. |
| Continuous | The underlying discrete net (markings and weights must be whole numbers). |
| Hybrid | Only the discrete part; continuous places and transitions are left out with their arcs. Rates are ignored as for stochastic nets. |
| Modulo | The state space counts tokens modulo the modulus; structural results refer to the ordinary integer net. |
| Fault trees, freestyle nets | Not available (use [fault tree analysis](#fault-tree-analysis) for fault trees). |

Arcs other than normal ones are handled as follows:

- **Read arcs** are treated as self-loops (an input and an output arc of the same weight) by the structural analysis.
- **Inhibitor and equal arcs** are ignored by the structural analysis. P-invariants still hold, because these arcs only restrict firing, but conclusions about liveness and deadlocks drawn from invariants, siphons and traps are not reliable; the state space is.
- **Reset arcs** are ignored by the structural analysis, so conclusions based on invariants (including token sums and boundedness) are not reliable; the state space is.
- **Modifier arcs** are ignored: they only influence rates.
- **Capacities** are ignored by the structural analysis and respected by the state space.
- **Marking-dependent weights** are ignored by the structural analysis.

The state space (the behaviour) always uses the real firing rule, with all arc types and capacities.

There are two limits. The parts that work on the incidence matrix are left out, with a note, when the matrix would have more than 5,000,000 entries (for example 2,500 places and 2,000 transitions); the state space is still explored. And no place may hold more than 2,147,483,647 tokens: a state that goes beyond is left open, so the answers that depend on it are Unknown.

### Behavioural properties

The **Properties** tab lists each property with a status (Yes, No, Unknown or n/a), an explanation, and a **Show** button where elements can be highlighted.

| Property | Meaning |
| --- | --- |
| Bounded | No place can accumulate unboundedly many tokens. |
| Safe (1-bounded) | No place ever holds more than one token. |
| k-bounded (k-B) | Every place holds at most k tokens in every reachable marking, for the smallest such k. |
| Deadlock-free | Every reachable marking enables some transition. |
| Has dead states (DSt) | Some reachable marking enables no transition. |
| Live | From every reachable marking, every transition can fire again. |
| Has dead transitions (DTr) | Some transition can never fire. |
| Dynamic conflict free (DCF) | No reachable marking enables two transitions such that firing one disables the other. |
| Reversible | The initial marking can be reached again from every reachable marking. |
| Has home states | Some marking can be reached from every reachable marking. |
| Covered by P-invariants (CPI) | Every place has a weighted token sum that never changes. |
| Covered by T-invariants (CTI, consistent) | Some firing sequence using every transition reproduces its starting marking. |
| Siphon-trap property (DTP) | Every minimal siphon contains an initially marked trap. |

**When the whole state space is explored** (fewer states than the limit), the results are exact:

- boundedness and the exact k come from the largest marking of each place;
- deadlocks are the dead states, and the **Shortest path to a deadlock** is shown below the tabs;
- liveness, reversibility and home states are decided with the strongly connected components of the reachability graph: a transition is live if it can fire in every terminal component, the net is reversible if the initial marking can be reached from every state, and it has home states if there is exactly one terminal component;
- dynamic conflict freedom is checked on every reachable marking (up to 20,000,000 tests).

**When the exploration stops at the limit**, Donwinne falls back on theorems:

- **Boundedness:** if every place is covered by P-invariants (and the net has no reset arcs or marking-dependent weights), the net is bounded. Otherwise, for nets with only normal and read arcs, constant weights and no capacities (and not modulo nets), Donwinne builds the **Karp–Miller coverability graph**, which shows which places are unbounded.
- **Deadlock-freedom:** an ordinary net (all weights 1) with only normal and read arcs in which every minimal siphon contains an initially marked trap has no deadlocks.
- **Liveness:** an ordinary, extended simple net with the siphon-trap property is live; an extended free-choice net in which some siphon has no marked trap is not live (Commoner's theorem).
- **Dynamic conflict freedom:** a statically conflict-free net is dynamically conflict-free.

Anything that cannot be decided is shown as Unknown.

### Invariants

![P- and T-invariants highlighted on the net](assets/images/invariants.png)

A **P-invariant** is a weighting of the places such that the weighted sum of tokens never changes, whatever fires. For example `2·P1 + P2 = 4` means that twice the tokens in P1 plus the tokens in P2 is always 4. P-invariants prove boundedness and mutual exclusion. A **T-invariant** is a multiset of transitions whose firing, in some order, brings the net back to the marking it started from; T-invariants describe cycles of behaviour.

The **Invariants** tab lists the minimal P-invariants (with their token sum in the initial marking) and the minimal T-invariants. Click one to highlight its places or transitions. They are computed with the Farkas algorithm, pruned to minimal supports (the Martínez–Silva method). If the computation exceeds its limit (20,000 intermediate rows), the count is marked with + and coverage becomes Unknown.

### Siphons and traps

A **siphon** is a set of places such that every transition that puts tokens into the set also takes tokens from it: once a siphon is empty, it stays empty, and the transitions it feeds die. A **trap** is a set of places such that every transition that takes tokens from the set also puts tokens back: once a trap holds a token, it always will.

The **Siphons and traps** tab lists the minimal siphons and minimal traps (click one to highlight it). They are enumerated by a branching search over the places, with limits on the search size and at most 5,000 sets of each kind. The siphon-trap property (every minimal siphon contains an initially marked trap) is the key to the deadlock and liveness theorems above.

### Liveness levels and fairness

The **Liveness and fairness** tab goes beyond "live or not", after Murata (1989) and the classic
textbook analyses (A. Halder, *A Study of Petri Nets*, 2006, §5.2.1). Each transition gets its
**liveness level**:

| Level | Meaning |
| --- | --- |
| L0 (dead) | It can never fire. |
| L1 | It can fire at least once. |
| L2 | It can fire k times, for every k. |
| L3 | It occurs infinitely often in some firing sequence. |
| L4 (live) | From every reachable marking it can fire again. |

Each level implies the ones below it. On a bounded net L2 and L3 are the same (a transition that can
fire arbitrarily often lies on a cycle); on an unbounded net they can differ: a transition that
empties a place filled by a pump that can be switched off fires as often as you like, but never
forever. The **Properties** tab adds the net's levels (L1-, L2-, L3-live; L4-live is **Live**) and:

| Property | Meaning |
| --- | --- |
| Persistent | An enabled transition is only disabled by firing it. The same as dynamic conflict freeness (DCF). |
| Repetitive / partially repetitive | Some firing sequence fires every transition (some transition) infinitely often. |
| Consistent / partially consistent (behavioural) | Some reachable marking comes back after a firing sequence through every transition (a non-empty one). |
| Conservative / strictly conservative (behavioural) | A positively weighted token sum (the plain token count) is the same in every reachable marking. The weights are given. |
| B-fair | No transition can fire arbitrarily often while another one does not fire at all. When the bounded-fair relation is an equivalence, its classes are listed. |
| Unconditionally fair | Every infinite firing sequence fires every transition infinitely often. |

The **synchronic distance** of two transitions is the most their numbers of firings can drift
apart, over every firing sequence from every reachable marking: 1 for the two transitions of a
cycle with one token, ∞ for two independent loops. The tab lists it for every pair (up to 40
transitions).

What decides these answers is shown at the top of the tab:

- **The complete reachability graph** (bounded nets): every answer is exact.
- **The Karp–Miller coverability graph** (unbounded nets with normal and read arcs). Every firing
  sequence is a path in it, and its cycles can be repeated as often as wanted from a marking with
  enough tokens. Whether a cycle can repeat *forever* (L3, repetitive, unconditional fairness) is a
  small exact linear program over the cycles of the graph. Finite synchronic distances stay
  undecided there; infinite ones are proven.
- **The explored part of the state space** (too large to finish): a firing or a cycle seen is
  proven, everything else is Unknown.

### Matrix-based structural properties

These hold for every initial marking and depend only on the incidence matrix $C$ (Murata 1989, §VI;
Halder 2006, §5.2.2). Each is decided exactly, with whole-number arithmetic, by a linear program; they
appear on the **Properties** tab with the invariants:

| Property | Condition |
| --- | --- |
| Structurally bounded | some $y > 0$ has $y^T C \le 0$. When not, the places some marking makes unbounded are shown. |
| Structurally conservative | some $y > 0$ has $y^T C = 0$ (partially: some $y \ge 0$, $y \ne 0$). |
| Structurally repetitive | some $x > 0$ has $C x \ge 0$. Transitions in no such $x$ can fire only finitely often from any marking. |
| Structurally consistent | some $x > 0$ has $C x = 0$ (partially: some $x \ge 0$, $x \ne 0$). |
| Structurally live | some marking makes the net live. No when a weighted token sum that never grows is lowered by some transition; for free-choice nets decided by Commoner's theorem (every minimal siphon contains a trap). |
| Rank condition for controllability | rank $C$ = number of places, needed for complete controllability. The rank and the dimensions of the P- and T-invariant spaces are given. |
| Completely controllable | every marking can be reached from every other. No when the rank is too small or nothing can fire from the empty marking. |
| Structurally B-fair | B-fair for every initial marking: no $x \ge 0$ with $C x \ge 0$ fires one transition and not another. |

These theorems are for place/transition nets. Read arcs change nothing. Inhibitor and equal arcs
and capacities only take behaviour away, so an answer that says "this cannot happen" stays proven and
one that says "this can happen" becomes Unknown. With reset arcs or marking-dependent weights the
matrix does not describe the firing rule, and the answers are n/a.

### Is a marking reachable?

The **Reachability** tab answers it for a marking you type, one place per line as `name = tokens`
(places left out are empty). It first solves the **state equation** $M = M_0 + C x$, $x \ge 0$, a
necessary condition: no solution, or only fractional ones, proves the marking unreachable without
exploring anything. Otherwise it searches the state space and gives the shortest firing sequence to
the marking. A whole-number solution of the state equation alone proves nothing: in a net whose only
transition needs a token that never comes, the equation still allows firing it once.

### Reversed and dual nets

**Analyse > Open the reversed net** opens a copy of the net with every arc pointing the other way
(the inverse net $N^{-1}$, with $I^{-1} = O$ and $O^{-1} = I$); places, transitions and the marking
stay, and read arcs, which only test a place, stay as they are. Its incidence matrix is $-C$, so it
has the same P- and T-invariants. Inhibitor, reset, equal and modifier arcs have no reverse.

**Analyse > Open the dual net** (place/transition nets) swaps places and transitions and reverses
every arc ($\hat P = T$, $\hat T = P$, $\hat I = O$, $\hat O = I$). The dual of an unmarked net is an
unmarked net, so the dual has no tokens. It needs normal arcs of constant weight, and no subnets or
logical places. Taking the dual or the reverse twice gives the original net back.

### Structural properties

The **Structure** tab lists properties that depend only on the graph of the net, with the elements that witness each answer:

| Property | Meaning |
| --- | --- |
| Pure (PUR) | No transition has a place as both input and output. |
| Ordinary (ORD) | Every arc has weight 1. |
| Homogeneous (HOM) | All arcs leaving a place have the same weight. |
| Conservative (CSV) | Every transition adds as many tokens as it removes. |
| Static conflict free (SCF) | No two transitions share an input place. |
| State machine (SM) | Every transition has exactly one input and one output place. |
| Synchronisation graph / marked graph (SG) | Every place has exactly one input and one output transition. |
| Free choice (FC) | Transitions that share an input place have no other input places. |
| Extended free choice (EFC) | Transitions that share an input place have the same input places. |
| Extended simple (ES) | Places' sets of output transitions are disjoint or nested. |
| Connected (CON) | The net is one piece. |
| Strongly connected (SC) | Every node can reach every other along the arcs. |
| Has input transitions (FT0) | Some transition has no input places. |
| Has output transitions (TF0) | Some transition has no output places. |
| Has input places (FP0) | Some place has no input transitions. |
| Has output places (PF0) | Some place has no output transitions. |
| Has isolated nodes | Some place or transition has no arcs. |
| Has directed circuits (DC) | Some directed path of arcs returns to where it started. |
| Has pure directed circuits (PDC) | Some directed circuit consists only of places and transitions with one input and one output. |

### Incidence matrix

The **Incidence matrix** tab shows the matrix $C$ with one row per place and one column per transition, where $C[p][t]$ is the number of tokens transition $t$ adds to place $p$ minus the number it removes. P-invariants are the solutions of $y^T C = 0$ and T-invariants of $C x = 0$. The matrix is shown for nets of up to 80 places and 80 transitions; larger matrices are included in the saved report.

### Show: highlighting results

The **Show** button next to a property closes the dialog and highlights the elements concerned on the canvas, for example the unbounded places, the dead transitions or a siphon without a marked trap. Clicking an invariant, siphon or trap does the same. Press Esc on the canvas to clear the highlighting.

### The text report

**Save report** saves `<net name>-analysis.txt`, a plain text report with the sections Behaviour, Invariants, Siphons, Structure, P-invariants, T-invariants, Minimal siphons, Minimal traps, Incidence matrix (tab-separated, so it pastes into a spreadsheet) and Notes.

## Fault tree analysis

![Fault tree analysis results](assets/images/fault-tree-analysis.png)

Fault trees are described in [Net classes](net-classes.md#fault-trees). This section explains how they are analysed. The algorithms are in [`../packages/ft/src/`](../packages/ft/src/).

### Running the analysis

Press **Analyse tree** in the toolbar, or choose **Analyse > Fault tree analysis…** and press **Analyse** in the **Fault tree analysis** tab. The tab has:

- **Mission time**: the time, in hours, at which probabilities are computed. It is needed when basic events have failure rates, and is set to 1000 when you open a tree that uses rates. Leave it empty if every event has a fixed probability, or to get the long-run (steady state) values of repairable events.
- **Analyse**, **Tidy layout** (redraws the tree top-down) and **Convert to Petri net**.

The tree must be valid: one top event, no cycles, and the right number of inputs on each gate. Problems are listed in the **Problems** tab.

### Minimal cut sets

A **cut set** is a set of basic events whose joint failure causes the top event; a **minimal cut set** has no smaller cut set inside it. Minimal cut sets show the weak points of a system: a cut set with one event is a single point of failure.

Donwinne first turns the tree into a **binary decision diagram** (BDD) of its top event, then derives the minimal cut sets from the BDD with Rauzy's method, as a zero-suppressed decision diagram (ZDD). On this diagram the sets can be counted without listing them, so the number shown is exact even for a tree with billions of minimal cut sets. The list shows the 300 smallest sets; click one to highlight its events on the canvas.

A tree whose diagram would have more than 2,000,000 nodes is too large for an exact analysis, and the tab says so.

In the BDD, gates are read as follows:

| Gate | Logic |
| --- | --- |
| AND, Inhibit, Condition | all inputs |
| OR, intermediate events, the top event | any input |
| XOR | exactly one input |
| k-of-n | at least k inputs |
| NOT | the input does not fail |
| FDEP | each dependent event is replaced by "the event or its trigger" |
| Priority AND, Spare | read as AND (the order and switching are handled by [Monte Carlo simulation](#dynamic-gates-and-monte-carlo-simulation)) |

Trees with NOT or XOR gates are not coherent (a failure can stop the top event). Their minimal cut sets are the coherent approximation: a set says which events must occur, but not which must not. The tab says so. The probability below is still exact.

Minimal **path sets** (sets of events whose working guarantees that the top event does not occur) are computed by the analysis library ([`../packages/ft/src/analysis.ts`](../packages/ft/src/analysis.ts)) but are not shown in the app.

### Top event probability

The probability of each basic event at the mission time $t$ is:

| Data | Probability |
| --- | --- |
| Failure rate λ only | $1 - e^{-\lambda t}$ |
| Failure rate λ and repair rate μ | $\frac{\lambda}{\lambda+\mu}\left(1 - e^{-(\lambda+\mu)t}\right)$, or $\frac{\lambda}{\lambda+\mu}$ without a mission time |
| Fixed probability | that probability |
| Undeveloped event without data | 0 |

The top event probability is then computed **exactly** on the BDD (by Shannon decomposition), shown as "Exact (BDD)". For repairable trees it is the unavailability at time $t$. Two classic approximations are shown for comparison:

- the **rare-event approximation**: the sum over the minimal cut sets of the product of their event probabilities;
- the **min-cut upper bound**: $1 - \prod_{C} \left(1 - \prod_{e \in C} p_e\right)$ over the minimal cut sets $C$. It needs every set, so it is given for up to 1,000,000 of them.

### Importance measures

The **Importance of basic events** table ranks the basic events by how much they matter, computed exactly on the BDD. With $Q$ the top event probability, $Q_{i=1}$ and $Q_{i=0}$ the probability when event $i$ is certain to fail or certain to work, and $p_i$ its probability:

| Column | Measure | Definition |
| --- | --- | --- |
| p | Probability | $p_i$ |
| Birnbaum | Birnbaum | $Q_{i=1} - Q_{i=0}$: how much the top probability changes with this event. |
| Crit. | Criticality | $\text{Birnbaum} \cdot p_i / Q$ |
| F–V | Fussell–Vesely | $(Q - Q_{i=0}) / Q$: the share of risk through this event. |
| RAW | Risk achievement worth | $Q_{i=1} / Q$ |
| RRW | Risk reduction worth | $Q / Q_{i=0}$ |

The table is sorted by Birnbaum importance, largest first. Dynamic gates are read statically (as AND) for these measures.

### Unreliability over the mission

When a mission time is given and some events have failure rates, the tab also plots **Unreliability over the mission**: the top event probability at 101 evenly spaced times from 0 to the mission time. Reliability is one minus this curve (availability, for repairable trees).

### Dynamic gates and Monte Carlo simulation

Priority AND and Spare gates depend on the order of failures, which a BDD cannot express. When a tree has such gates, the top event probability (and the unreliability curve) is estimated by **Monte Carlo simulation** instead, shown as "Monte Carlo simulation (dynamic gates)" with a standard error (±). A mission time is then required ("Monte Carlo simulation of a fault tree (needed for PAND and SPARE gates) needs a mission time").

The simulation runs 20,000 histories with a fixed seed, so results are repeatable. In each history, every basic event alternates between working and failed with exponential failure (λ) and repair (μ) times; events with only a probability are failed from time 0 with that probability. After every event the gates are re-evaluated:

- **Priority AND** is failed when all its inputs are failed and they failed in order from left to right (ties count as in order). After a repair the order is checked again.
- **Spare** uses cold spares: only the unit in use can fail. When it becomes unavailable, the first available unit (the primary first) is switched in, and the gate fails when no unit is available. Units are not switched back when the primary is repaired. Every Spare gate needs units of its own.
- **FDEP**: a dependent event counts as failed while any of its triggers is failed.

Minimal cut sets and importance measures are still computed on the BDD.

### Converting a fault tree to a Petri net

**Convert to Petri net** replaces the fault tree with an equivalent **stochastic Petri net**, laid out top-down, so you can simulate it with [stochastic simulation](simulation.md#stochastic-simulation). The conversion and the layout are one undoable step: "Converted to a stochastic Petri net. Undo brings the fault tree back."

The construction:

- Every event and gate X gets two places, `X_ok` and `X_failed`, sharing one token.
- A basic event with a failure rate gets a stochastic transition `X_fail` (rate λ) from `X_ok` to `X_failed`, and `X_repair` (rate μ) back if it has a repair rate. An event with only a probability starts in `X_init` and immediately chooses `X_failed` (weight p) or `X_ok` (weight 1 − p).
- Gates are immediate transitions that read their inputs' `_ok` and `_failed` places with read arcs and move the gate's token as soon as a failure or repair condition holds. AND, Inhibit, Condition, OR, XOR, NOT and k-of-n are exact.
- XOR and k-of-n count their inputs in the places `X_inputs_ok` and `X_inputs_failed`. The net of a tree without these gates is 1-safe.
- Priority AND remembers, for each input U but the first, whether U failed before the input to its left: a token moves from `X_in_order_U` to `X_early_U`, and back when U is repaired. The gate fails when all its inputs are failed and none of them was early.
- Spare uses a place `X_use_U` for each unit, marking the unit in use; only the unit in use can fail.
- FDEP reads each dependent event D through an OR node `D_eff` (D or its trigger).

The top event has occurred when `<top event>_failed` is marked; the net's description says so. Only nodes that influence the top event are translated, and constants are copied.

## Model checking

To check temporal properties such as "the system can always return to its initial state" or "every request is eventually served", use **Analyse > Model checking (CTL)…**. See [CTL model checking](ctl.md).

## Slicing and state space reduction

**Analyse > Slice the net…** removes the parts of a net that cannot influence the places a
property reads, with the algorithms of the survey by Khan, Konios and Guelfi (2018), and compares
the state spaces of the net and the slice, with and without stubborn sets. **Analyse > Ambient >
Framework pipeline…** runs the framework of Konios et al. (2023): APN, T-APN, unfolding and slice.
See [Slicing, stubborn sets and the verification framework](slicing.md).
