# Methodology — nonogram solver, round 1

## Algorithm

One program, `main.ts` (Node 22, standard library only, plain JavaScript),
answers all 10 instances of a set in one run. The solver is built from four
layers, each strictly stronger than the one before it:

1. **Exact line solving (dynamic programming).** For one line (a row or a
   column) against its clue, forward reachability (the first *j* blocks fit
   in the first *i* cells) and backward reachability (blocks *j..k−1* fit
   from cell *i* on) are computed over the line's current partial state.
   A cell can be empty exactly when some split of the blocks fits around
   it; it can be filled exactly when some block can cover it with a fitting
   prefix before it and suffix after it. The line is replaced by the cells
   every consistent placement agrees on. This is exact: a line with no
   consistent placement is a contradiction, and a line with exactly one
   forces every cell.
2. **Propagation to a fixed point.** Rows and columns are solved again and
   again, dirty-line tracking only, until no line changes. A line that
   becomes fully determined is checked against its clue at once, so a
   contradiction is caught as soon as any line completes, not only when
   the whole grid is filled.
3. **Single-cell probing, at every search node.** Each unknown cell is
   tried filled and empty (each trial a propagation on a copy). A value
   that contradicts is ruled out; cells both trials agree on are settled.
   Probing runs in full passes, repeated while a pass still moves
   something — the deductions on the mid-size puzzles come slowly, a few
   cells a pass, and cutting a pass short loses them. Probing at every
   node (not just the root) is what keeps the search tree small: after a
   branch the added constraints make probing strong where at the root it
   was nearly useless.
4. **Depth-first search.** The branch cell is the first unknown cell of
   the line (row or column) with the fewest unknown cells, tried filled
   first, then empty. The search is iterative over an explicit stack —
   the branching depth can run into the hundreds, past the call stack's
   limit.

Branching on whole line placements (enumerate a line's consistent
placements, trial each) was tried and dropped: on the measured draws it
solves strictly less than cell branching (fresh draw B: 500,000 vs
600,000), because a line with dozens of surviving placements fans the
tree out and each trial costs a full propagation. Cell branching plus
probing at every node matches the kit's own reference solver's results
on the same puzzles (fresh draw B i005/i006: 160,626 / 172,883 work here
vs ~173,000 / ~174,000 for the reference).

## Worked example

A 3-cell line, clue `[2]`, all unknown. The consistent placements are
`##.` and `.##`. Their intersection forces the middle cell filled:

```
placements:  ##.   .##
intersection: .#.   ->  cell 1 is '#', cells 0 and 2 stay unknown
```

The line solver computes this without enumerating placements: forward
reachability says block `[2]` can end at cell 1 or 2, backward
reachability says it can start at cell 0 or 1, and only cell 1 is covered
by a block in every placement while also being empty in none.

## Determinism and the budget

The budget is counted in **line solves**, never in wall-clock time: one
unit of work is one exact line solve, and the program never reads the
clock, the environment (other than the input/output directory paths the
kit's starter uses), or anything outside `/bot`, `/input`, `/output`.
Two executions therefore write byte-identical output (verified: two runs
over the kit practice set diff clean).

The budget is split by the set's tier order (the generator draws indices
0–3 small, 4–5 mid-size 40–50, 6–9 big 60–70): small 30,000 work each,
mid-size 200,000 each, big 15,000 each, 450,000 total. One line solve
costs roughly 50 microseconds here once probing and trial overhead is
counted, so the caps bound a run to about 24 seconds worst case on this
machine against the 60-second budget.

## Verified calculations

Line solver validated against the kit's own reference line solver on
20,000 random lines (lengths 1–25, 0–6 blocks, random partial states):
0 mismatches in feasibility or in any forced cell (13,536 of the lines
were contradictions, all agreed).

Practice set (kit, sizes 22×17 to 65×69), scored with the kit's checker:

| instance | size | work | result |
| --- | --- | --- | --- |
| i001 | 22×17 | 128 | solved |
| i002 | 23×20 | 654 | solved |
| i003 | 30×24 | 265 | solved |
| i004 | 26×21 | 237 | solved |
| i005 | 44×43 | 57,225 | solved |
| i006 | 49×40 | 10,038 | solved |
| i007 | 61×66 | 15,001 (cap) | unsolved |
| i008 | 60×67 | 15,001 (cap) | unsolved |
| i009 | 65×69 | 15,001 (cap) | unsolved |
| i010 | 65×68 | 15,001 (cap) | unsolved |

Score **600,000** (6/10), every instance answered in format. House
baseline line-guess 1.0.0 on the same set: **200,000** (i001, i003).

Two fresh sets drawn with the kit's own generator (seeds
`fresh-seed-A`, `fresh-seed-B`, same tier structure) also score
**600,000** each (6/10). The hardest mid-size instance observed needed
172,883 work, inside the 200,000 mid-tier cap; the small tier never
needed more than ~700 work. Worst observed wall time over the three
sets: 15.5 seconds (fresh draw B, both mid-size puzzles hard).

## Why the 60–70 tier stays unsolved

Measured on the practice set's i007 (61×66): line solving settles 2 of
4,026 cells; a full probe settles 1 more in ~40,000 work. Every line
has 75,000–200,000,000,000+ consistent placements (smallest line:
346,104; median: ~471,000,000), so no line is branchable by placement
count and single-cell probing has nothing to bite on. Random sampling
experiments confirm the shape: a greedy descent placing sampled
placements contradicts after 1–5 lines, and depth-first search needs
far more than the 15,000-work attempt budget (an earlier build burned
10,000,000 work on i007 without solving it). The scored set's big tier
is expected to behave the same; the entry spends its budget where
probing can finish puzzles instead.
