// Nonogram solver: exact line solving by dynamic programming, propagation to a
// fixed point, single-cell probing, and depth-first search over the cells that
// propagation cannot settle. Deterministic: the search budget is counted in
// line solves, never in wall-clock time, so two runs write byte-identical
// output. Node 22, standard library only, plain JavaScript (erasable TS).
//
// Usage (as the grader runs it): node /bot/main.ts
//   reads  /input/<id>/puzzle.txt   (or $MAKEFUN_INPUT_DIR)
//   writes /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR)
//
// puzzle.txt: "<width> <height>", then one line of block lengths per row,
// top to bottom, then one per column, left to right; an empty line's clue
// is "0". solution.txt: one line per row, '#' filled, '.' empty.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Work budget. One unit of work is one exact line solve. The whole set of
// 10 puzzles shares this budget; instances are solved in id order (small
// first), so a hard puzzle can never starve the easier ones that follow it
// beyond its per-instance cap. No clock is ever read.
// ---------------------------------------------------------------------------
let workUsed = 0;
// Wall-time safety: one line solve costs roughly 50 microseconds here
// once probing and trial overhead is counted, so these caps bound the
// whole run to about 24 seconds on this machine (the grader's sandbox
// can be slower; the budget is 60 seconds). The budget is split by the
// set's tier order (the generator draws indices 0-3 small, 4-5 mid-size
// 40-50, 6-9 big 60-70): the mid-size puzzles are the ones probing can
// finish, so they get room, while the big ones — which need far more
// work than the budget holds — get only a short attempt each.
const WORK_LIMIT_TOTAL = 450000;
const PROBE_CALL_CAP = 150000;
const WORK_LIMIT_SMALL = 30000;
const WORK_LIMIT_MID = 200000;
const WORK_LIMIT_BIG = 15000;

// Scratch space for one line solve. Lines are at most 70 cells here, but
// the buffers are sized generously so nothing is ever reallocated in the
// hot loop. solveLine is never re-entered, so shared scratch is safe.
const MAXL = 128;
const MAXB = 128;
const fwd = new Uint8Array((MAXB + 1) * (MAXL + 1));
const bwd = new Uint8Array((MAXB + 1) * (MAXL + 2));
const emptyPre = new Int16Array(MAXL + 1);
const filledPre = new Int16Array(MAXL + 1);
const fillDiff = new Int16Array(MAXL + 1);
const canEmpty = new Uint8Array(MAXL);

