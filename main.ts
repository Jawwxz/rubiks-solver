// Rubik's Cube solver — Kociemba two-phase search, written from scratch.
//
// One run answers all 10 instances of a set: it reads /input/<id>/cube.txt
// (54-char Kociemba facelets) and writes /output/<id>/solution.txt.
//
// Method (from first principles, no copied solver code):
//   Phase 1: IDA* over the cubie coordinates twist (2187), flip (2048) and
//   slice (495) until the cube is in the subgroup G1 (all three zero).
//   Phase 2: IDA* inside G1 over corner permutation (40320), the permutation
//   of the 8 U/D edges (40320) and the permutation of the 4 slice edges (24),
//   using only the 10 G1 moves (U, D quarter/half turns; R2, L2, F2, B2).
//   Both phases use admissible pruning tables built by breadth-first search
//   at startup: (slice,twist) and (slice,flip) for phase 1, (corner-perm,
//   slice-perm) and (edge-perm, slice-perm) for phase 2. All lookup tables
//   are COMPUTED AT RUNTIME; nothing is shipped as data.
//   To beat a plain first-solution two-phase search, phase 1 enumerates
//   several G1 states at each depth and phase 2 finds the shortest
//   completion of each, keeping the best total found.
//
// Determinism: the search is bounded by COUNTED nodes, never by the wall
// clock. The program reads no clock, no randomness and no environment value
// as a source of variation, so two runs on the same input write identical
// bytes. It uses only node:fs / node:path and its own source.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model. Faces U R F D L B (indices 0..5). A move is face*3 + power:
// power 0 = quarter turn, 1 = half turn, 2 = counter-quarter turn.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';

// The six quarter turns as cubie permutations / orientation changes.
// cp/co: 8 corners; ep/eo: 12 edges. This is the definition of the moves.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Compose two moves: apply a, then b.
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let t = 0; t < 8; t++) { cp[t] = a.cp[b.cp[t]]; co[t] = (a.co[b.cp[t]] + b.co[t]) % 3; }
  for (let t = 0; t < 12; t++) { ep[t] = a.ep[b.ep[t]]; eo[t] = (a.eo[b.ep[t]] + b.eo[t]) % 2; }
  return { cp, co, ep, eo };
}

// All 18 moves.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let cur = BASIC[f];
  for (let p = 0; p < 3; p++) { MOVES.push(cur); cur = composeMove(cur, BASIC[f]); }
}
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAME.push(FACES[f] + ['', '2', "'"][p]);

// The 10 moves of the phase-2 subgroup G1: U, D quarter/half turns + R2 L2 F2 B2.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2FACE = P2MOVES.map((m) => (m / 3) | 0);

// ---------------------------------------------------------------------------
// Facelet geometry (Kociemba order: faces U,R,F,D,L,B, 9 facelets each).
// CORNER_FACELET[i] / EDGE_FACELET[i]: facelet indices of corner/edge slot i.
// CORNER_COLOR[j] / EDGE_COLOR[j]: face indices of the colours of piece j.
// ---------------------------------------------------------------------------
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = [
  [0, 1, 2], [0, 2, 4], [0, 4, 5], [0, 5, 1],
  [3, 2, 1], [3, 4, 2], [3, 5, 4], [3, 1, 5],
];
const EDGE_COLOR = [
  [0, 1], [0, 2], [0, 4], [0, 5], [3, 1], [3, 2],
  [3, 4], [3, 5], [2, 1], [2, 4], [5, 4], [5, 1],
];
const FACE_CODE = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };

