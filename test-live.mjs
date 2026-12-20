/* test-live.mjs — 即時分析模組的測試
 *
 * 重點驗證：
 *  1. 背景建立 → 偵測 → 追蹤的完整流程
 *  2. 對稱指孔的分支連續性：鎖定分支後不會跳到歧義解
 *  3. 即時轉速接近真值
 *  4. 軌跡曲線的座標換算正確
 *
 * 使用與批次 e2e **完全相同**的真實 fixture（make-testvideo.py 的 PNG），
 * 避免兩套測試資料不一致造成誤導。
 */
import * as E from './engine.js';
import { LiveAnalyzer, estimateRotationLive, drawLiveLane, drawScoreboardLane } from './live.js';
import { decodePNG } from './png-decode.mjs';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

let pass = 0, fail = 0;
const ok = (cond, msg) => {
  if (cond) { pass++; console.log('  ✅ ' + msg); }
  else { fail++; console.log('  ❌ ' + msg); }
};

const W = 480, H = 360, FRAMES = 90, FPS = 30;
const SRC_W = 640;

if (!fs.existsSync('frames/f0000.png')) {
  console.log('產生測試影格…');
  await new Promise((res, rej) => {
    const p = spawn('python3', ['make-testvideo.py'], { stdio: 'ignore' });
    p.on('close', c => c === 0 ? res() : rej(new Error('make-testvideo.py failed')));
  });
}

function downscale(gray, sw, sh, dw, dh) {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, Math.floor(y * sh / dh));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, Math.floor(x * sw / dw));
      out[y * dw + x] = gray[sy * sw + sx];
    }
  }
  return out;
}

const base = [];
for (let i = 0; i < FRAMES; i++) {
  const f = `frames/f${String(i).padStart(4, '0')}.png`;
  const { width, height, gray } = decodePNG(fs.readFileSync(f));
  base.push(downscale(gray, width, height, W, H));
}

/* 在球心周圍疊加額外的指孔，用來控制對稱性 */
function overlayHoles(src, bx, by, ang, holePat, holeR) {
  const g = Float32Array.from(src);
  for (const [hx, hy] of holePat) {
    const rx = hx * Math.cos(ang) - hy * Math.sin(ang);
    const ry = hx * Math.sin(ang) + hy * Math.cos(ang);
    const hx2 = bx + rx, hy2 = by + ry;
    for (let y = Math.floor(hy2 - holeR - 1); y <= Math.ceil(hy2 + holeR + 1); y++) {
      for (let x = Math.floor(hx2 - holeR - 1); x <= Math.ceil(hx2 + holeR + 1); x++) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        if (Math.hypot(x - hx2, y - hy2) <= holeR) g[y * W + x] = 8;
      }
    }
  }
  return g;
}

const SCALE = W / SRC_W;
/* 正三角形（120° 對稱）與打破對稱的版本 */
const symHoles = [[-5, -3], [5, -4], [0, 5]];
const asymHoles = [[-5, -3], [5, -4], [0, 8]];

function buildFrames(holePat) {
  const out = [];
  for (let f = 0; f < FRAMES; f++) {
    const bx = (90 + f * 7) * SCALE;
    const by = (200 + f * 1.9) * SCALE;
    out.push(overlayHoles(base[f], bx, by, f * 12 * Math.PI / 180, holePat, 1.9));
  }
  return out;
}

const homography = () => E.solveHomography(
  [[0, 0], [W, 0], [W, H], [0, H]],
  [[0, 0], [41.5, 0], [41.5, 288], [0, 288]],
);

/* ---------------------------------------------------------
 * 測試 1：完整流程
 * --------------------------------------------------------- */
console.log('\n=== 測試 1：背景 → 偵測 → 追蹤 → 即時數值 ===');
{
  const src = buildFrames(asymHoles);
  const an = new LiveAnalyzer({ width: W, height: H, armFrames: 24 });
  an.arm();
  an.H = homography();

  let armed = false, lastOut = null;
  for (let f = 0; f < FRAMES; f++) {
    const out = an.push(src[f], f / FPS, E);
    lastOut = out;
    if (out.phase === 'running') armed = true;
  }
  ok(armed, '背景建立完成後進入 running 階段');
  ok(an.track.length >= 40, `偵測到球 ${an.track.length} 次`);
  ok(an.laneTrack.length === an.track.length, `球道座標 ${an.laneTrack.length} 組`);
  ok(lastOut.speedMph != null && lastOut.speedMph > 0, `即時球速 ${lastOut.speedMph?.toFixed(2)} mph`);
  ok(lastOut.revRate != null && lastOut.revRate > 0, `即時轉速 ${lastOut.revRate?.toFixed(0)} rpm`);
  const path = an.laneTrack;
  const moved = Math.hypot(path[path.length - 1].x - path[0].x, path[path.length - 1].y - path[0].y);
  ok(moved > 30, `軌跡長度 ${moved.toFixed(0)} inch`);
}

