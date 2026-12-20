/* test-symmetry.mjs — 檢查指孔為正三角形（120° 對稱）時，旋轉估算會不會跳錯 */
import { highPass, rotateCrop, estimateRotation, estimateRotationSeries } from './engine.js';

function sad(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; }

const S = 40;
function make(cx, cy, ang, holes) {
  const a = new Float32Array(S * S);
  const c = Math.cos(ang), s = Math.sin(ang);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const dx = i - cx, dy = j - cy;
    const rx = c * dx + s * dy, ry = -s * dx + c * dy;
    for (const [hx, hy, hr] of holes) {
      if (Math.hypot(rx - hx, ry - hy) < hr) a[j * S + i] = 220;
    }
  }
  return { data: a, size: S };
}

/* 正三角形指孔：120° 旋轉後完全相同 → 對稱性歧義 */
const equilateral = [[0, -7, 3.2], [6, 3.5, 3.2], [-6, 3.5, 3.2]];
/* 不對稱指孔：一般真實打孔 */
const asym = [[-5, -3, 2.8], [5, -4, 2.5], [0, 6, 2.2]];

function run(holes, label) {
  console.log(`\n=== ${label} ===`);
  const base = make(20, 20, 0, holes);
  const crops = [base];
  const times = [0];
  for (let f = 1; f <= 40; f++) {
    crops.push(make(20, 20, f * 12 * Math.PI / 180, holes));
    times.push(f / 30);
  }
  const series = estimateRotationSeries(crops, times, 8);
  const deltas = series.map(x => x.delta);
  const kept = deltas.length ? deltas.length : 0;
  const avg = kept ? deltas.reduce((s, x) => s + x, 0) / kept : 0;
  const jumps = deltas.filter((a, i) => i > 0 && Math.abs(a - deltas[i - 1]) > 50).length;
  console.log(`  過濾後樣本: ${kept} 組`);
  console.log(`  平均每幀角度: ${avg.toFixed(2)}°  (真值 12°)`);
  console.log(`  跳變 >50° 的次數: ${jumps} / ${deltas.length}`);
  console.log(`  推算 rpm: ${(avg * 30 * 60 / 360).toFixed(1)} (真值 60)`);
  console.log(`  前 8 幀: ${deltas.slice(0, 8).map(a => a == null ? 'null' : a.toFixed(0)).join(', ')}`);
}

run(asym, '不對稱指孔（一般球）');
run(equilateral, '正三角形指孔（120° 對稱 → 歧義測試）');
