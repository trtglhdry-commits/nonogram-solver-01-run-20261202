// Nonogram solver: line propagation to a fixed point, full probing, then
// deterministic depth-first backtracking. Budgeted by WORK (counted line
// solves), never by the clock, so two runs agree byte for byte.
//
// Input:  /input/<id>/puzzle.txt (or $MAKEFUN_INPUT_DIR)
//          "<width> <height>", then one line of block lengths per row
//          top to bottom, then one per column left to right; an empty
//          clue is written as 0.
// Output: /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR), one line
//          per row of '#' / '.', newline after each line.
//
// Method
// ------
// A line is solved exactly by dynamic programming: forward feasibility
// (first j blocks fit in the prefix) and backward feasibility (blocks j..
// fit in the suffix) mark every cell that can be empty and every cell some
// block placement must cover; a cell forced one way in every placement is
// settled, a cell with no placement at all is a contradiction.
// Propagation repeats line solving over dirty rows/columns until nothing
// moves. Probing tries each unknown cell both ways on a copy and rules out
// any value that contradicts, adopting cells both trials agree on.
// When probing stalls, search branches on the first unknown cell of the
// row or column with the fewest unknown cells, FILLED first, with
// propagation at every node. Every instance is answered in format even if
// the work budget runs out (unknown cells written as '.').
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Work budget in counted line solves, shared across the whole set: a
// single hard puzzle may spend at most PER_PUZZLE_WORK, the set at most
// TOTAL_WORK. No clock is ever read.
const TOTAL_WORK = 700000;
const PER_PUZZLE_WORK = 120000;

// Scratch line buffers, shared by every propagate() call: propagation is
// never re-entrant (single-threaded, sequential calls only), so reusing
// them avoids allocating four arrays per propagation. Sized for the
// largest lines the generator draws (60-70 a side) with room to spare.
const LINE_CAP = 512;
const ROW_BUF = new Int8Array(LINE_CAP);
const ROW_OUT = new Int8Array(LINE_CAP);
const COL_BUF = new Int8Array(LINE_CAP);
const COL_OUT = new Int8Array(LINE_CAP);

// ---------------------------------------------------------------- line DP

// Solve one line exactly. `line` holds UNKNOWN/FILLED/EMPTY, `clue` the
// block lengths, `out` receives the forced cells (UNKNOWN where the line
// does not decide). Returns false when no arrangement fits.
function solveLine(line, clue, out) {
  const L = line.length;
  const k = clue.length;
  const emptyBefore = new Int32Array(L + 1);
  const filledBefore = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;

  // fwd[j * W + i]: first j blocks fit in [0, i).
  const W = L + 1;
  const fwd = new Uint8Array((k + 1) * W);
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    for (let i = 1; i <= L; i++) {
      let ok = fwd[j * W + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && noEmpty(s, i)) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[(j - 1) * W + s - 1] === 1;
      }
      fwd[j * W + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W + L] !== 1) return false;

  // bwd[j * W + i]: blocks j..k-1 fit in [i, L).
  const bwd = new Uint8Array((k + 1) * W);
  for (let i = 0; i <= L; i++) bwd[k * W + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[j * W + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        if (j === k - 1) ok = bwd[k * W + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[(j + 1) * W + e + 1] === 1;
      }
      bwd[j * W + i] = ok ? 1 : 0;
    }
  }

  // Every placement of every block contributes to the cells it must cover.
  const fillMark = new Int32Array(L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0
        ? fwd[s] === 1
        : s >= 1 && line[s - 1] !== FILLED && fwd[j * W + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1
        ? bwd[k * W + e] === 1
        : e < L && line[e] !== FILLED && bwd[(j + 1) * W + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const canFill = run > 0;
    let canEmpty = false;
    if (line[c] !== FILLED) {
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W + c] === 1 && bwd[j * W + c + 1] === 1) {
          canEmpty = true;
          break;
        }
      }
    }
    if (!canFill && !canEmpty) return false;
    out[c] = canFill && canEmpty ? UNKNOWN : canFill ? FILLED : EMPTY;
  }
  return true;
}

// ------------------------------------------------------------- propagation

// Line solving to a fixed point on `grid` (changed in place). Starts from
// the dirty rows/columns given (all of them by default). Returns
// 'solved' | 'stuck' | 'contradiction' | 'budget'. `budget` is
// { work, limit }: each line solve counts 1 unit of work.
function propagate(p, grid, budget, dirtyRows, dirtyCols) {
  const W = p.width;
  const H = p.height;
  const rowQ = [];
  const colQ = [];
  const inRow = new Uint8Array(H);
  const inCol = new Uint8Array(W);
  const rows = dirtyRows === null || dirtyRows === undefined
    ? Array.from({ length: H }, (_, y) => y)
    : dirtyRows;
  const cols = dirtyCols === null || dirtyCols === undefined
    ? Array.from({ length: W }, (_, x) => x)
    : dirtyCols;
  for (const y of rows) {
    if (!inRow[y]) { inRow[y] = 1; rowQ.push(y); }
  }
  for (const x of cols) {
    if (!inCol[x]) { inCol[x] = 1; colQ.push(x); }
  }
  const rowBuf = ROW_BUF;
  const rowOut = ROW_OUT;
  const colBuf = COL_BUF;
  const colOut = COL_OUT;
  while (rowQ.length > 0 || colQ.length > 0) {
    while (rowQ.length > 0) {
      const y = rowQ.pop();
      inRow[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++budget.work > budget.limit) return 'budget';
      if (!solveLine(rowBuf.subarray(0, W), p.rows[y], rowOut.subarray(0, W))) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          if (!inCol[x]) { inCol[x] = 1; colQ.push(x); }
        }
      }
    }
    while (colQ.length > 0) {
      const x = colQ.pop();
      inCol[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++budget.work > budget.limit) return 'budget';
      if (!solveLine(colBuf.subarray(0, H), p.cols[x], colOut.subarray(0, H))) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          if (!inRow[y]) { inRow[y] = 1; rowQ.push(y); }
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === UNKNOWN) return 'stuck';
  }
  return verify(p, grid) ? 'solved' : 'contradiction';
}