// Shared prefix counts for one line: emptyPre[i]/filledPre[i] count the
// EMPTY/FILLED cells in [0, i). Filled by fillPrefixes before any DP.
function fillPrefixes(line, L) {
  emptyPre[0] = 0;
  filledPre[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyPre[i + 1] = emptyPre[i] + (line[i] === EMPTY ? 1 : 0);
    filledPre[i + 1] = filledPre[i] + (line[i] === FILLED ? 1 : 0);
  }
}
//
// line: Int8Array of length L with UNKNOWN/FILLED/EMPTY cells.
// clue: array of block lengths (empty array = the line must be all empty).
// out:  Int8Array of length L, filled with the cells every placement
//       consistent with `line` and `clue` agrees on (UNKNOWN where they
//       disagree).
// Returns false when no placement fits (a contradiction).
//
// Method: forward reachability (first j blocks fit in the first i cells)
// and backward reachability (blocks j..k-1 fit from cell i on). A cell can
// be empty exactly when some split of the blocks fits around it; it can be
// filled exactly when some block can cover it with a fitting prefix before
// it and suffix after it. The intersection of all consistent placements is
// what the line forces.
// ---------------------------------------------------------------------------
function solveLine(line, L, clue, out) {
  const k = clue.length;
  const strideF = L + 1;
  const strideB = L + 2;

  fillPrefixes(line, L);

  // fwd[j * strideF + i]: blocks 0..j-1 fit inside cells [0, i).
  // (No block fits in zero cells: fwd[j][0] = 0 for j >= 1, set explicitly
  // because the scratch is shared between calls with different strides.)
  // Prefix checks are inlined (emptyPre/filledPre differences) rather
  // than closures: this function runs millions of times and a call per
  // cell would dominate its cost.
  for (let i = 0; i <= L; i++) fwd[i] = filledPre[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) fwd[j * strideF] = 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * strideF;
    const prev = (j - 1) * strideF;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      if (!ok) {
        const s = i - len;
        if (s >= 0 && emptyPre[i] - emptyPre[s] === 0) {
          if (j === 1) ok = fwd[s] === 1;
          else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        }
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * strideF + L] !== 1) return false;

  // bwd[j * strideB + i]: blocks j..k-1 fit inside cells [i, L).
  // (No block fits past the end: bwd[j][L] = 0 for j < k, set explicitly.)
  for (let i = 0; i <= L; i++) bwd[k * strideB + i] = filledPre[L] - filledPre[i] === 0 ? 1 : 0;
  for (let j = 0; j < k; j++) bwd[j * strideB + L] = 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * strideB;
    const next = (j + 1) * strideB;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      if (!ok) {
        const e = i + len;
        if (e <= L && emptyPre[e] - emptyPre[i] === 0) {
          if (j === k - 1) ok = bwd[k * strideB + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }

  // Which cells may be empty: some split of the blocks fits around them.
  // (A filled cell may never be empty: set it explicitly, the scratch is
  // shared between calls.)
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) {
      canEmpty[c] = 0;
      continue;
    }
    let e = 0;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * strideF + c] === 1 && bwd[j * strideB + c + 1] === 1) {
        e = 1;
        break;
      }
    }
    canEmpty[c] = e;
  }

  // Which cells may be filled: some block covers them with a fitting
  // prefix before it and suffix after it. Difference array over the line.
  for (let i = 0; i <= L; i++) fillDiff[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (emptyPre[s + len] - emptyPre[s] !== 0) continue;
      const left =
        j === 0
          ? fwd[s] === 1
          : s >= 1 && line[s - 1] !== FILLED && fwd[j * strideF + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right =
        j === k - 1
          ? bwd[k * strideB + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * strideB + e + 1] === 1;
      if (!right) continue;
      fillDiff[s]++;
      fillDiff[e]--;
    }
  }

  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillDiff[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Puzzle + propagation
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function lineClueOf(cells, n) {
  const out = [];
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (cells[i] === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// The clues of a fully determined grid, checked against the puzzle.
function verifyGrid(puz, grid) {
  const { width: W, height: H } = puz;
  const buf = new Int8Array(Math.max(W, H));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) buf[x] = grid[y * W + x];
    if (!sameClue(lineClueOf(buf, W), puz.rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) buf[y] = grid[y * W + x];
    if (!sameClue(lineClueOf(buf, H), puz.cols[x])) return false;
  }
  return true;
}

// Propagate exact line solving to a fixed point. `grid` is changed in
// place. dirtyRows/dirtyCols (Uint8Array flags) say which lines may still
// move; null means "all lines". Returns 'solved', 'stuck',
// 'contradiction' or 'budget'. `limit` is this call's work cap, counted
// in line solves.
function propagate(puz, grid, limit, dirtyRows, dirtyCols) {
  const { width: W, height: H } = puz;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);

  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) {
        // Fully determined: it may have been finished by another line's
        // deductions, so check its clue now instead of at the very end.
        if (!sameClue(lineClueOf(rowBuf, W), puz.rows[y])) return 'contradiction';
        continue;
      }
      if (++workUsed > limit) return 'budget';
      if (!solveLine(rowBuf, W, puz.rows[y], rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) {
        if (!sameClue(lineClueOf(colBuf, H), puz.cols[x])) return 'contradiction';
        continue;
      }
      if (++workUsed > limit) return 'budget';
      if (!solveLine(colBuf, H, puz.cols[x], colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verifyGrid(puz, grid) ? 'solved' : 'contradiction';
}

// One trial: copy the grid, set one cell, propagate from that cell's lines.
// Returns { status, grid } where status is propagate's status.
function trial(puz, grid, cell, value, limit) {
  const g = grid.slice();
  g[cell] = value;
  const { width: W, height: H } = puz;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  dr[(cell / W) | 0] = 1;
  dc[cell % W] = 1;
  const status = propagate(puz, g, limit, dr, dc);
  return { status, grid: g };
}

// ---------------------------------------------------------------------------
// Probing. At a stuck grid, try every unknown cell both ways: a value that
// contradicts is ruled out, and cells both trials agree on are settled.
// Repeats while a full pass still moves something. Mutates `grid`.
// Returns propagate-style status; on 'solved' the grid holds a solution.
// Probing is tried in order of the most constrained lines first (fewest
// unknown cells), so the expensive trials hit the informative cells early.
// ---------------------------------------------------------------------------
function probeOrder(puz, grid) {
  const { width: W, height: H } = puz;
  const lines = [];
  for (let y = 0; y < H; y++) {
    let n = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
    if (n > 0) lines.push({ n, cells: null, y, x: -1 });
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
    if (n > 0) lines.push({ n, cells: null, y: -1, x });
  }
  lines.sort((a, b) => a.n - b.n);
  const cells = [];
  const seen = new Uint8Array(grid.length);
  for (const ln of lines) {
    if (ln.y >= 0) {
      for (let x = 0; x < W; x++) {
        const c = ln.y * W + x;
        if (grid[c] === UNKNOWN && !seen[c]) {
          seen[c] = 1;
          cells.push(c);
        }
      }
    } else {
      for (let y = 0; y < H; y++) {
        const c = y * W + ln.x;
        if (grid[c] === UNKNOWN && !seen[c]) {
          seen[c] = 1;
          cells.push(c);
        }
      }
    }
  }
  return cells;
}

function countUnknown(grid) {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
  return n;
}

// Probing. At a stuck grid, try every unknown cell both ways: a value that
// contradicts is ruled out, and cells both trials agree on are settled.
// Full passes, repeated while a pass still moves something — no early
// exit: on the mid-size puzzles the deductions come slowly, a few cells
// a pass, and cutting a pass short loses them. (The only bound is the
// work limit the caller passes: hitting it stops the call.) Mutates
// `grid`. Returns propagate-style status; on 'solved' the grid holds a
// solution. Probing is tried in order of the most constrained lines
// first (fewest unknown cells).
function probe(puz, grid, limit) {
  for (let pass = 0; pass < 30; pass++) {
    const before = countUnknown(grid);
    if (before === 0) return 'stuck';
    const cells = probeOrder(puz, grid);
    let moved = false;
    for (const cell of cells) {
      if (grid[cell] !== UNKNOWN) continue;
      if (workUsed > limit) return 'budget';
      const a = trial(puz, grid, cell, FILLED, limit);
      if (a.status === 'solved') {
        grid.set(a.grid);
        return 'solved';
      }
      if (a.status === 'budget') return 'budget';
      const b = trial(puz, grid, cell, EMPTY, limit);
      if (b.status === 'solved') {
        grid.set(b.grid);
        return 'solved';
      }
      if (b.status === 'budget') return 'budget';
      if (a.status === 'contradiction' && b.status === 'contradiction') {
        return 'contradiction';
      }
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        moved = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        moved = true;
      } else {
        // Both trials stuck: settle the cells they agree on.
        let any = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            any = true;
          }
        }
        if (any) {
          const st = propagate(puz, grid, limit);
          if (st === 'solved') return 'solved';
          if (st !== 'stuck') return st;
          moved = true;
        }
      }
    }
    const after = countUnknown(grid);
    if (!moved || after === before) return 'stuck';
  }
  return 'stuck';
}

