# Nonogram Solver

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/trtglhdry-commits/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/trtglhdry-commits/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

A fast, deterministic nonogram (paint-by-numbers) solver for the
[make.fun bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202):
`main.ts` at the repository root, Node 22, standard library only, offline.

## How it works

1. **Exact line solving.** Each row and column is solved by dynamic
   programming: forward feasibility (the first *j* blocks fit in the
   prefix) and backward feasibility (blocks *j*.. fit in the suffix) mark
   every cell that can be empty and every cell some block placement must
   cover. A cell forced one way in every placement is settled; a line
   with no placement at all is a contradiction.
2. **Propagation to a fixed point.** Line solving repeats over dirty
   rows and columns until nothing moves.
3. **Full probing.** Every unknown cell is tried both ways on a copy;
   a value that contradicts is ruled out, and cells both trials agree
   on are set. This repeats until a full pass moves nothing.
4. **Deterministic backtracking.** When probing stalls, search branches
   on the first unknown cell of the row or column with the fewest
   unknown cells, FILLED first, with propagation (and probing near the
   root) at every node.
5. **Work budget, never the clock.** The search is budgeted by counted
   line solves (a per-puzzle cap and a whole-set cap), so two runs agree
   byte for byte. Loose random puzzles where probing settles almost
   nothing skip the blind search and answer the probed grid instead,
   keeping the whole set inside the 60-second wall.

Input is `/input/<id>/puzzle.txt` (or `$MAKEFUN_INPUT_DIR`); output is
`/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`), one line per
row of `#` / `.`.

## Practice result

On the kit practice set: **6 of 10 solved, score 600,000** in ~13 s
(the house baseline `line-guess` solves 2 of 10, score 200,000).