// Parse a 54-char facelet string into cubie form, or null if it is no cube.
function parseFacelets(s) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  const fl = new Array(54);
  for (let i = 0; i < 54; i++) {
    const c = FACE_CODE[s[i]];
    if (c === undefined) return null;
    fl[i] = c;
  }
  for (let i = 0; i < 6; i++) if (fl[9 * i + 4] !== i) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Array(8).fill(false);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && fl[CORNER_FACELET[i][ori]] !== 0 && fl[CORNER_FACELET[i][ori]] !== 3) ori++;
    if (ori === 3) return null;
    const c0 = fl[CORNER_FACELET[i][ori]];
    const c1 = fl[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = fl[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (CORNER_COLOR[k][0] === c0 && CORNER_COLOR[k][1] === c1 && CORNER_COLOR[k][2] === c2) { j = k; break; }
    }
    if (j < 0 || seenC[j]) return null;
    seenC[j] = true;
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Array(12).fill(false);
  for (let i = 0; i < 12; i++) {
    const a = fl[EDGE_FACELET[i][0]];
    const b = fl[EDGE_FACELET[i][1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) {
      if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; o = 0; break; }
      if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; o = 1; break; }
    }
    if (j < 0 || seenE[j]) return null;
    seenE[j] = true;
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function isSolvedCube(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Coordinates: factorials, binomials, Lehmer codes, base-3 / base-2 codes.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const POW2 = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  for (let k = 0; k <= 12; k++) {
    if (k === 0 || k === n) CNK[n][k] = 1;
    else if (k < n) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

function permRank(a) {
  const n = a.length;
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}

function permUnrank(r, n, out) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (r / f) | 0;
    r -= q * f;
    out[i] = avail[q];
    avail.splice(q, 1);
  }
}

// Twist: base-3 number of the first 7 corner orientations (8th is implied).
function twistEncode(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[6 - i];
  return t;
}
function twistDecode(t, co) {
  let rem = t;
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const p = POW3[6 - i];
    co[i] = (rem / p) | 0;
    rem -= co[i] * p;
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
}

// Flip: base-2 number of the first 11 edge orientations (12th is implied).
function flipEncode(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] * POW2[10 - i];
  return f;
}
function flipDecode(f, eo) {
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = (f >> (10 - i)) & 1;
    sum += eo[i];
  }
  eo[11] = sum % 2;
}

// Slice: combination rank of the positions of the 4 slice edges (pieces 8..11)
// among the 12 edge slots, sorted ascending s0<s1<s2<s3. The coordinate is
// 0 exactly when the slice edges sit in their home slots {8,9,10,11}, so
// the rank is taken from the far end: slice = 494 - rank.
function sliceRankOfPositions(pos) {
  return CNK[pos[0]][1] + CNK[pos[1]][2] + CNK[pos[2]][3] + CNK[pos[3]][4];
}
function sliceEncodeEp(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return 494 - sliceRankOfPositions(pos);
}
function sliceDecode(s, pos) {
  let rem = 494 - s;
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (n + 1 <= 11 && CNK[n + 1][k] <= rem) n++;
    pos[k - 1] = n;
    rem -= CNK[n][k];
  }
}
function sliceEncodeMask(mask) {
  const pos = [];
  for (let i = 0; i < 12; i++) if ((mask >> i) & 1) pos.push(i);
  return 494 - sliceRankOfPositions(pos);
}

// ---------------------------------------------------------------------------
// Move tables (computed at startup from the coordinate definitions above).
// ---------------------------------------------------------------------------
const twistMove = new Uint16Array(2187 * 18);
const flipMove = new Uint16Array(2048 * 18);
const sliceMove = new Uint16Array(495 * 18);
const cpMove = new Uint16Array(40320 * 10);
const epMove = new Uint16Array(40320 * 10);
const spMove = new Uint8Array(24 * 10);