/* ---------------------------------------------------------
 * 測試 2：對稱指孔（120° 歧義）不會跳轉
 * --------------------------------------------------------- */
console.log('\n=== 測試 2：對稱指孔（120° 歧義）不會跳轉 ===');
{
  const src = buildFrames(symHoles);
  const an = new LiveAnalyzer({ width: W, height: H, armFrames: 24 });
  an.arm();
  an.H = homography();

  const deltas = [];
  for (let f = 0; f < FRAMES; f++) {
    const out = an.push(src[f], f / FPS, E);
    if (out.revDelta != null) deltas.push(out.revDelta);
  }
  const jumps = deltas.filter((d, i) => i > 0 && Math.abs(d - deltas[i - 1]) > 50).length;
  const avg = deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : 0;
  ok(jumps === 0, `沒有跳轉（>50°）— 實際 ${jumps} 次`);
  ok(avg > 6 && avg < 20, `平均每幀角度 ${avg.toFixed(2)}°（真值 12°）`);
  ok(an.revSamples.length >= 3, `累積旋轉 ${an.revSamples.length} 組`);

  const fin = an.finalize(E);
  if (fin) ok(fin.revRate > 30 && fin.revRate < 90, `最終轉速 ${fin.revRate} rpm（真值 60）`);
}

/* ---------------------------------------------------------
 * 測試 3：不對稱指孔
 * --------------------------------------------------------- */
console.log('\n=== 測試 3：不對稱指孔 ===');
{
  const src = buildFrames(asymHoles);
  const an = new LiveAnalyzer({ width: W, height: H, armFrames: 24 });
  an.arm();
  an.H = homography();

  const deltas = [];
  for (let f = 0; f < FRAMES; f++) {
    const out = an.push(src[f], f / FPS, E);
    if (out.revDelta != null) deltas.push(out.revDelta);
  }
  const avg = deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : 0;
  ok(avg > 6 && avg < 20, `平均每幀角度 ${avg.toFixed(2)}°（真值 12°）`);
  const fin = an.finalize(E);
  if (fin) ok(fin.revRate > 40 && fin.revRate < 80, `最終轉速 ${fin.revRate} rpm（真值 60）`);
}

/* ---------------------------------------------------------
 * 測試 4：重複幀去重（模擬 rAF 60fps vs 相機 30fps）
 * --------------------------------------------------------- */
console.log('\n=== 測試 4：重複幀去重 ===');
{
  const src = buildFrames(asymHoles);
  const an = new LiveAnalyzer({ width: W, height: H, armFrames: 24 });
  an.arm();
  an.H = homography();

  /* 模擬瀏覽器：requestAnimationFrame 以 60fps 執行，
     但影片只有 30fps → 每 2 個呼叫其實是同一張畫面。 */
  const deltas = [];
  for (let f = 0; f < FRAMES; f++) {
    const t = f / FPS;
    /* 同一幀送兩次（第二次的時間戳也相同） */
    for (let rep = 0; rep < 2; rep++) {
      const out = an.push(src[f], t, E);
      if (out && out.revDelta != null) deltas.push(out.revDelta);
    }
  }
  const avg = deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : 0;
  ok(deltas.length <= FRAMES, `重複幀被跳過（樣本 ${deltas.length} / ${FRAMES}）`);
  ok(avg > 6 && avg < 20, `平均每幀角度 ${avg.toFixed(2)}°（真值 12°，不應被重複幀拉低）`);

  const fin = an.finalize(E);
  if (fin) ok(fin.revRate > 40 && fin.revRate < 80, `最終轉速 ${fin.revRate} rpm（真值 60）`);
}

/* ---------------------------------------------------------
 * 測試 5：繪圖不拋錯
 * --------------------------------------------------------- */
console.log('\n=== 測試 5：軌跡繪圖 ===');
{
  const ctx = {
    canvas: { width: 380, height: 460 },
    clearRect() {}, fillRect() {}, strokeRect() {},
    beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {},
    setLineDash() {}, fillText() {},
  };
  const path = [{ x: 20, y: 0 }, { x: 21, y: 40 }, { x: 22, y: 80 }, { x: 20, y: 120 }];
  try {
    drawLiveLane(ctx, path, { laneWidthIn: 41.5, arrowDistanceIn: 180 });
    ok(true, 'drawLiveLane 正常執行');
  } catch (e) {
    ok(false, 'drawLiveLane 拋錯：' + e.message);
  }
  try {
    drawLiveLane(ctx, [], {});
    ok(true, '空軌跡不會拋錯');
  } catch (e) {
    ok(false, '空軌跡拋錯：' + e.message);
  }
}

/* ---------------------------------------------------------
 * 測試 6：estimateRotationLive 基本行為
 * --------------------------------------------------------- */
