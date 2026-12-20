/* test-engine.mjs — 驗證 engine.js 的數學正確性
 * 執行：node test-engine.mjs
 */
import {
  solveHomography, applyH, toGray, medianBackground, detectBall,
  extractCrop, estimateRotation, computeMetrics, boardToIn, inToBoard,
  LANE_DEFAULTS,
} from './engine.js';

let pass = 0, fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✅', name, extra); }
  else { fail++; console.log('  ❌', name, extra); }
}
function near(a, b, tol) { return Math.abs(a - b) <= tol; }

console.log('\n=== 1. 單應性 ===');
{
  // 影像四點 → 球道四點（純仿射 + 一點透視）
  const src = [[0, 0], [100, 0], [100, 200], [0, 200]];
  const dst = [[10, 20], [110, 20], [110, 220], [10, 220]];
  const H = solveHomography(src, dst);
  ok('四角對應誤差 < 0.01', src.every((p, i) => {
    const [x, y] = applyH(H, p[0], p[1]);
    return near(x, dst[i][0], 0.01) && near(y, dst[i][1], 0.01);
  }));
  // 中點也對
  const [mx, my] = applyH(H, 50, 100);
  ok('中點對應正確', near(mx, 60, 0.01) && near(my, 120, 0.01), `(${mx.toFixed(2)},${my.toFixed(2)})`);
}

console.log('\n=== 2. 背景與球偵測 ===');
{
  const W = 160, H = 120;
  const frames = [];
  // 背景：水平木紋風格
  const base = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    base[y * W + x] = 120 + 30 * Math.sin(x / 9) + 10 * Math.sin(y / 4);
  }
  // 三幀，球在不同位置
  const positions = [[40, 60], [70, 60], [100, 60]];
  for (const [bx, by] of positions) {
    const f = Float32Array.from(base);
    for (let y = by - 6; y <= by + 6; y++) for (let x = bx - 6; x <= bx + 6; x++) {
      if (x >= 0 && y >= 0 && x < W && y < H) f[y * W + x] = 235; // 亮球
    }
    frames.push(f);
  }
  const bg = medianBackground(frames, W, H);
  const det = detectBall(frames[1], bg, W, H, { threshold: 20 });
  ok('偵測到球', !!det);
  ok('球心位置正確', det && near(det.cx, 70, 1.5) && near(det.cy, 60, 1.5),
     det ? `(${det.cx.toFixed(1)},${det.cy.toFixed(1)})` : '');
  ok('面積合理（≈169）', det && det.area > 100 && det.area < 260, det ? `${det.area}` : '');

  const crop = extractCrop(frames[1], W, H, det.cx, det.cy, det.radius);
  ok('裁切成功', crop && crop.size > 5, `size=${crop?.size}`);
}

console.log('\n=== 3. 旋轉估算 ===');
{
  // 造一個有非對稱特徵的小圖，旋轉後應能找回角度
  const S = 40;
  const make = (cx, cy, ang) => {
    const a = new Float32Array(S * S);
    const c = Math.cos(ang), s = Math.sin(ang);
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const dx = i - cx, dy = j - cy;
      const rx = c * dx + s * dy, ry = -s * dx + c * dy;
      // 放三個不對稱的亮點
      for (const [ax, ay, rr] of [[-6, -4, 3], [7, 3, 4], [0, 9, 2.5]]) {
        if (Math.hypot(rx - ax, ry - ay) < rr) a[j * S + i] = 220;
      }
    }
    return { data: a, size: S };
  };
  const base = make(20, 20, 0);
  const rot = make(20, 20, 25 * Math.PI / 180);
  const ang = estimateRotation(base, rot, 5);
  ok('估算旋轉角接近 25°', ang != null && (Math.abs(ang - 25) < 8 || Math.abs(ang - 25 + 360) < 8),
     `得到 ${ang?.toFixed(1)}°`);
}