function buildMoveTables() {
  const co = new Array(8);
  const co2 = new Array(8);
  const eo = new Array(12);
  const eo2 = new Array(12);
  const pos = new Array(4);
  const cp = new Array(8);
  const cp2 = new Array(8);
  const ep8 = new Array(8);
  const ep2 = new Array(8);
  const sp4 = new Array(4);
  const sp2 = new Array(4);

  for (let t = 0; t < 2187; t++) {
    twistDecode(t, co);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let to = 0; to < 8; to++) co2[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
      twistMove[t * 18 + m] = twistEncode(co2);
    }
  }
  for (let f = 0; f < 2048; f++) {
    flipDecode(f, eo);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let to = 0; to < 12; to++) eo2[to] = (eo[mv.ep[to]] + mv.eo[to]) % 2;
      flipMove[f * 18 + m] = flipEncode(eo2);
    }
  }
  for (let s = 0; s < 495; s++) {
    sliceDecode(s, pos);
    let mask = 0;
    for (let i = 0; i < 4; i++) mask |= 1 << pos[i];
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      let nmask = 0;
      for (let to = 0; to < 12; to++) if ((mask >> mv.ep[to]) & 1) nmask |= 1 << to;
      sliceMove[s * 18 + m] = sliceEncodeMask(nmask);
    }
  }
  for (let c = 0; c < 40320; c++) {
    permUnrank(c, 8, cp);
    for (let j = 0; j < 10; j++) {
      const mv = MOVES[P2MOVES[j]];
      for (let to = 0; to < 8; to++) cp2[to] = cp[mv.cp[to]];
      cpMove[c * 10 + j] = permRank(cp2);
    }
  }
  for (let e = 0; e < 40320; e++) {
    permUnrank(e, 8, ep8);
    for (let j = 0; j < 10; j++) {
      const mv = MOVES[P2MOVES[j]];
      for (let to = 0; to < 8; to++) ep2[to] = ep8[mv.ep[to]];
      epMove[e * 10 + j] = permRank(ep2);
    }
  }
  for (let p = 0; p < 24; p++) {
    permUnrank(p, 4, sp4);
    for (let j = 0; j < 10; j++) {
      const mv = MOVES[P2MOVES[j]];
      for (let to = 0; to < 4; to++) sp2[to] = sp4[mv.ep[8 + to] - 8];
      spMove[p * 10 + j] = permRank(sp2);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables (breadth-first search at startup; -1 = unvisited).
// ---------------------------------------------------------------------------
const prunTW = new Int8Array(495 * 2187).fill(-1); // (slice, twist) -> G1
const prunFL = new Int8Array(495 * 2048).fill(-1); // (slice, flip) -> G1
const prunCP = new Int8Array(40320 * 24).fill(-1); // (corner perm, slice perm) -> solved
const prunEP = new Int8Array(40320 * 24).fill(-1); // (U/D edge perm, slice perm) -> solved

function bfsPhase1(prun, nX, moveX) {
  const size = 495 * nX;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  prun[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = prun[idx] + 1;
    const sl = (idx / nX) | 0;
    const x = idx - sl * nX;
    const xb = x * 18;
    const sb = sl * 18;
    for (let m = 0; m < 18; m++) {
      const nidx = sliceMove[sb + m] * nX + moveX[xb + m];
      if (prun[nidx] < 0) { prun[nidx] = d; queue[tail++] = nidx; }
    }
  }
}

function bfsPhase2(prun, moveA) {
  const size = 40320 * 24;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  prun[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = prun[idx] + 1;
    const a = (idx / 24) | 0;
    const sp = idx - a * 24;
    const ab = a * 10;
    const sb = sp * 10;
    for (let j = 0; j < 10; j++) {
      const nidx = moveA[ab + j] * 24 + spMove[sb + j];
      if (prun[nidx] < 0) { prun[nidx] = d; queue[tail++] = nidx; }
    }
  }
}

buildMoveTables();
bfsPhase1(prunTW, 2187, twistMove);
bfsPhase1(prunFL, 2048, flipMove);
bfsPhase2(prunCP, cpMove);
bfsPhase2(prunEP, epMove);

function phase1Heuristic(tw, fl, sl) {
  const a = prunTW[sl * 2187 + tw];
  const b = prunFL[sl * 2048 + fl];
  return Math.max(a < 0 ? 0 : a, b < 0 ? 0 : b);
}
function phase2Heuristic(cp, ep, sp) {
  const a = prunCP[cp * 24 + sp];
  const b = prunEP[ep * 24 + sp];
  return Math.max(a < 0 ? 0 : a, b < 0 ? 0 : b);
}

// ---------------------------------------------------------------------------
// Search. Budgets are counted nodes, never wall-clock time, so the run is
// deterministic. Move pruning: never the same face twice in a row, and never
// the reverse order on one axis (U then D is canonical; D then U is the same
// cube in the same length, so it is skipped).
// ---------------------------------------------------------------------------
const NODE_BUDGET = 60000000; // counted nodes per cube, pass 1 (observed max ~37M)
const P1_MAX_SOLUTIONS = 10000; // G1 states tried per phase-1 depth level
const P2_FIRST_CAP = 12; // phase-2 depth cap before any best total exists
const P1_MAX_DEPTH = 12; // every cube reaches G1 within 12 moves
const TARGET_STOP = 18; // stop searching a cube once a solution this short exists

const ABORT = { abort: true };
let nodes = 0;
let nodeBudget = NODE_BUDGET;
let best = Infinity;
let bestMoves = null;
let curMoves = new Int8Array(32);
let p2Moves = new Int8Array(32);
let p2FoundLen = -1;
let p1Tried = 0;
let p1MaxSolutions = P1_MAX_SOLUTIONS;
let p2FirstCap = P2_FIRST_CAP;
let levelCapHit = false;
let sTw0 = 0;
let sFl0 = 0;
let sSl0 = 0;
let sCp0 = null;
let sEp0 = null;

function dfs2(cp, ep, sp, depth, maxDepth, prevFace) {
  if (++nodes > nodeBudget) throw ABORT;
  const h = phase2Heuristic(cp, ep, sp);
  if (depth + h > maxDepth) return false;
  if (h === 0) { p2FoundLen = depth; return true; }
  if (depth === maxDepth) return false;
  for (let j = 0; j < 10; j++) {
    const f = P2FACE[j];
    if (f === prevFace) continue;
    if (prevFace === f + 3) continue;
    p2Moves[depth] = P2MOVES[j];
    if (dfs2(cpMove[cp * 10 + j], epMove[ep * 10 + j], spMove[sp * 10 + j], depth + 1, maxDepth, f)) return true;
  }
  return false;
}

// Try to complete a phase-1 solution of length len1 (moves in curMoves).
function tryPhase2(len1) {
  let cp = sCp0.slice();
  let ep = sEp0.slice();
  for (let i = 0; i < len1; i++) {
    const mv = MOVES[curMoves[i]];
    const ncp = new Array(8);
    const nep = new Array(12);
    for (let t = 0; t < 8; t++) ncp[t] = cp[mv.cp[t]];
    for (let t = 0; t < 12; t++) nep[t] = ep[mv.ep[t]];
    cp = ncp;
    ep = nep;
  }
  const cpI = permRank(cp);
  const epI = permRank(ep.slice(0, 8));
  const spI = permRank([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);
  const h2 = phase2Heuristic(cpI, epI, spI);
  const cap = best === Infinity ? p2FirstCap : best - 1 - len1;
  if (cap < h2) return;
  for (let d = h2; d <= cap; d++) {
    p2FoundLen = -1;
    if (dfs2(cpI, epI, spI, 0, d, -1)) {
      const total = len1 + p2FoundLen;
      if (total < best) {
        best = total;
        bestMoves = Array.from(curMoves.slice(0, len1)).concat(Array.from(p2Moves.slice(0, p2FoundLen)));
      }
      return;
    }
  }
}

function dfs1(tw, fl, sl, depth, maxDepth, prevFace) {
  if (++nodes > nodeBudget) throw ABORT;
  const h = phase1Heuristic(tw, fl, sl);
  if (depth + h > maxDepth) return;
  if (h === 0) {
    // In G1. Only count it at the target depth: shorter phase-1 solutions
    // were already tried at their own depth level.
    if (depth === maxDepth) {
      if (p1Tried < p1MaxSolutions) { p1Tried++; tryPhase2(depth); }
      else levelCapHit = true;
    }
    return;
  }
  if (depth === maxDepth) return;
  const twB = tw * 18;
  const flB = fl * 18;
  const slB = sl * 18;
  for (let m = 0; m < 18; m++) {
    if (levelCapHit) return;
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace === f + 3) continue;
    curMoves[depth] = m;
    dfs1(twistMove[twB + m], flipMove[flB + m], sliceMove[slB + m], depth + 1, maxDepth, f);
  }
}

function runPass(h0, p2cap, budget, maxSolutions) {
  nodeBudget = budget;
  nodes = 0;
  p2FirstCap = p2cap;
  p1MaxSolutions = maxSolutions;
  try {
    for (let d1 = h0; d1 <= P1_MAX_DEPTH; d1++) {
      p1Tried = 0;
      levelCapHit = false;
      dfs1(sTw0, sFl0, sSl0, 0, d1, -1);
      if (best !== Infinity && best <= TARGET_STOP) return;
    }
  } catch (e) {
    if (e !== ABORT) throw e;
  }
}

function solveCube(facelets) {
  const cube = parseFacelets(facelets);
  if (!cube) return null;
  if (isSolvedCube(cube)) return [];
  sTw0 = twistEncode(cube.co);
  sFl0 = flipEncode(cube.eo);
  sSl0 = sliceEncodeEp(cube.ep);
  sCp0 = cube.cp;
  sEp0 = cube.ep;
  best = Infinity;
  bestMoves = null;
  const h0 = phase1Heuristic(sTw0, sFl0, sSl0);
  runPass(h0, P2_FIRST_CAP, NODE_BUDGET, P1_MAX_SOLUTIONS);
  if (bestMoves === null) {
    // Safety net: no solution at all within the first caps — retry allowing
    // longer phase-2 completions, with the same node budget.
    runPass(h0, 18, NODE_BUDGET, P1_MAX_SOLUTIONS * 2);
  }
  return bestMoves;
}

// ---------------------------------------------------------------------------
// Main: solve every instance in the input directory.
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  let sol = '';
  try {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const moves = solveCube(facelets);
    if (moves) sol = moves.map((m) => MOVE_NAME[m]).join(' ');
  } catch {
    sol = '';
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), sol + '\n');
}
