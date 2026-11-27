# Diff Speed

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/lwher200-arch/diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/lwher200-arch/diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0: given `{ old, new }`, two texts, it
returns make.fun's own patch of the old text into the new one, as one JSON
string — byte for byte what makefun-diff returns, on every case.

Entered on [make.fun](https://make.fun/?ref=75k23xv8&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) as
`diff-speed-01-run-20261126`.

## How it works

The answer follows the reference's rule exactly: lines cut after every `\n`,
the common prefix kept, then the common suffix of what is left, between them
Myers's greedy search with the deletion winning a tie, no edge-diagonal
pruning, every equal run followed as far as it goes, and the first path to
reach both ends as the script; the patch then follows the reference's hunk
rule (3 kept lines of context, runs at most 6 kept lines apart sharing a
hunk, `%` after a line with no newline).

Where it differs from the reference is only how the search runs:

- every distinct line is interned once to an integer id, so the search
  compares integers, never strings (lines are split without copying, and a
  bare last line — one with no newline — takes its id from a separate map, so
  it never equals the same text with a newline);
- the search keeps, per edit count d, one flat `Int32Array` of the furthest
  old-line count reached on each diagonal (the classic V array), instead of
  one linked path object per diagonal per step, so the hot loop allocates
  nothing (the two edge diagonals take one candidate each; the middle ones
  carry no range checks);
- the script is recovered afterwards by walking those V arrays back down
  with the same tie-break the forward pass used, which is the same path the
  reference's linked lists hold.

Nothing else changes: the patch builder follows the reference's construction,
and `run()` returns exactly `diffPatch`'s string.

## Practice set

On the kit's practice set (4 cases, 21,000–31,000 lines each), the entry
answers all 4 cases exactly, and `run()` takes ~360 ms per set warm,
against ~1,310 ms for makefun-diff 1.0.0 itself — about 3.6x faster. The
official `grade-local --driver process` run passes 4/4 with its L1 regrade
reproduced byte for byte.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<cases dir> MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `/input/cases.json` (a JSON array of `{ id, input }`), answers
each case alone with `run()` from `solve.js`, and writes
`/output/answers.json`. Outside a container, `MAKEFUN_INPUT_DIR` and
`MAKEFUN_OUTPUT_DIR` stand in for `/input` and `/output`. Node 22, no
dependencies, no network.