// Whether a grid with no unknown cell satisfies every clue.
function verify(p, grid) {
  const W = p.width;
  const H = p.height;
  for (let y = 0; y < H; y++) {
    if (!sameClue(lineClue(grid, y * W, W, 1), p.rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    if (!sameClue(lineClue(grid, x, H, W), p.cols[x])) return false;
  }
  return true;
}

function lineClue(grid, start, n, step) {
  const out = [];
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (grid[start + i * step] === FILLED) run++;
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
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// ------------------------------------------------------------------ probing

// Propagation on a copy with one cell set. Returns { grid, status }.
function trial(p, grid, cell, value, budget) {
  const g = grid.slice();
  g[cell] = value;
  const y = (cell / p.width) | 0;
  const x = cell % p.width;
  const status = propagate(p, g, budget, [y], [x]);
  return { grid: g, status };
}

// Probing on `grid` (changed in place): propagate, then try every unknown
// cell both ways; a value that contradicts is ruled out, cells both trials
// agree on are set, and it repeats until a full pass moves nothing.
function probe(p, grid, budget, dirtyRows, dirtyCols) {
  let status = propagate(p, grid, budget, dirtyRows, dirtyCols);
  if (status !== 'stuck') return status;
  for (let pass = 0; pass < 30; pass++) {
    let moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (budget.work > budget.limit) return 'budget';
      const a = trial(p, grid, cell, FILLED, budget);
      if (a.status === 'solved') {
        grid.set(a.grid);
        return 'solved';
      }
      const b = trial(p, grid, cell, EMPTY, budget);
      if (b.status === 'solved') {
        grid.set(b.grid);
        return 'solved';
      }
      if (budget.work > budget.limit) return 'budget';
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
        let changed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          moved = true;
          status = propagate(p, grid, budget, null, null);
          if (status !== 'stuck') return status;
        }
      }
    }
    if (!moved) break;
  }
  return 'stuck';
}

// ------------------------------------------------------------------ search

// The unknown cell to branch on: the first unknown cell of the line
// (row, then column) with the fewest unknown cells. Deterministic.
function branchCell(p, grid) {
  const W = p.width;
  const H = p.height;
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

// Solve one puzzle. Returns a grid (Int8Array); on budget exhaustion the
// best grid reached so far, with unknown cells left for the caller to
// write as '.'.
function solvePuzzle(p, budget) {
  const grid = new Int8Array(p.width * p.height);
  const root = probe(p, grid, budget, null, null);
  if (root === 'solved') return grid;
  if (root === 'contradiction' || root === 'budget') return grid;
  // Gate: when probing settled almost nothing (a loose random puzzle),
  // depth-first search is blind and would burn the whole budget without
  // finding a solution, so skip it and answer the probed grid. Probing
  // that settled most cells leaves few unknowns and DFS finishes in a
  // handful of nodes.
  let unknown = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknown++;
  if (unknown * 5 > grid.length * 3) return grid;

  // Iterative depth-first search: a frame holds the grid at that node,
  // the branch cell, and which value to try next (0 FILLED, 1 EMPTY).
  // Nodes near the root also probe; deeper nodes propagate only.
  const stack = [{ grid, cell: branchCell(p, grid), next: 0 }];
  while (stack.length > 0) {
    if (budget.work > budget.limit) break;
    const top = stack[stack.length - 1];
    if (top.cell < 0 || top.next >= 2) {
      stack.pop();
      continue;
    }
    const value = top.next === 0 ? FILLED : EMPTY;
    top.next++;
    const g = top.grid.slice();
    g[top.cell] = value;
    const y = (top.cell / p.width) | 0;
    const x = top.cell % p.width;
    const depth = stack.length;
    const status = depth <= 2
      ? probe(p, g, budget, [y], [x])
      : propagate(p, g, budget, [y], [x]);
    if (status === 'solved') return g;
    if (status === 'stuck') {
      stack.push({ grid: g, cell: branchCell(p, g), next: 0 });
    }
    // 'contradiction' and 'budget': this value is dead, try the next.
  }
  // Budget out (or, should not happen, tree exhausted): fall back to the
  // deepest grid reached, which the caller writes with unknowns as '.'.
  return stack.length > 0 ? stack[stack.length - 1].grid : grid;
}

// ---------------------------------------------------------------------- io

function parsePuzzle(text) {
  const lines = text.split('\n').map((s) => s.trim()).filter((s) => s.length > 0);
  const [width, height] = lines[0].split(/\s+/).map(Number);
  const parseClue = (s) => {
    const nums = s.split(/\s+/).map(Number);
    return nums.length === 1 && nums[0] === 0 ? [] : nums;
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(parseClue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(parseClue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

function gridText(p, grid) {
  const lines = [];
  for (let y = 0; y < p.height; y++) {
    let s = '';
    for (let x = 0; x < p.width; x++) {
      s += grid[y * p.width + x] === FILLED ? '#' : '.';
    }
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
let spent = 0;
for (const id of readdirSync(I).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const limit = Math.min(PER_PUZZLE_WORK, Math.max(0, TOTAL_WORK - spent));
  const budget = { work: 0, limit };
  const grid = solvePuzzle(puzzle, budget);
  spent += budget.work;
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