console.log('\n=== 4. 球速與板位 ===');
{
  // 單應性：影像 x 0..160 → 球道 x 0..41.5 inch，影像 y 0..120 → 球道 y 0..200 inch
  const W = 160, H = 120;
  const Hm = solveHomography(
    [[0, 0], [W, 0], [W, H], [0, H]],
    [[0, 0], [LANE_DEFAULTS.laneWidthIn, 0], [LANE_DEFAULTS.laneWidthIn, 200], [0, 200]],
  );
  // 造一條軌跡：球從 y=0 往前，x 略往右偏（模擬 hook）
  // 60fps、每幀 4 inch → 240 in/s → 13.6 mph（真實出手球速量級）
  const fps = 60;
  const track = [];
  for (let i = 0; i < 60; i++) {
    const t = i / fps;
    const yIn = i * 4;              // 0 → 236 inch（超過箭頭列 180）
    const xIn = 20 + 0.04 * i;      // 緩慢右移
    const u = (xIn / LANE_DEFAULTS.laneWidthIn) * W;
    const v = (yIn / 200) * H;
    track.push({ u, v, t });
  }
  const m = computeMetrics(track, Hm, { ...LANE_DEFAULTS, arrowDistanceIn: 180, revSamples: [] });
  ok('量測成功', m.ok, JSON.stringify(m.warnings));
  ok('球速接近 13.6 mph', m.speedMph != null && near(m.speedMph, 13.64, 1.0), `${m.speedMph} mph`);
  ok('板號在合理範圍', m.board != null && m.board > 15 && m.board < 30, `board ${m.board}`);
  ok('偵測到折返點', !!m.breakpoint, m.breakpoint ? `y=${m.breakpoint.distanceIn}"` : '');
}

console.log('\n=== 5. 轉速 ===');
{
  const W = 160, H = 120;
  const Hm = solveHomography(
    [[0, 0], [W, 0], [W, H], [0, H]],
    [[0, 0], [LANE_DEFAULTS.laneWidthIn, 0], [LANE_DEFAULTS.laneWidthIn, 200], [0, 200]],
  );
  const fps = 60, dur = 1.0;
  const track = [];
  for (let i = 0; i <= fps * dur; i++) {
    const t = i / fps;
    track.push({ u: (20 / 41.5) * W + i, v: (i * 3 / 200) * H, t });
  }
  // 轉速假設：300 rpm = 5 rev/s = 1800°/s。每幀 30°
  const revSamples = [];
  for (let i = 0; i <= fps * dur; i++) revSamples.push({ angle: (i / fps) * 1800, t: i / fps });
  const m = computeMetrics(track, Hm, { ...LANE_DEFAULTS, revSamples });
  ok('轉速接近 300 rpm', m.revRate != null && near(m.revRate, 300, 5), `${m.revRate} rpm`);
  ok('累積圈數約 5', m.revTotal != null && near(m.revTotal, 5, 0.2), `${m.revTotal} rev`);
}

console.log('\n=== 6. 板號換算 ===');
{
  /* 保齡球標準：板號從「右邊」算起（1 板在最右、39 板在最左）。
     影像/球道座標 x 是從左算的英吋，所以 boardToIn 是反向的。 */
  ok('board 1 在最右 = 41.5 英吋', near(boardToIn(1), 41.5, 0.001));
  ok('board 40 在最左 = 0 英吋', near(boardToIn(40), 0, 0.001));
  ok('board 20 = 球道中線', near(boardToIn(20), 41.5 * (40 - 20) / 39, 0.001));
  ok('inToBoard(boardToIn(x)) round-trip', near(inToBoard(boardToIn(18.3)), 18.3, 0.01));
  /* 右手球的 pocket：7-10 板 → 影像座標在球道中線偏右 */
  ok('7 板在球道右側', boardToIn(7) > 41.5 * 0.6, 1);
  ok('10 板接近中線偏右', near(boardToIn(10), 41.5 * 30 / 39, 0.001), 1);
  ok('inToBoard 最左邊緣 = 40 板', near(inToBoard(0), 40, 0.01));
  ok('inToBoard 最右 = 1 板', near(inToBoard(41.5), 1, 0.01));
}

console.log(`\n${'='.repeat(50)}\n通過 ${pass} 項，失敗 ${fail} 項\n`);
process.exit(fail ? 1 : 0);
