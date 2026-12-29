# Credits

Donwinne is a Petri nets studio. It stands on the work of others, credited here.

## Snoopy: the inspiration

Donwinne is inspired by **Snoopy**, the Petri net modelling and simulation tool developed by the Data Structures and
Software Dependability group at Brandenburg University of Technology Cottbus-Senftenberg. Donwinne's net classes (from
place/transition nets to coloured, stochastic, continuous, hybrid and fuzzy nets, and fault trees), its declarations and
much of its file support follow Snoopy's design, and it reads and writes Snoopy files.

> M. Heiner, M. Herajy, F. Liu, C. Rohr and M. Schwarick. *Snoopy – a unifying Petri net tool.* In: Application and
> Theory of Petri Nets (PETRI NETS 2012), Lecture Notes in Computer Science, vol. 7347, pp. 398–407. Springer, 2012.

Snoopy's source code: <https://github.com/PetriNuts/snoopy>

The net properties analysis (invariants, siphons and traps, structural and behavioural properties) follows the
property set of **Charlie**, the analysis tool from the same group:

> M. Heiner, M. Schwarick and J.-T. Wegener. *Charlie – an extensible Petri net analysis tool.* In: Application and
> Theory of Petri Nets and Concurrency (PETRI NETS 2015), Lecture Notes in Computer Science, vol. 9115, pp. 200–211.
> Springer, 2015.

Donwinne is an independent project and is not affiliated with or endorsed by the authors of Snoopy or Charlie.

## Alexandros Konios's thesis: the additional features

The Ambient Petri Net features (Ambient Petri Nets with colour-sensitive inhibitor arcs, step semantics, building
blocks and their composition, the construction of T-APNs from APNs, and the verification of ambient systems) are based
on the PhD thesis of Alexandros Konios:

> A. Konios. *Modelling and Verification of Ambient Systems using Petri Nets.* PhD thesis, School of Computing
> Science, Newcastle University, June 2015. Supervised by Marta Pietkiewicz-Koutny.

A copy of the thesis is included for reference at
[docs/thesis/Konios-2015-Modelling-and-Verification-of-Ambient-Systems-using-Petri-Nets.pdf](docs/thesis/Konios-2015-Modelling-and-Verification-of-Ambient-Systems-using-Petri-Nets.pdf);
it remains the work and copyright of its author. [docs/ambient-petri-nets.md](docs/ambient-petri-nets.md) maps each of its
definitions, figures and results to Donwinne.

The example "Konios Fig. 3.1: colour-sensitive inhibitor arc" reproduces Figure 3.1 of the thesis.

## Slicing and the verification framework

The slicing algorithms follow the survey of Khan, Konios and Guelfi, and the framework pipeline follows the paper of
Konios, Khan, Garcia-Constantino and Lopez-Nava:

> Y. I. Khan, A. Konios and N. Guelfi. *A Survey of Petri Nets Slicing.* ACM Computing Surveys, vol. 51, no. 5,
> article 109, 2018. <https://doi.org/10.1145/3241736>

> A. Konios, Y. I. Khan, M. Garcia-Constantino and I. H. Lopez-Nava. *A Modular Framework for Modelling and
> Verification of Activities in Ambient Intelligent Systems.* In: HCII 2023, pp. 503–530. Springer, 2023.
> <https://doi.org/10.1007/978-3-031-35748-0_35>

## Open-source libraries

Donwinne is built with React, Zustand, Vite, elkjs (Eclipse Layout Kernel), Electron and Vitest. Each is used under
its own licence.
