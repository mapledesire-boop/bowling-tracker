/* dbg-parity.mjs — 逐字比對引擎與獨立腳本在同一輸入下的解 */
import * as A from './autoalign.js';
import { LANE_W, ARROW_Y, PIN_Y, W, H, VOFF, proj, synthesize } from './synth.mjs';

const gray = synthesize({});
const edges = A.detectLaneEdges(gray, W, H, {});
const pin = A.detectPinRow(gray, W, H, {});
const arr = A.detectArrowBlobs(gray, W, H, {
  threshold: 10, areaMin: 3, areaMax: Math.floor(W * H * 0.004), minCount: 4,
  maxW: W * 0.08, maxH: H * 0.08,
  laneX0: Math.floor(edges.left.mean[0] - 6), laneX1: Math.ceil(edges.right.mean[0] + 6),
});
const arrowPts = arr.points.slice().sort((a, b) => a.u - b.u);
console.log('箭頭偵測:', arrowPts.map(p => `(${p.u.toFixed(1)},${p.v.toFixed(1)})`).join(' '));
console.log('pinEnds:', JSON.stringify(pin.pinEnds), 'cx', pin.cx.toFixed(1), 'cy', pin.cy.toFixed(1));

let [la, lb, lc] = edges.left.line, [ra, rb, rc] = edges.right.line;
if (la < 0) { la = -la; lb = -lb; lc = -lc; }
if (ra < 0) { ra = -ra; rb = -rb; rc = -rc; }
const xOfBoard = (bd) => ((39.5 - bd) / 39) * LANE_W;

function qr(rows, n = 8) {
  const R = rows.map(r => r[0].slice()), y = rows.map(r => r[1]);
  const m = rows.length;
  for (let k = 0; k < n; k++) {
    let nrm = 0; for (let r = k; r < m; r++) nrm += R[r][k] * R[r][k]; nrm = Math.sqrt(nrm);
    if (nrm < 1e-13) continue;
    const alpha = R[k][k] > 0 ? -nrm : nrm;
    const v = new Array(m - k).fill(0);
    for (let r = k; r < m; r++) v[r - k] = R[r][k];
    v[0] -= alpha;
    let vn = 0; for (const t of v) vn += t * t; vn = Math.sqrt(vn);
    if (vn < 1e-13) continue;
    for (let r = 0; r < v.length; r++) v[r] /= vn;
    for (let c = k; c < n; c++) { let dot = 0; for (let r = k; r < m; r++) dot += v[r - k] * R[r][c]; const f = 2 * dot; for (let r = k; r < m; r++) R[r][c] -= f * v[r - k]; }
    { let dot = 0; for (let r = k; r < m; r++) dot += v[r - k] * y[r]; const f = 2 * dot; for (let r = k; r < m; r++) y[r] -= f * v[r - k]; }
  }
  if (m < n) return null;
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { let sum = y[i]; for (let j = i + 1; j < n; j++) sum -= R[i][j] * x[j]; x[i] = Math.abs(R[i][i]) < 1e-14 ? 0 : sum / R[i][i]; }
  return x;
}
const addPt = (rows, x, y, u, v, w = 1) => {
  rows.push([[x * w, y * w, w, 0, 0, 0, -u * x * w, -u * y * w], u * w]);
  rows.push([[0, 0, 0, x * w, y * w, w, -v * x * w, -v * y * w], v * w]);
};
const addLineX = (rows, X, a, b, c, Yref, w = 1) => {
  for (const y of [0, Yref]) rows.push([[X * a, y * a, a, X * b, y * b, b, X * c, y * c].map(v => v * w), -c * w]);
};
const W_EDGE = 1, W_PIN_ENDS = 1, W_PIN_CTR = 0, W_ARROW = 12;

function build(ay, vo) {
  const rows = [];
  addLineX(rows, 0, la, lb, lc, PIN_Y, W_EDGE);
  addLineX(rows, LANE_W, ra, rb, rc, PIN_Y, W_EDGE);
  if (pin.pinEnds) {
    addPt(rows, xOfBoard(39), PIN_Y, pin.pinEnds.left, pin.pinEnds.cy, W_PIN_ENDS);
    addPt(rows, xOfBoard(1), PIN_Y, pin.pinEnds.right, pin.pinEnds.cy, W_PIN_ENDS);
  }
  if (W_PIN_CTR > 0) addPt(rows, LANE_W / 2, PIN_Y, pin.cx, pin.cy, W_PIN_CTR);
  const boards = [35, 30, 25, 20, 15, 10, 5];
  for (let i = 0; i < arrowPts.length; i++) {
    const bd = boards[i];
    addPt(rows, xOfBoard(bd), ay + vo * (1 - Math.abs(bd - 20) / 15), arrowPts[i].u, arrowPts[i].v, W_ARROW);
  }
  const Hw = qr(rows, 8);
  if (!Hw) return null;
  const M = A.invert3x3([...Hw, 1]);
  if (!M) return null;
  return [M[0] / M[8], M[1] / M[8], M[2] / M[8], M[3] / M[8], M[4] / M[8], M[5] / M[8], M[6] / M[8], M[7] / M[8]];
}
function evalH8(H8) {
  const pts = [];
  for (let b = 1; b < 39; b += 4) { const x = b * (LANE_W / 39); for (const y of [20, 90, 180, 300, 500, 700]) pts.push([x, y]); }
  let e = 0, worst = 0;
  for (const [x, y] of pts) {
    const p = proj(x, y);
    const den = H8[6] * p[0] + H8[7] * p[1] + 1;
    const q = [(H8[0] * p[0] + H8[1] * p[1] + H8[2]) / den, (H8[3] * p[0] + H8[4] * p[1] + H8[5]) / den];
    const d = Math.hypot(q[0] - x, q[1] - y); e += d; worst = Math.max(worst, d);
  }
  return { err: e / pts.length, worst };
}

