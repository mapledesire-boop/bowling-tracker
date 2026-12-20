/* analyse-real.mjs — 用真實影片跑量測引擎。
 *
 * 用法：
 *   node analyse-real.mjs <影片檔> [--fps 30] [--calib pts.json]
 *
 * 流程與 App 完全相同（共用 engine.js）：
 *   1. ffmpeg 抽出灰階影格（PNG）
 *   2. 用純 JS PNG 解碼器讀回（免 ffmpeg 以外的相依）
 *   3. medianBackground → detectBall → extractCrop → 旋轉量測
 *   4. solveHomography（4 點校準或預設比例）→ computeMetrics
 *
 * 輸出：JSON + 人 readable 摘要
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as E from './engine.js';
import { decodePNG } from './png-decode.mjs';

const args = process.argv.slice(2);
const video = args.find(a => !a.startsWith('--'));
if (!video) {
  console.error('用法：node analyse-real.mjs <影片檔> [--fps N] [--calib pts.json]');
  process.exit(1);
}
const getArg = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const FPS = parseInt(getArg('--fps', '30'), 10);
const W = parseInt(getArg('--width', '480'), 10);
const H = parseInt(getArg('--height', '360'), 10);

if (!fs.existsSync(video)) {
  console.error(`找不到影片：${video}`);
  process.exit(1);
}

/* ---- 1. 抽影格 ---- */
const work = fs.mkdtempSync('/tmp/bt-real-');
console.log(`解碼影片 → ${work}`);
const outPattern = path.join(work, 'f%05d.png');
try {
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', video,
    '-vf', `fps=${FPS},scale=${W}:${H}:flags=area,format=gray`,
    outPattern,
  ], { stdio: 'inherit' });
} catch (e) {
  console.error('ffmpeg 解碼失敗：', e.message);
  process.exit(1);
}

const files = fs.readdirSync(work).filter(f => f.endsWith('.png')).sort();
if (!files.length) {
  console.error('沒有抽到任何影格');
  process.exit(1);
}
console.log(`抽到 ${files.length} 幀（${W}x${H}, ${FPS}fps）`);

/* ---- 2. 解碼 ---- */
console.log('解碼 PNG…');
const frames = [];
for (const f of files) {
  const { width, height, gray } = decodePNG(fs.readFileSync(path.join(work, f)));
  frames.push(gray);   // ffmpeg 已縮成 WxH
}
console.log(`解碼完成：${frames.length} 幀`);

/* ---- 3. 背景 ---- */
const bgIdx = [];
const stride = Math.max(1, Math.floor(frames.length / 15));
for (let i = 0; i < frames.length; i += stride) bgIdx.push(i);
console.log(`建立背景（${bgIdx.length} 幀取中位數）…`);
const bg = E.medianBackground(bgIdx.map(i => frames[i]), W, H);

/* ---- 4. 偵測 ---- */
console.log('偵測球…');
const dets = frames.map(f => E.detectBall(f, bg, W, H, { threshold: 18, minArea: 3 }));
const hit = dets.filter(Boolean).length;
console.log(`偵測到 ${hit}/${frames.length} 幀有球`);

if (!hit) {
  console.error('\n完全偵測不到球。可能原因：');
  console.error('  - 球的對比度不夠（背景太雜／球太小）');
  console.error('  - 背景取樣時球已經在畫面裡（要從球離開時開始錄）');
  console.error('  - 影片有防抖／自動亮度調整，背景中位數失效');
  console.error('\n建議：錄影時先對準空球道 1 秒再投球。');
  process.exit(3);
}

const radii = dets.filter(Boolean).map(d => d.radius).sort((a, b) => a - b);
const cropSize = Math.max(12, Math.round(radii[Math.floor(radii.length / 2)] * 2));
console.log(`球半徑中位數 ${radii[Math.floor(radii.length / 2)]}px → 裁切 ${cropSize}px`);

