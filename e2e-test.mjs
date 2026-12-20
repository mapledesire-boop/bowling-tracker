/* e2e-test.mjs — 端對端驗證：把合成影片的影格餵進「跟 App 完全相同」的流程，
 * 確認偵測 → 單應性 → 速度／轉速／板位 全部正確。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import * as E from './engine.js';

/* 讀取 PNG 需要解碼…環境沒有 canvas，所以改用 ffmpeg 直接輸出 rawvideo gray。 */
const FRAMES = 90, W = 480, H = 360;   // 與 App 一致的縮圖尺寸

console.log('產生 rawvideo…');
await new Promise((res, rej) => {
  const p = spawn('ffmpeg', ['-y', '-framerate', '30', '-i', 'frames/f%04d.png',
    '-vf', `scale=${W}:${H}`, '-pix_fmt', 'gray', '-f', 'rawvideo', '/tmp/bt_raw.gray'],
    { stdio: 'ignore' });
  p.on('close', c => c === 0 ? res() : rej(new Error('ffmpeg failed ' + c)));
});

const buf = fs.readFileSync('/tmp/bt_raw.gray');
const frameSize = W * H;
const frames = [];
for (let i = 0; i < FRAMES; i++) {
  // rawvideo gray 是 1 byte/pixel；轉成 Float32Array 需逐像素展開
  const off = i * frameSize;
  const f = new Float32Array(frameSize);
  for (let p = 0; p < frameSize; p++) f[p] = buf[off + p];
  frames.push(f);
}
console.log(`讀到 ${frames.length} 幀，每幀 ${W}x${H}`);

/* ---- 以下與 index.html 的 analyseVideoFile 完全相同 ---- */
const cal = { laneWidthIn: 41.5, arrowDistanceIn: 180 };

const bgFrameIdx = [];
const bgStride = Math.max(1, Math.floor(frames.length / 15));
for (let i = 0; i < frames.length; i += bgStride) bgFrameIdx.push(i);
const bg = E.medianBackground(bgFrameIdx.map(i => frames[i]), W, H);

const track = [];
const times = [];
for (let i = 0; i < frames.length; i++) times.push(i / 30);

/* 先偵測全部 → 取半徑中位數當固定裁切大小（與 App 完全相同） */
const rawDets = [];
for (let i = 0; i < frames.length; i++) {
  rawDets.push(E.detectBall(frames[i], bg, W, H, { threshold: 18, minArea: 3 }));
}
const radii = rawDets.filter(Boolean).map(d => d.radius).sort((a, b) => a - b);
const cropSize = radii.length ? Math.max(12, Math.round(radii[Math.floor(radii.length / 2)] * 2)) : 24;

const crops = [];
for (let i = 0; i < frames.length; i++) {
  const det = rawDets[i];
  if (!det) { crops.push(null); continue; }
  track.push({ u: det.cx, v: det.cy, t: times[i] });
  crops.push(E.extractCrop(frames[i], W, H, det.cx, det.cy, det.radius, cropSize));
}
const revSamples = E.estimateRotationSeries(crops, times, 8);
console.log(`偵測到球 ${track.length} 次，旋轉樣本 ${revSamples.length} 組`);

const Hm = E.solveHomography(
  [[0, 0], [W, 0], [W, H], [0, H]],
  [[0, 0], [cal.laneWidthIn, 0], [cal.laneWidthIn, cal.arrowDistanceIn * 1.6], [0, cal.arrowDistanceIn * 1.6]],
);
const m = E.computeMetrics(track, Hm, { ...cal, revSamples: revSamples.length >= 3 ? revSamples : [] });

console.log('\n=== 量測結果 ===');
console.log(JSON.stringify(m, (k, v) => k === 'path' ? `[${v?.length} 點]` : v, 2));

/* ---- 斷言 ---- */
let fail = 0;
const ok = (n, c, extra = '') => { console.log(`  ${c ? '✅' : '❌'} ${n} ${extra}`); if (!c) fail++; };

console.log('\n=== 驗證 ===');
ok('有偵測到球', track.length >= 20, `(${track.length} 幀)`);
ok('量測成功', m.ok);
ok('球速為正且合理', m.speedMph > 0 && m.speedMph < 100, `${m.speedMph} mph`);
ok('轉速為正且合理', m.revRate > 0 && m.revRate < 1500, `${m.revRate} rpm`);
ok('板位在 1~40', m.board >= 1 && m.board <= 40, `${m.board}`);
ok('軌跡有往前移動', m.path && m.path.length > 5);
const span = m.path ? Math.max(...m.path.map(p => p.y)) - Math.min(...m.path.map(p => p.y)) : 0;
ok('軌跡距離合理', span > 50, `${span.toFixed(0)} inch`);

// 旋轉方向與量測值應該接近真實 60 rpm
if (m.revRate != null) {
  const diff = Math.abs(m.revRate - 60);
  ok('轉速接近真實值 60 rpm（誤差 <15）', diff < 15, `實測 ${m.revRate}`);
}
console.log(`\n${fail ? '❌ 有 ' + fail + ' 項失敗' : '✅ 全部通過'}\n`);
process.exit(fail ? 1 : 0);
