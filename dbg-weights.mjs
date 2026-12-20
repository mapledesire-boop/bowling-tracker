/* dbg-weights.mjs — 搜尋最佳約束組合與權重（不依賴 autoalign 內部） */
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

let [la, lb, lc] = edges.left.line, [ra, rb, rc] = edges.right.line;
if (la < 0) { la = -la; lb = -lb; lc = -lc; }
if (ra < 0) { ra = -ra; rb = -rb; rc = -rc; }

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
const xOfBoard = (bd) => ((39.5 - bd) / 39) * LANE_W;

function toI2W(Hw) {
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
function arrowBoardErr(H8) {
  const boards = [35, 30, 25, 20, 15, 10, 5];
  let worst = 0;
  for (let i = 0; i < arrowPts.length; i++) {
    const p = arrowPts[i];
    const d = H8[6] * p.u + H8[7] * p.v + 1;
    const x = (H8[0] * p.u + H8[1] * p.v + H8[2]) / d;
    const bd = 40 - (x / LANE_W) * 39;
    worst = Math.max(worst, Math.abs(bd - boards[i]));
  }
  return worst;
}

/* 約束組合 */
function build(cfg, ay, vo) {
  const rows = [];
  if (cfg.wEdge > 0) {
    addLineX(rows, 0, la, lb, lc, PIN_Y, cfg.wEdge);
    addLineX(rows, LANE_W, ra, rb, rc, PIN_Y, cfg.wEdge);
  }
  if (cfg.wPinEnds > 0 && pin.pinEnds) {
    addPt(rows, xOfBoard(39), PIN_Y, pin.pinEnds.left, pin.pinEnds.cy, cfg.wPinEnds);
    addPt(rows, xOfBoard(1), PIN_Y, pin.pinEnds.right, pin.pinEnds.cy, cfg.wPinEnds);
  }
  if (cfg.wPinCtr > 0) addPt(rows, LANE_W / 2, PIN_Y, pin.cx, pin.cy, cfg.wPinCtr);
  if (cfg.wArrow > 0) {
    const boards = [35, 30, 25, 20, 15, 10, 5];
    for (let i = 0; i < arrowPts.length; i++) {
      const bd = boards[i];
      addPt(rows, xOfBoard(bd), ay + vo * (1 - Math.abs(bd - 20) / 15), arrowPts[i].u, arrowPts[i].v, cfg.wArrow);
    }
  }
  const Hw = qr(rows, 8);
  return Hw && toI2W(Hw);
}

const configs = [];
for (const wEdge of [0.5, 1, 1.5, 2]) {
  for (const wPinEnds of [0.5, 1, 1.5, 2, 3]) {
    for (const wPinCtr of [0, 0.5, 1]) {
      for (const wArrow of [8, 12, 16, 24, 40]) {
        if (wEdge + wPinEnds + wPinCtr === 0) continue;
        configs.push({ wEdge, wPinEnds, wPinCtr, wArrow });
      }
    }
  }
}
console.log('搜尋', configs.length, '組權重 × arrowY/vOff 網格…');
let best = null;
for (const cfg of configs) {
  let bb = null;
  for (let ay = 160; ay <= 200; ay += 1) {
    for (let vo = 4; vo <= 20; vo += 1) {
      const H8 = build(cfg, ay, vo);
      if (!H8) continue;
      const e = evalH8(H8);
      if (!bb || (e.err + e.worst) < (bb.e.err + bb.e.worst)) bb = { ay, vo, e };
    }
  }
  if (!bb) continue;
  const H8 = build(cfg, bb.ay, bb.vo);
  const be = arrowBoardErr(H8);
  const score = bb.e.err * 3 + bb.e.worst + be * 3;
  if (!best || score < best.score) best = { cfg, ...bb, be, score };
}
console.log('\n最佳組合:');
console.log('  權重', JSON.stringify(best.cfg));
console.log('  arrowY', best.ay, '(真值 180)  vOff', best.vo, '(真值 12)');
console.log('  重建 err', best.e.err.toFixed(3), 'worst', best.e.worst.toFixed(3));
console.log('  箭頭板位最大誤差', best.be.toFixed(3), '板');
console.log('  綜合 score', best.score.toFixed(3));

console.log('\n前 8 名:');
const ranked = [];
for (const cfg of configs) {
  let bb = null;
  for (let ay = 160; ay <= 200; ay += 1) for (let vo = 4; vo <= 20; vo += 1) {
    const H8 = build(cfg, ay, vo); if (!H8) continue;
    const e = evalH8(H8); if (!bb || (e.err+e.worst) < (bb.e.err+bb.e.worst)) bb = { ay, vo, e };
  }
  if (!bb) continue;
  const H8 = build(cfg, bb.ay, bb.vo);
  const be = arrowBoardErr(H8);
  ranked.push({ cfg, ay: bb.ay, vo: bb.vo, e: bb.e, be, score: bb.e.err*3 + bb.e.worst + be*3 });
}
ranked.sort((a, b) => a.score - b.score);
for (const r of ranked.slice(0, 8)) {
  console.log('  ', JSON.stringify(r.cfg), 'ay=' + r.ay, 'vo=' + r.vo,
    'err=' + r.e.err.toFixed(2), 'worst=' + r.e.worst.toFixed(2), 'board=' + r.be.toFixed(2));
}
