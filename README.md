[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Jawwxz/rubiks-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Jawwxz/rubiks-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

# Rubik's Cube Solver

A Rubik's Cube solver written for make.fun's "Build the best Rubik's Cube
solver, 29 November 2026" bounty
(`rubiks-cube-solver-01-run-20261129`).

## What it does

One run of `node main.ts` answers all 10 instances of a set: it reads
`/input/<id>/cube.txt` (a 54-character Kociemba facelet string) and writes
`/output/<id>/solution.txt` with a move string that solves the cube, as
short as it can find it in the half-turn metric.

## Method

A Kociemba two-phase search, implemented from scratch in a single
self-contained `main.ts` (Node 22, no dependencies, no network):

- **Phase 1** — IDA\* over the cubie coordinates twist (2187), flip (2048)
  and slice (495) until the cube is in the subgroup G1.
- **Phase 2** — IDA\* inside G1 over corner permutation (40320), the
  permutation of the 8 U/D edges (40320) and the permutation of the 4 slice
  edges (24), using only the 10 G1 moves.
- Both phases use admissible pruning tables built by breadth-first search
  at startup: (slice, twist) and (slice, flip) for phase 1; (corner-perm,
  slice-perm) and (edge-perm, slice-perm) for phase 2. All lookup tables
  are **computed at runtime**; nothing is shipped as data.
- To find short solutions, phase 1 enumerates several G1 states at each
  depth and phase 2 finds the shortest completion of each, keeping the
  best total found.

## Determinism

The search is bounded by counted nodes, never by the wall clock. The
program reads no clock, no randomness and no environment value as a source
of variation, so two runs on the same input write identical bytes.

## Practice result

On the kit's practice set the solver scores **662,198** (10/10 instances
answered), with solution lengths 16, 20, 20, 21, 19, 20, 20, 19, 20, 20
moves, in about 7 seconds for the whole set — above make.fun's two-phase
1.0.0 house baseline practice score of 564,967.

## License

MIT — see `LICENSE`.