/* ---- 5. 裁切 + 旋轉量測 ---- */
console.log('旋轉量測…');
const track = [];
const times = [];
const crops = [];
for (let i = 0; i < frames.length; i++) {
  const det = dets[i];
  times.push(i / FPS);
  if (!det) { crops.push(null); continue; }
  const crop = E.extractCrop(frames[i], W, H, det.cx, det.cy, det.radius, cropSize);
  crops.push(crop);
  track.push({ u: det.cx, v: det.cy, t: i / FPS });
}
/* 用與 App 相同的旋轉序列估算法（含歧義解過濾） */
const revSamples = E.estimateRotationSeries(crops, times);
console.log(`旋轉樣本 ${revSamples.length} 個`);

/* ---- 6. 幾何 ---- */
// 校準檔（4 點）：[[u,v] x4] 影像座標，順序：近左/近右/遠右/遠左
let srcQuad, dstQuad;
const calFile = getArg('--calib', null);
if (calFile && fs.existsSync(calFile)) {
  const pts = JSON.parse(fs.readFileSync(calFile, 'utf8'));
  srcQuad = pts.map(p => [p[0] * W, p[1] * H]);
  // 目標：近端 y=0 寬 41.5；遠端 y=arrowDistance*1.6
  const L = 41.5, A = 180 * 1.6;
  dstQuad = [[0, 0], [L, 0], [L, A], [0, A]];
  console.log('使用校準檔：' + calFile);
} else {
  // 預設：假設畫面四角對應球道（使用者仍需手動校準才準）
  srcQuad = [[0, 0], [W, 0], [W, H], [0, H]];
  const L = 41.5, A = 180 * 1.6;
  dstQuad = [[0, 0], [L, 0], [L, A], [0, A]];
  console.log('⚠ 未提供 --calib，使用預設四角假設（數值僅供參考）');
}
const Hm = E.solveHomography(srcQuad, dstQuad);

/* ---- 7. 指標 ---- */
let result = null, err = null;
try {
  result = E.computeMetrics(track, Hm, {
    laneWidthIn: 41.5,
    arrowDistanceIn: 180,
    revSamples: revSamples.length >= 3 ? revSamples : [],
  });
} catch (e) { err = e.message; }

const summary = {
  video,
  frames: frames.length,
  fps: FPS,
  detected: hit,
  detectionRate: +(hit / frames.length).toFixed(3),
  radiusPx: radii[Math.floor(radii.length / 2)],
  trackPoints: track.length,
  result: result ? {
    speedMph: result.speedMph,
    speedKph: result.speedKph,
    revRate: result.revRate,
    board: result.board,
    entryAngleDeg: result.entryAngleDeg,
    breakpoint: result.breakpoint,
    arrowBoard: result.arrowBoard,
    distanceIn: result.distanceIn,
  } : null,
  error: err,
};

console.log('\n════════════════════════════');
console.log('  真實影片量測結果');
console.log('════════════════════════════');
console.log(`  影片        ${video}`);
console.log(`  影格        ${frames.length} 幀 @ ${FPS}fps`);
console.log(`  偵測率      ${(hit / frames.length * 100).toFixed(1)}%  (${hit}/${frames.length})`);
console.log(`  球半徑      ${radii[Math.floor(radii.length / 2)]} px`);
console.log(`  軌跡點      ${track.length}`);
console.log('  ──────────────────────────');
if (result) {
  console.log(`  球速        ${result.speedMph?.toFixed(2) ?? '—'} mph  (${result.speedKph?.toFixed(1) ?? '—'} km/h)`);
  console.log(`  轉速        ${result.revRate?.toFixed(1) ?? '—'} rpm`);
  console.log(`  板位        ${result.board ?? '—'}`);
  console.log(`  入射角      ${result.entryAngleDeg?.toFixed(2) ?? '—'}°`);
  console.log(`  折返點      ${result.breakpoint ? `${result.breakpoint.distanceIn} 吋 / ${result.breakpoint.board} 板` : '—'}`);
  console.log(`  箭頭板位    ${result.arrowBoard ?? '—'}`);
} else {
  console.log(`  ✗ 指標計算失敗：${err}`);
}
console.log('════════════════════════════');

const outFile = '/tmp/bowling-real/analysis.json';
fs.mkdirSync('/tmp/bowling-real', { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(summary, null, 2));
console.log(`\nJSON：${outFile}`);

/* 清掉暫存影格 */
fs.rmSync(work, { recursive: true, force: true });
