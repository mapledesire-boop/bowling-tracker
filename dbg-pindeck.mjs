/* dbg-pindeck.mjs — 驗證「邊界線 + 瓶列兩端」是否足以唯一決定 H */
import * as A from './autoalign.js';
import { LANE_W, ARROW_Y, PIN_Y, W, H, VOFF, proj, synthesize } from './synth.mjs';

const gray = synthesize({});
const edges = A.detectLaneEdges(gray, W, H, {});
const pin = A.detectPinRow(gray, W, H, {});
console.log('偵測 edges: left res', edges.left.residual.toFixed(2), 'right res', edges.right.residual.toFixed(2));
console.log('偵測 pins: cx', pin.cx.toFixed(1), 'cy', pin.cy.toFixed(1), 'span', pin.span, 'groups', pin.groups);

/* --- QR 最小平乘 --- */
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
/* world→image 形式的方程：u*(h6 x + h7 y + 1) = h0 x + h1 y + h2 */
const addPt = (rows, x, y, u, v, w = 1) => {
  rows.push([[x * w, y * w, w, 0, 0, 0, -u * x * w, -u * y * w], u * w]);
  rows.push([[0, 0, 0, x * w, y * w, w, -v * x * w, -v * y * w], v * w]);
};
const addLineX = (rows, X, a, b, c, Yref, w = 1) => {
  for (const y of [0, Yref]) rows.push([[X * a, y * a, a, X * b, y * b, b, X * c, y * c].map(v => v * w), -c * w]);
};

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
function toImageToWorld(Hw) {
  const M = A.invert3x3([...Hw, 1]);
  if (!M) return null;
  return [M[0] / M[8], M[1] / M[8], M[2] / M[8], M[3] / M[8], M[4] / M[8], M[5] / M[8], M[6] / M[8], M[7] / M[8]];
}

let [la, lb, lc] = edges.left.line, [ra, rb, rc] = edges.right.line;
if (la < 0) { la = -la; lb = -lb; lc = -lc; }
if (ra < 0) { ra = -ra; rb = -rb; rc = -rc; }

const pinL = [pin.cx - pin.span / 2, pin.cy], pinR = [pin.cx + pin.span / 2, pin.cy];
console.log('瓶列兩端偵測', pinL.map(v => v.toFixed(1)), pinR.map(v => v.toFixed(1)), '| 真值 [278,40] [362,40]');

const arr = A.detectArrowBlobs(gray, W, H, {
  threshold: 10, areaMin: 3, areaMax: Math.floor(W * H * 0.004), minCount: 4,
  maxW: W * 0.08, maxH: H * 0.08, laneX0: 173, laneX1: 476,
});
const arrowPts = arr.points.slice().sort((a, b) => a.u - b.u);

function build(useEdges, usePinEnds, useArrows, ay = ARROW_Y, vo = VOFF, pinX = [1.064, 40.436], pinW = 3) {
  const rows = [];
  if (useEdges) {
    addLineX(rows, 0, la, lb, lc, PIN_Y, 1);
    addLineX(rows, LANE_W, ra, rb, rc, PIN_Y, 1);
  }
  if (usePinEnds) {
    addPt(rows, pinX[0], PIN_Y, pinL[0], pinL[1], pinW);
    addPt(rows, pinX[1], PIN_Y, pinR[0], pinR[1], pinW);
  }
  if (useArrows) {
    const boards = [35, 30, 25, 20, 15, 10, 5];
    for (let i = 0; i < arrowPts.length; i++) {
      const bd = boards[i];
      const cx = (40 - bd) / 39 * LANE_W, cy = ay + vo * (1 - Math.abs(bd - 20) / 15);
      addPt(rows, cx, cy, arrowPts[i].u, arrowPts[i].v, 3);
    }
  }
  const Hw = qr(rows, 8);
  return Hw && toImageToWorld(Hw);
}
function rep(label, H8) {
  if (!H8) { console.log(label.padEnd(38), 'null'); return; }
  const e = evalH8(H8);
  console.log(label.padEnd(38), 'err', e.err.toFixed(3), 'worst', e.worst.toFixed(3));
}