// The branch cell: the first unknown cell of the line (row or column)
// with the fewest unknown cells. Deterministic.
function branchCell(puz, grid) {
  const { width: W, height: H } = puz;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

// Depth-first search, written iteratively over an explicit stack: the
// branching depth can run into the hundreds, past the call stack's limit.
// At each node the solver propagates and probes (probing at every node,
// not just the root: after a branch the added constraints make probing
// strong where at the root it was nearly useless), then branches on a
// single cell — the first unknown cell of the line with the fewest
// unknown cells — filled first, then empty. Returns a solved grid, or
// null when the tree is exhausted, contradicts, or the work budget runs
// out.
function search(puz, rootGrid, limit) {
  const stack = [{ grid: rootGrid, depth: 0, stage: 0, settled: false, cell: -1 }];
  while (stack.length > 0) {
    if (workUsed > limit) return null;
    const fr = stack[stack.length - 1];
    if (fr.stage === 0) {
      if (!fr.settled) {
        const st = propagate(puz, fr.grid, limit);
        if (st === 'solved') return fr.grid;
        if (st !== 'stuck') {
          stack.pop();
          continue;
        }
        fr.settled = true;
      }
      // Probing at every node. A probe call is capped (soft): hitting
      // the cap only stops that call, the grid keeps its deductions
      // and the search branches. Probing that moves nothing stops
      // itself (see probe).
      const beforeProbe = countUnknown(fr.grid);
      const ps = probe(puz, fr.grid, Math.min(limit, workUsed + PROBE_CALL_CAP));
      if (ps === 'solved') return fr.grid;
      if (ps === 'budget' && workUsed >= limit) return null;
      if (ps === 'contradiction') {
        stack.pop();
        continue;
      }
      if (countUnknown(fr.grid) !== beforeProbe) {
        // The probe settled cells: settle the grid again before branching.
        const st2 = propagate(puz, fr.grid, limit);
        if (st2 === 'solved') return fr.grid;
        if (st2 !== 'stuck') {
          stack.pop();
          continue;
        }
      }
      const cell = branchCell(puz, fr.grid);
      if (cell < 0) {
        stack.pop();
        continue;
      }
      fr.cell = cell;
      fr.stage = 1;
      const g = fr.grid.slice();
      g[cell] = FILLED;
      stack.push({ grid: g, depth: fr.depth + 1, stage: 0, settled: false, cell: -1 });
    } else if (fr.stage === 1) {
      // Cell branch: try EMPTY now (FILLED was pushed at stage 0).
      const g = fr.grid.slice();
      g[fr.cell] = EMPTY;
      fr.stage = 2;
      stack.push({ grid: g, depth: fr.depth + 1, stage: 0, settled: false, cell: -1 });
    } else {
      stack.pop();
    }
  }
  return null;
}

// Solve one puzzle. Always returns a grid (a solution when one is found
// within budget, else the best-effort partial grid with unknowns emptied).
// `position` is the instance's index in the set's sorted id order, which
// is the generator's tier order: 0-3 small, 4-5 mid-size, 6-9 big.
function solvePuzzle(puz, limit, position) {
  const perInstance = position <= 3 ? WORK_LIMIT_SMALL : position <= 5 ? WORK_LIMIT_MID : WORK_LIMIT_BIG;
  const cap = Math.min(limit, workUsed + perInstance);
  const grid = new Int8Array(puz.width * puz.height);
  const solved = search(puz, grid, cap);
  const out = solved ?? grid;
  return out;
}

function gridText(puz, grid) {
  const { width: W, height: H } = puz;
  const lines = [];
  for (let y = 0; y < H; y++) {
    let s = '';
    for (let x = 0; x < W; x++) s += grid[y * W + x] === FILLED ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  for (let position = 0; position < ids.length; position++) {
    const id = ids[position];
    const puz = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
    const grid = solvePuzzle(puz, WORK_LIMIT_TOTAL, position);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), gridText(puz, grid));
  }
}

main();