/* 找出獨立腳本的最佳 ay/vo */
let bb = null;
for (let ay = 160; ay <= 200; ay += 2) for (let vo = 4; vo <= 20; vo += 2) {
  const H8 = build(ay, vo); if (!H8) continue;
  const e = evalH8(H8);
  if (!bb || e.worst < bb.e.worst) bb = { ay, vo, e };
}
console.log('\n獨立腳本最佳 ay', bb.ay, 'vo', bb.vo, 'err', bb.e.err.toFixed(3), 'worst', bb.e.worst.toFixed(3));

/* 引擎的解 */
const r = A.autoAlign(gray, W, H, { laneWidthIn: LANE_W, arrowDistanceIn: ARROW_Y, pinDistanceIn: PIN_Y });
console.log('引擎解 arrowY', r.arrowDistanceIn, 'vOff', r.arrowVOffset, 'rev', r.boardReversed);
const ee = evalH8(r.H);
console.log('引擎解 err', ee.err.toFixed(3), 'worst', ee.worst.toFixed(3));

/* 用引擎解的參數獨立重建，確認是「參數」還是「程式」差異 */
const H8b = build(r.arrowDistanceIn, r.arrowVOffset);
if (H8b) {
  const e2 = evalH8(H8b);
  console.log('用引擎參數獨立重建 err', e2.err.toFixed(3), 'worst', e2.worst.toFixed(3));
}

/* 用引擎的 rev（鏡像板序）重建 */
const boardsRev = [5, 10, 15, 20, 25, 30, 35];
function buildRev(ay, vo) {
  const rows = [];
  addLineX(rows, 0, la, lb, lc, PIN_Y, W_EDGE);
  addLineX(rows, LANE_W, ra, rb, rc, PIN_Y, W_EDGE);
  if (pin.pinEnds) {
    addPt(rows, xOfBoard(39), PIN_Y, pin.pinEnds.left, pin.pinEnds.cy, W_PIN_ENDS);
    addPt(rows, xOfBoard(1), PIN_Y, pin.pinEnds.right, pin.pinEnds.cy, W_PIN_ENDS);
  }
  for (let i = 0; i < arrowPts.length; i++) {
    const bd = boardsRev[i];
    addPt(rows, xOfBoard(bd), ay + vo * (1 - Math.abs(bd - 20) / 15), arrowPts[i].u, arrowPts[i].v, W_ARROW);
  }
  const Hw = qr(rows, 8);
  const M = Hw && A.invert3x3([...Hw, 1]);
  if (!M) return null;
  return [M[0] / M[8], M[1] / M[8], M[2] / M[8], M[3] / M[8], M[4] / M[8], M[5] / M[8], M[6] / M[8], M[7] / M[8]];
}
const H8r = buildRev(r.arrowDistanceIn, r.arrowVOffset);
if (H8r) {
  const e3 = evalH8(H8r);
  console.log('用引擎參數 + rev 板序重建 err', e3.err.toFixed(3), 'worst', e3.worst.toFixed(3));
}

console.log('\n=== 求解器 parity ===');
{
  // 用引擎的 makeSolver + 與除錯腳本完全相同的方程
  const sv = A.makeSolver();
  addLineX(sv.A, 0, la, lb, lc, PIN_Y, W_EDGE);
  addLineX(sv.A, LANE_W, ra, rb, rc, PIN_Y, W_EDGE);
  if (pin.pinEnds) {
    addPt(sv.A, xOfBoard(39), PIN_Y, pin.pinEnds.left, pin.pinEnds.cy, W_PIN_ENDS);
    addPt(sv.A, xOfBoard(1), PIN_Y, pin.pinEnds.right, pin.pinEnds.cy, W_PIN_ENDS);
  }
  const boards = [35, 30, 25, 20, 15, 10, 5];
  for (let i = 0; i < arrowPts.length; i++) {
    const bd = boards[i];
    addPt(sv.A, xOfBoard(bd), 180 + 12 * (1 - Math.abs(bd - 20) / 15), arrowPts[i].u, arrowPts[i].v, W_ARROW);
  }
  const HwEngine = sv.solve(1e-5);
  const rows2 = [];
  addLineX(rows2, 0, la, lb, lc, PIN_Y, W_EDGE);
  addLineX(rows2, LANE_W, ra, rb, rc, PIN_Y, W_EDGE);
  if (pin.pinEnds) {
    addPt(rows2, xOfBoard(39), PIN_Y, pin.pinEnds.left, pin.pinEnds.cy, W_PIN_ENDS);
    addPt(rows2, xOfBoard(1), PIN_Y, pin.pinEnds.right, pin.pinEnds.cy, W_PIN_ENDS);
  }
  for (let i = 0; i < arrowPts.length; i++) {
    const bd = boards[i];
    addPt(rows2, xOfBoard(bd), 180 + 12 * (1 - Math.abs(bd - 20) / 15), arrowPts[i].u, arrowPts[i].v, W_ARROW);
  }
  const HwScript = qr(rows2, 8);
  console.log('引擎 Hw :', HwEngine ? HwEngine.map(v=>v.toExponential(4)).join(', ') : 'null');
  console.log('腳本 Hw :', HwScript ? HwScript.map(v=>v.toExponential(4)).join(', ') : 'null');
  if (HwEngine && HwScript) {
    let md=0; for(let i=0;i<8;i++) md=Math.max(md, Math.abs(HwEngine[i]-HwScript[i])/Math.max(1e-12,Math.abs(HwScript[i])));
    console.log('最大相對差', md.toExponential(3));
  }
}