console.log('\n=== 測試 6：estimateRotationLive 單元行為 ===');
{
  const S = 24;
  const crop = (ang) => {
    const a = new Float32Array(S * S);
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        const dx = i - 12, dy = j - 12;
        const rx = Math.cos(ang) * dx + Math.sin(ang) * dy;
        const ry = -Math.sin(ang) * dx + Math.cos(ang) * dy;
        if (Math.hypot(rx - 4, ry - 3) < 3) a[j * S + i] = 220;
        if (Math.hypot(rx + 5, ry - 2) < 2.5) a[j * S + i] = 40;
      }
    }
    return { data: a, size: S };
  };
  const r = estimateRotationLive(crop(0), crop(12 * Math.PI / 180), 8, null);
  ok(r != null, '有回傳結果');
  if (r) ok(Math.abs(r.angle - 12) <= 8, `量到 ${r.angle}°（真值 12°）`);
  const r2 = estimateRotationLive(crop(0), crop(12 * Math.PI / 180), 8, 12);
  if (r2) ok(Math.abs(r2.angle - 12) <= 8, `with lastDelta=12 → ${r2.angle}°`);
  ok(estimateRotationLive(crop(0), { data: new Float32Array(100), size: 10 }, 8, null) === null,
    '尺寸不符時回傳 null');
}

console.log('\n=== 測試 7：球面遮罩解決「每幀都判成 0°」的根因 ===');
{
  /* 构造一個「正方形裁切 + 角落有靜止背景」的場景：
     球面在中央、會跟著旋轉；四角是固定的背景。
     沒有遮罩時，0° 因為像素完美對齊而誤差最小 → 量不到旋轉。
     有遮罩時，只比較球面 → 能量到真實旋轉角。 */
  const S = 40;
  const crop = (ang, withCorner) => {
    const a = new Float32Array(S * S);
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        const dx = i - 19.5, dy = j - 19.5;
        const rx = Math.cos(ang) * dx + Math.sin(ang) * dy;
        const ry = -Math.sin(ang) * dx + Math.cos(ang) * dy;
        /* 指孔（會跟著轉） */
        if (Math.hypot(rx - 6, ry - 5) < 4) a[j * S + i] = 220;
        if (Math.hypot(rx + 7, ry - 3) < 3.5) a[j * S + i] = 40;
        /* 角落的靜止背景 */
        if (withCorner && Math.abs(dx) > 14 && Math.abs(dy) > 14) a[j * S + i] = 90;
      }
    }
    return { data: a, size: S };
  };

  const truth = 12 * Math.PI / 180;
  const masked = estimateRotationLive(crop(0, true), crop(truth, true), 8, null);
  ok(masked != null, '遮罩版有回傳結果');
  if (masked) {
    ok(masked.raw !== 0, `有角落背景時不會判成 0°（實得 ${masked.raw}°）`);
    ok(Math.abs(masked.raw - 12) <= 8, `量到 ${masked.raw}°（真值 12°）`);
  }

  const mask = E.ballMask(S, 0.7);
  ok(mask.length === S * S, 'ballMask 尺寸正確');
  const centre = mask[20 * S + 20];
  const corner = mask[0];
  ok(centre === 1, '遮罩中心為 1（保留球面）');
  ok(corner === 0, '遮罩角落為 0（排除靜止背景）');
}

console.log('\n=== 測試 8：計分板式球道圖 ===');
{
  const mkCtx = () => {
    const calls = [];
    return {
      calls,
      canvas: { width: 220, height: 440 },
      clearRect() {}, fillRect() {}, strokeRect() {},
      beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, arcTo() {},
      closePath() {}, fill() {}, stroke() {}, setLineDash() {},
      measureText: (t) => ({ width: t.length * 7 }),
      fillText(t) { calls.push(['fillText', t]); },
    };
  };
  const ctx = mkCtx();
  const path = [];
  for (let i = 0; i <= 40; i++) path.push({ x: 18 + i * 0.15, y: i * 7 });
  drawScoreboardLane(ctx, path, {
    w: 220, h: 440, laneWidthIn: 41.5, arrowDistanceIn: 180,
    breakpoint: { x: 20, y: 60, board: 6.9 },
    breakpointBoard: 6.9,
    arrowX: 18.5, arrowBoard: 17.3,
  });
  const texts = ctx.calls.map(c => c[1]);
  ok(texts.includes('6.9'), '折返點板位 6.9 有畫出');
  ok(texts.includes('17.3'), '箭頭列位置 17.3 有畫出');
  ok(['7', '8', '9', '10'].every(b => texts.includes(b)), '板位標記 7/8/9/10 都有畫出');

  const ctx2 = mkCtx();
  drawScoreboardLane(ctx2, [], { w: 220, h: 440 });
  ok(true, '空軌跡不會拋錯');
}

console.log('\n' + '='.repeat(50));
console.log(`通過 ${pass} 項，失敗 ${fail} 項`);
console.log('='.repeat(50));
process.exit(fail ? 1 : 0);