rep('邊界線 only', build(1, 0, 0));
rep('瓶列兩端 only', build(0, 1, 0));
rep('箭頭 only', build(0, 0, 1));
rep('邊界線 + 瓶列兩端', build(1, 1, 0));
rep('邊界線 + 箭頭', build(1, 0, 1));
rep('瓶列兩端 + 箭頭', build(0, 1, 1));
rep('全部', build(1, 1, 1));
// 不同 pinX 假設
for (const [nm, px, pw] of [
  ['pinX=板1/39 (1.06,40.44) w3', [1.064, 40.436], 3],
  ['pinX=外側瓶(2.75,38.75) w3', [2.75, 38.75], 3],
  ['pinX=外側瓶(2.75,38.75) w6', [2.75, 38.75], 6],
  ['pinX=瓶列中心(20.75) 單點', null, 6],
]) {
  if (!px) {
    const rows=[];
    addLineX(rows,0,la,lb,lc,PIN_Y,1); addLineX(rows,LANE_W,ra,rb,rc,PIN_Y,1);
    addPt(rows,20.75,PIN_Y,pin.cx,pin.cy,6);
    const boards=[35,30,25,20,15,10,5];
    for(let i=0;i<arrowPts.length;i++){const bd=boards[i];const cx=(40-bd)/39*LANE_W,cy=ARROW_Y+VOFF*(1-Math.abs(bd-20)/15);
      addPt(rows,cx,cy,arrowPts[i].u,arrowPts[i].v,3);}
    const Hw=qr(rows,8); const H8=Hw&&toImageToWorld(Hw); rep(nm,H8); continue;
  }
  rep(nm, build(1, 1, 1, ARROW_Y, VOFF, px, pw));
}

/* 由「邊界線+瓶列兩端」反推箭頭深度，檢查是否接近真值 180 / vOff 12 */
const Hbase = build(1, 1, 0);
if (Hbase) {
  console.log('\n由 邊界線+瓶列兩端 反推箭頭:');
  for (const p of arrowPts) {
    const d = Hbase[6] * p.u + Hbase[7] * p.v + 1;
    const x = (Hbase[0] * p.u + Hbase[1] * p.v + Hbase[2]) / d;
    const y = (Hbase[3] * p.u + Hbase[4] * p.v + Hbase[5]) / d;
    console.log('  x=' + x.toFixed(2), 'y=' + y.toFixed(2), 'board=' + (40 - (x / LANE_W) * 39).toFixed(1));
  }
}

console.log('\n=== 掃描 arrowY / vOff（只用邊界線 + 箭頭）===');
let bestR=null;
for (let ay=140; ay<=220; ay+=2) {
  for (let vo=0; vo<=24; vo+=2) {
    const H8 = build(1,0,1,ay,vo);
    if (!H8) continue;
    const e = evalH8(H8);
    if (!bestR || e.err < bestR.e.err) bestR = {ay,vo,e};
  }
}
console.log('最佳 arrowY', bestR.ay, 'vOff', bestR.vo, 'err', bestR.e.err.toFixed(3), 'worst', bestR.e.worst.toFixed(3));
console.log('真值 arrowY=180 vOff=12');
const Ht = build(1,0,1,180,12);
console.log('真值參數 err', evalH8(Ht).err.toFixed(3), 'worst', evalH8(Ht).worst.toFixed(3));

console.log('\n=== 殘差分布（最佳參數 182/12）===');
const Hb = build(1,0,1,182,12);
const groups={};
for(let b=1;b<39;b+=4){const x=b*(LANE_W/39);
 for(const y of [20,90,180,300,500,700]){
  const p=proj(x,y); const d=Hb[6]*p[0]+Hb[7]*p[1]+1;
  const q=[(Hb[0]*p[0]+Hb[1]*p[1]+Hb[2])/d,(Hb[3]*p[0]+Hb[4]*p[1]+Hb[5])/d];
  const dx=q[0]-x, dy=q[1]-y;
  (groups[y]=groups[y]||[]).push({dx,dy,e:Math.hypot(dx,dy)});
 }}
for(const y of Object.keys(groups).map(Number).sort((a,b)=>a-b)){
  const g=groups[y];
  const avgdx=g.reduce((a,b)=>a+b.dx,0)/g.length, avgdy=g.reduce((a,b)=>a+b.dy,0)/g.length;
  const avge=g.reduce((a,b)=>a+b.e,0)/g.length;
  console.log('y='+String(y).padStart(3), 'avg dx='+avgdx.toFixed(2).padStart(7), 'avg dy='+avgdy.toFixed(2).padStart(7), 'avg e='+avge.toFixed(2));
}

