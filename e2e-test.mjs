/* e2e-test.mjs — 端對端驗證：把合成影片的影格餵進「跟 App 完全相同」的流程，
 * 確認偵測 → 單應性 → 速度／轉速／板位 全部正確。
 */
import fs from 'node:fs';
import * as E from './engine.js';
import { decodePNG } from './png-decode.mjs';

/* 讀取 PNG 需要解碼 → 用純 JS 的 png-decode.mjs（不依賴 ffmpeg／canvas）
   這樣測試在 GitHub Actions runner 上也能直接跑。 */
const FRAMES = 90, SRC_W = 640, SRC_H = 480;   // 合成影片原始尺寸
const W = 480, H = 360;                       // App 使用的縮圖尺寸

console.log('解碼影格…');
/* 縮圖：以最近鄰取樣（對應 App 用 canvas drawImage 的降取樣行為） */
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
const frames = [];
for (let i = 0; i < FRAMES; i++) {
  const file = `frames/f${String(i).padStart(4, '0')}.png`;
  if (!fs.existsSync(file)) throw new Error(`缺少測試影格: ${file}（請先執行 python3 make-testvideo.py）`);
  const { width, height, gray } = decodePNG(fs.readFileSync(file));
  if (width !== SRC_W || height !== SRC_H) {
    throw new Error(`影格尺寸不符: ${width}x${height}（預期 ${SRC_W}x${SRC_H}）`);
  }
  frames.push(downscale(gray, width, height, W, H));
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