console.log('\n=== 測試 1 號瓶錨點 ===');
// 1 號瓶：world (21.28, 720)，影像上 v 最小且孤立
const pin1 = proj(21.28, PIN_Y);
console.log('真值 1 號瓶影像', pin1.map(v=>v.toFixed(2)));
// 偵測：所有群中 v 最小（最遠）的
const det = A.detectPinRow(gray,W,H,{});
console.log('偵測 pin cy(最遠)', det.cy.toFixed(1), 'cx', det.cx.toFixed(1), 'headPin', JSON.stringify(det.headPin));
// 用 (21.28,720) ↔ (det.cx, det.cy)
{
  const rows=[];
  addLineX(rows,0,la,lb,lc,PIN_Y,1); addLineX(rows,LANE_W,ra,rb,rc,PIN_Y,1);
  addPt(rows,21.28,PIN_Y,det.cx,det.cy,6);
  const boards=[35,30,25,20,15,10,5];
  for(let i=0;i<arrowPts.length;i++){const bd=boards[i];const cx=(40-bd)/39*LANE_W,cy=ARROW_Y+VOFF*(1-Math.abs(bd-20)/15);
    addPt(rows,cx,cy,arrowPts[i].u,arrowPts[i].v,3);}
  const Hw=qr(rows,8); const H8=Hw&&toImageToWorld(Hw);
  rep('邊界線+箭頭+1號瓶錨點(21.28,720)', H8);
}
// 最佳 arrowY 掃描（加入 1 號瓶錨點）
let bb=null;
for(let ay=150;ay<=210;ay+=1) for(let vo=4;vo<=20;vo+=1){
  const rows=[];
  addLineX(rows,0,la,lb,lc,PIN_Y,1); addLineX(rows,LANE_W,ra,rb,rc,PIN_Y,1);
  addPt(rows,21.28,PIN_Y,det.cx,det.cy,6);
  const boards=[35,30,25,20,15,10,5];
  for(let i=0;i<arrowPts.length;i++){const bd=boards[i];const cx=(40-bd)/39*LANE_W,cy=ay+vo*(1-Math.abs(bd-20)/15);
    addPt(rows,cx,cy,arrowPts[i].u,arrowPts[i].v,3);}
  const Hw=qr(rows,8); const H8=Hw&&toImageToWorld(Hw);
  if(!H8) continue; const e=evalH8(H8);
  if(!bb||e.err<bb.e.err) bb={ay,vo,e};
}
console.log('最佳 arrowY',bb.ay,'vOff',bb.vo,'err',bb.e.err.toFixed(3),'worst',bb.e.worst.toFixed(3));

console.log('\n=== 約束組合 × 參數網格搜尋 ===');
function combo(useEdges,usePinEnds,useArrows,usePinCtr,ay,vo,pinX=[1.064,40.436]){
  const rows=[];
  if(useEdges){ addLineX(rows,0,la,lb,lc,PIN_Y,1); addLineX(rows,LANE_W,ra,rb,rc,PIN_Y,1); }
  if(usePinEnds){ addPt(rows,pinX[0],PIN_Y,pinL[0],pinL[1],6); addPt(rows,pinX[1],PIN_Y,pinR[0],pinR[1],6); }
  if(usePinCtr){ addPt(rows,20.75,PIN_Y,det.cx,det.cy,6); }
  if(useArrows){ const boards=[35,30,25,20,15,10,5];
    for(let i=0;i<arrowPts.length;i++){const bd=boards[i];const cx=(40-bd)/39*LANE_W,cy=ay+vo*(1-Math.abs(bd-20)/15);
      addPt(rows,cx,cy,arrowPts[i].u,arrowPts[i].v,3);} }
  const Hw=qr(rows,8); return Hw&&toImageToWorld(Hw);
}
const combos=[
  ['邊界+箭頭',1,0,1,0],
  ['邊界+瓶列端+箭頭',1,1,1,0],
  ['邊界+瓶列中心+箭頭',1,0,1,1],
  ['邊界+瓶列端+中心+箭頭',1,1,1,1],
  ['瓶列端+中心+箭頭',0,1,1,1],
  ['瓶列端+箭頭',0,1,1,0],
];
for(const [nm,ue,upe,ua,upc] of combos){
  let bb=null;
  for(let ay=150;ay<=215;ay+=1) for(let vo=2;vo<=22;vo+=1){
    const H8=combo(ue,upe,ua,upc,ay,vo); if(!H8) continue;
    const e=evalH8(H8);
    if(!bb||e.err<bb.e.err) bb={ay,vo,e};
  }
  if(bb) console.log(nm.padEnd(26),'ay='+bb.ay,'vo='+bb.vo,'err='+bb.e.err.toFixed(3),'worst='+bb.e.worst.toFixed(3));
}
