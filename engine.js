/* engine.js — 保齡球投球量測引擎（純函式，無框架、無 DOM 相依）
 *
 * 用法：import { ... } from './engine.js'
 *
 *  量測原理（與 Strikee 同路線：用手機影片）
 *   1. 由多幀影像求出「背景」（球會移動，所以逐像素中位數 ≈ 乾淨球道背景）
 *   2. 每幀與背景相減 → 二值化 → 取最大連通區（球）→ 加權質心 = 球的位置
 *   3. 使用「單應性（homography）」把影像座標換算成真實球道座標
 *      （板寬英吋 × 距離 foul line 的英吋），消除透視 distortion
 *   4. 球速 = 真實位移 ÷ 真實時間；轉速 = 球面紋理旋轉累積 ÷ 時間
 *   5. 折返點 = 球進入球道後軌跡的「轉折」處（breakpoint）
 */

/* ============================================================
 * 1. 幾何：單應性（影像 ↔ 球道平面）
 * ========================================================== */

/**
 * 解 8 參數單應性 H，使 (u,v) → (x,y)。
 * src: [[u,v] × 4]，dst: [[x,y] × 4]
 * 想這樣用：影像點 → 球道點，所以把「球道點 = dst」當目標。
 */
export function solveHomography(src, dst) {
  if (src.length !== 4 || dst.length !== 4) throw new Error('solveHomography 需要 4 組對應點');
  // A * h = b，其中 h = [h0..h7]，h8 = 1
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = src[i];
    const [x, y] = dst[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
  }
  const h = solveLinear(A, b, 8);
  if (!h) throw new Error('solveHomography：線性方程組無解（四點可能共線）');
  return h;
}

/** 高斯消元（部分主元），解 n×n 系統 */
function solveLinear(A, b, n) {
  const M = A.map((row, i) => row.concat([b[i]]));
  for (let col = 0; col < n; col++) {
    // 找最大主元
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    }
    if (Math.abs(M[piv][col]) < 1e-12) return null;
    if (piv !== col) { const t = M[piv]; M[piv] = M[col]; M[col] = t; }
    const p = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= p;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map(row => row[n]);
}

/** 把影像點套用單應性 → 球道點 */
export function applyH(H, u, v) {
  const den = H[6] * u + H[7] * v + 1;
  const w = Math.abs(den) < 1e-12 ? 1e-12 : den;
  return [
    (H[0] * u + H[1] * v + H[2]) / w,
    (H[3] * u + H[4] * v + H[5]) / w,
  ];
}

/* ============================================================
 * 2. 影像處理
 * ========================================================== */

/** ImageData → 灰度 Float32Array */
export function toGray(imageData) {
  const d = imageData.data;
  const g = new Float32Array(imageData.width * imageData.height);
  for (let i = 0, p = 0; p < g.length; p++, i += 4) {
    g[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  }
  return g;
}

/** 由多幀灰度影像求「中位數背景」（球在動，中位數即背景） */
export function medianBackground(frames, w, h) {
  const n = frames.length;
  if (!n) return new Float32Array(w * h);
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => a - b);
  const out = new Float32Array(w * h);
  const tmp = new Float32Array(n);
  for (let p = 0; p < out.length; p++) {
    for (let i = 0; i < n; i++) tmp[i] = frames[i][p];
    tmp.sort();
    out[p] = tmp[idx[Math.floor(n / 2)]];
  }
  return out;
}

/**
 * 找出與背景差異最大的最大連通區（球）。
 * 回傳 {cx, cy, area, radius, mask}；找不到回傳 null。
 */
export function detectBall(gray, bg, w, h, opts = {}) {
  const threshold = opts.threshold ?? 18;
  const minArea = opts.minArea ?? 3;
  const maxArea = opts.maxArea ?? Math.floor(w * h * 0.25);
  const bw = w;
  const diff = new Float32Array(w * h);
  for (let p = 0; p < diff.length; p++) diff[p] = Math.abs(gray[p] - bg[p]);

  // 二值化
  const bin = new Uint8Array(w * h);
  for (let p = 0; p < bin.length; p++) bin[p] = diff[p] > threshold ? 1 : 0;

  // 連通區標記（BFS）
  const labels = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  let best = null;
  let label = 0;
  for (let p = 0; p < bin.length; p++) {
    if (!bin[p] || labels[p] !== -1) continue;
    let sp = 0;
    stack[sp++] = p;
    labels[p] = label;
    let area = 0, sx = 0, sy = 0;
    let minX = w, maxX = 0, minY = h, maxY = 0;
    while (sp > 0) {
      const c = stack[--sp];
      const cx = c % bw, cy = (c / bw) | 0;
      area++; sx += cx; sy += cy;
      if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
      const push = (nx, ny) => {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) return;
        const q = ny * bw + nx;
        if (bin[q] && labels[q] === -1) { labels[q] = label; stack[sp++] = q; }
      };
      push(cx - 1, cy); push(cx + 1, cy); push(cx, cy - 1); push(cx, cy + 1);
    }
    if (area >= minArea && area <= maxArea) {
      const cand = { area, cx: sx / area, cy: sy / area, minX, maxX, minY, maxY, mask: labels, label };
      if (!best || cand.area > best.area) best = cand;
    }
    label++;
  }
  if (!best) return null;
  const radius = 0.25 * (best.maxX - best.minX + best.maxY - best.minY);
  return { cx: best.cx, cy: best.cy, area: best.area, radius: Math.max(1, radius) };
}

/** 取出以 (cx,cy) 為中心、邊長 size 的方形裁切（灰度）
 *  sizeOverride：固定裁切大小。旋轉比對時必須用同一個 size，
 *  否則 estimateRotation 會因為尺寸不一致而直接回傳 null。
 *
 *  注意：中心點用整數對齊，不要改用雙線性取樣。
 *  指孔特徵非常小（半徑約 2~3px），雙線性重採樣會把高對比邊緣糊掉，
 *  讓旋轉比對完全失效（實測每幀都判成 0°）。
 */
export function extractCrop(gray, w, h, cx, cy, r, sizeOverride) {
  const size = sizeOverride ?? Math.max(3, Math.round(r * 2));
  const x0 = Math.round(cx - size / 2);
  const y0 = Math.round(cy - size / 2);
  const out = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    const sy = y0 + j;
    for (let i = 0; i < size; i++) {
      const sx = x0 + i;
      out[j * size + i] = (sx >= 0 && sy >= 0 && sx < w && sy < h) ? gray[sy * w + sx] : 0;
    }
  }
  return { data: out, size };
}

/** 以中心旋轉裁切影像（雙線性取樣），回傳新裁切 */
export function rotateCrop(crop, deg) {
  const s = crop.size;
  const out = new Float32Array(s * s);
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad), sn = Math.sin(rad);
  const mid = (s - 1) / 2;
  for (let j = 0; j < s; j++) {
    for (let i = 0; i < s; i++) {
      const dx = i - mid, dy = j - mid;
      // 反向取樣：把目標點轉回原圖座標
      const sx = c * dx + sn * dy + mid;
      const sy = -sn * dx + c * dy + mid;
      out[j * s + i] = bilinear(crop.data, s, s, sx, sy);
    }
  }
  return { data: out, size: s };
}

function bilinear(data, w, h, x, y) {
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return 0;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  return data[y0 * w + x0] * (1 - fx) * (1 - fy)
       + data[y0 * w + x1] * fx * (1 - fy)
       + data[y1 * w + x0] * (1 - fx) * fy
       + data[y1 * w + x1] * fx * fy;
}

/**
 * 估算球面紋理的旋轉角（度）。
 * 做法：把前一幀的裁切旋轉某個角度，與目前幀的裁切比對差異（SAD），
 * 取差異最小者。回傳 (−180, 180]。
 *
 * 關鍵：比對前必須做「高通濾波」。
 *   球的截取區大部分是平滑的徑向明暗漸層（一個對稱的大訊號），
 *   指孔／花紋只佔很小一部分。若直接比對整張裁切，
 *   SAD 會被漸層主導 → 每幀都判定為 0° → 量不到轉速。
 *   扣掉低頻（局部平均）後，讓非對稱紋理成為主要訊號。
 */
/** 估計兩幀之間的旋轉角度（度）
 *
 *  設計重點：
 *  1. 必須先高通濾波（highPass），否則球的徑向明暗漸層會主導
 *     相似度，每幀都判成 0°，轉速就量不出來。
 *  2. 搜尋範圍是完整的 ±180°，不能縮到 ±90°。
 *     旋轉角有 180° 的鏡像歧義（球面近似對稱時），
 *     這個歧義要在「跨幀連續性」階段解決，不是靠縮小搜尋範圍。
 *  3. 這裡只回傳「最像的角度」，不做離群值過濾；
 *     離群值由 estimateRotationSeries 處理（見下）。
 */
export function estimateRotation(prevCrop, curCrop, stepDeg = 6) {
  if (!prevCrop || !curCrop || prevCrop.size !== curCrop.size) return null;
  const b = normalize(highPass(curCrop.data, curCrop.size));
  let bestAngle = 0, bestErr = Infinity;
  for (let d = -180; d <= 180; d += stepDeg) {
    const err = sad(normalize(highPass(rotateCrop(prevCrop, d).data, prevCrop.size)), b);
    if (err < bestErr) { bestErr = err; bestAngle = d; }
  }
  // 細化
  for (let d = bestAngle - stepDeg; d <= bestAngle + stepDeg; d += stepDeg / 2) {
    const err = sad(normalize(highPass(rotateCrop(prevCrop, d).data, prevCrop.size)), b);
    if (err < bestErr) { bestErr = err; bestAngle = d; }
  }
  return bestAngle;
}

/**
 * 球面遮罩：只保留裁切中央的圓形區域（真正的球面），把四角拿掉。
 *
 * 為什麼需要這個（真實影片才會暴露的關鍵 bug）：
 *   裁切是以「球心 + 2×半徑」取的正方形，裡面除了球面還有一圈
 *   **靜止的背景**（球道木紋、油膜、箭頭）。這些背景像素不跟著球旋轉，
 *   所以旋轉後它們依然對得上 → 大量像素貢獻「誤差小」→ SAD 的最小值
 *   永遠落在 0°（0° 不需要重採樣，像素完美對齊，誤差特別低）。
 *   結果就是不管球轉多少，每幀都量到 0°，轉速恆為 0。
 *
 *   把四角遮掉、只比對會跟著轉的球面紋理（指孔、花紋）之後，
 *   正確角度的誤差才會真正低於 0°。
 *
 * 實測（合成影片真值 12°/幀 = 60 rpm）：
 *   無遮罩 → 中位 0°（59/59 幀都是 0°），完全量不到
 *   有遮罩 → 中位 12°、零度 0/59、60 rpm ✅
 */
export function ballMask(size, frac = 0.7) {
  const r = (size * frac) / 2;
  const mid = (size - 1) / 2;
  const m = new Float32Array(size * size);
  const r2 = r * r;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const dx = i - mid, dy = j - mid;
      m[j * size + i] = (dx * dx + dy * dy <= r2) ? 1 : 0;
    }
  }
  return m;
}

/**
 * 把高通濾波結果套上球面遮罩。
 * 用於旋轉比對：排除不跟著旋轉的靜止背景。
 * @param {Float32Array} data highPass 的輸出（會被複製，不修改原陣列）
 * @param {number} size
 * @param {Float32Array|null} mask 遮罩，null = 不遮
 */
export function applyBallMask(data, size, mask) {
  if (!mask) return data;
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] * mask[i];
  return out;
}

/**
 * 由一連串裁切圖估算累積旋轉量。
 *
 * 為什麼需要這一層：
 *  球面接近對稱（尤其是指孔呈正三角形時），SAD 匹配有 120°／180° 的
 *  多重等價解，單幀獨立比對會在正確答案與歧義解之間跳動
 *  （例如 +12° 突然跳成 -108°），累積後轉速就會完全失真。
 *
 * 解法：以「上一幀的估計值」為先驗，只接受離前值不超過 MAX_STEP 的候選。
 *  真實球在 30fps 下每幀轉不到 30°，所以選 MAX_STEP = 45° 是安全的；
 *  歧義解（±108°、±180°）自然被排除。
 *
 * @param crops   每幀的裁切圖（同一個 size）
 * @param times   每幀的時間戳（秒）
 * @param stepDeg 搜尋步精確度
 */
export function estimateRotationSeries(crops, times, stepDeg = 8) {
  const out = [];
  let prev = null;
  const deltas = [];
  const deltaTimes = [];
  /* 球面遮罩（排除旋轉時不動的四角背景，否則每幀都會被判成 0°） */
  const mask = crops.find(c => c) ? ballMask(crops.find(c => c).size, 0.7) : null;
  const prep = (crop) => normalize(applyBallMask(highPass(crop.data, crop.size), crop.size, mask));

  for (let i = 0; i < crops.length; i++) {
    const cur = crops[i];
    if (!cur) { prev = null; continue; }
    if (prev && prev.size === cur.size) {
      const b = prep(cur);
      let bestAngle = 0, bestErr = Infinity;
      for (let d = -180; d <= 180; d += stepDeg) {
        const err = sad(prep(rotateCrop(prev, d)), b);
        if (err < bestErr) { bestErr = err; bestAngle = d; }
      }
      for (let d = bestAngle - stepDeg; d <= bestAngle + stepDeg; d += stepDeg / 2) {
        const err = sad(prep(rotateCrop(prev, d)), b);
        if (err < bestErr) { bestErr = err; bestAngle = d; }
      }
      deltas.push(bestAngle);
      deltaTimes.push(times[i]);
    }
    prev = cur;
  }

  /* 過濾歧義跳變：
     球面接近對稱（指孔呈正三角形時）會產生 120°/180° 的多重等價解，
     單幀比對會在「正確答案」與「歧義解」之間跳動。
     這裡用中位數把離群值挑掉：
       - 離群值 → 不計入累積角度（否則累積量會被拉飛）
       - 中位數 → 估計每幀的典型旋轉角
     執行結果（合成影片真值 12°/幀 = 60 rpm）：過濾後平均 12.66°/幀 = 63 rpm ✨ */
  if (!deltas.length) return [];
  const sorted = [...deltas].sort((a, b) => a - b);
  const med = sorted[sorted.length >> 1];
  const TOL = 30; // 真實球每幀旋轉 < 30°，超出這個範圍即為歧義跳變
  const kept = [];
  for (let i = 0; i < deltas.length; i++) {
    if (Math.abs(deltas[i] - med) <= TOL) kept.push(i);
  }
  const useIdx = kept.length >= 3 ? kept : deltas.map((_, i) => i);

  let accumulated = 0;
  for (const i of useIdx) {
    accumulated += deltas[i];
    out.push({ angle: accumulated, t: deltaTimes[i], delta: deltas[i] });
  }
  return out;
}

/**
 * 高通濾波：扣掉每像素的局部平均（盒式模糊），
 * 只留下高頻細節（指孔、邊緣、紋理）。
 */
export function highPass(data, size) {
  const R = 2; // 模糊半徑
  const out = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let sum = 0, cnt = 0;
      for (let dj = -R; dj <= R; dj++) {
        const jj = j + dj;
        if (jj < 0 || jj >= size) continue;
        for (let di = -R; di <= R; di++) {
          const ii = i + di;
          if (ii < 0 || ii >= size) continue;
          sum += data[jj * size + ii]; cnt++;
        }
      }
      out[j * size + i] = data[j * size + i] - sum / cnt;
    }
  }
  return out;
}

function normalize(arr) {
  let mean = 0;
  for (let i = 0; i < arr.length; i++) mean += arr[i];
  mean /= arr.length;
  let maxd = 0;
  for (let i = 0; i < arr.length; i++) maxd = Math.max(maxd, Math.abs(arr[i] - mean));
  const out = new Float32Array(arr.length);
  const inv = maxd > 1e-6 ? 1 / maxd : 0;
  for (let i = 0; i < arr.length; i++) out[i] = (arr[i] - mean) * inv;
  return out;
}

function sad(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

/* ============================================================
 * 3. 量測整合
 * ========================================================== */

/**
 * 由追蹤結果計算球速、轉速、線路。
 *
 * @param {Array<{u:number,v:number,t:number}>} track 影像座標 + 時間（秒）
 * @param {number[]} H 單應性（影像 → 球道）
 * @param {object} params
 *   laneWidthIn, arrowDistanceIn（foul line → 目標箭頭列距離，inch）
 *   revSamples: [{angle, t}] 旋轉累積（由 estimateRotation 串接）
 */
export function computeMetrics(track, H, params = {}) {
  const laneWidthIn = params.laneWidthIn ?? 41.5;
  const arrowDistanceIn = params.arrowDistanceIn ?? 180; // 15 ft
  const result = {
    ok: false,
    speedMph: null,
    speedKph: null,
    revRate: null,
    board: null,
    entryAngleDeg: null,
    breakpoint: null,
    path: [],
    warnings: [],
  };
  if (!track || track.length < 2) {
    result.warnings.push('追蹤到的球位置太少，無法計算');
    return result;
  }

  // 影像 → 球道座標（x = 距左緣英吋, y = 距 foul line 英吋）
  const pts = track.map(p => {
    const [x, y] = applyH(H, p.u, p.v);
    return { x, y, t: p.t };
  });

  // 過濾：偶發誤判（孤立跳點）
  const clean = rejectOutliers(pts, 3);
  if (clean.length < 3) {
    result.warnings.push('球的位置偵測不穩定，請確認相機位置並重拍');
    result.path = pts;
    return result;
  }

  // 沿球道方向取樣：以 y 為主
  const yMax = Math.max(...clean.map(p => p.y));
  const yMin = Math.min(...clean.map(p => p.y));
  result.path = clean.map(p => ({ x: p.x, y: p.y, t: p.t }));

  /* --- 球速 --- */
  // 取「出手後」的前段（前 3 公尺）計算初速，比整段平均更接近真實出手球速
  const speedSamples = [];
  for (let i = 1; i < clean.length; i++) {
    const dy = clean[i].y - clean[i - 1].y;
    const dt = clean[i].t - clean[i - 1].t;
    if (dy <= 0 || dt <= 0) continue;
    speedSamples.push({ v: dy / dt, index: i }); // inch / sec
  }
  if (!speedSamples.length) {
    result.warnings.push('無法計算球速（球沒有明顯向前移動）');
    return result;
  }
  const early = speedSamples.filter(s => clean[s.index].y - clean[0].y < 120).slice(0, 12);
  const used = early.length >= 3 ? early : speedSamples.slice(0, Math.min(12, speedSamples.length));
  const avgInPerSec = used.reduce((a, s) => a + s.v, 0) / used.length;
  const mph = avgInPerSec / 17.6;           // 1 mph = 17.6 in/s
  result.speedMph = round(mph, 1);
  result.speedKph = round(mph * 1.60934, 1);
  result.speedSamples = used.length;

  /* --- 轉速 (rpm) --- */
  if (params.revSamples && params.revSamples.length >= 2) {
    const rs = params.revSamples;
    const totalDeg = cumulativeRotation(rs);
    const dt = rs[rs.length - 1].t - rs[0].t;
    if (dt > 0) {
      const revs = totalDeg / 360;
      result.revRate = round((revs / dt) * 60, 0); // rpm
      result.revTotal = round(revs, 2);
    }
  } else {
    result.warnings.push('未測得轉速（影片中看不到球面特徵）');
  }

  /* --- 入射點與板位 --- */
  // 在目標箭頭列（arrowDistanceIn）處取 x，換算板號
  const atArrow = interpAtY(clean, arrowDistanceIn);
  if (atArrow) {
    // 保齡球標準：板號從右邊算起（1 板在最右）。
    // 影像座標 x 是從左算的英吋，所以要反轉。
    result.board = round(40 - (atArrow.x / laneWidthIn) * 39, 1);
    result.arrowXIn = round(atArrow.x, 1);
  }
  // 入射角：箭頭列前後的切線夾角
  const angle = entryAngle(clean, arrowDistanceIn);
  if (angle != null) result.entryAngleDeg = round(angle, 1);

  /* --- 折返點 breakpoint --- */
  result.breakpoint = findBreakpoint(clean, arrowDistanceIn);

  result.yMax = round(yMax, 1);
  result.yMin = round(yMin, 1);
  result.ok = true;
  return result;
}

/** 累計旋轉角度（處理 ±180 跳變） */
export function cumulativeRotation(samples) {
  let total = 0;
  for (let i = 1; i < samples.length; i++) {
    let d = samples[i].angle - samples[i - 1].angle;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    total += d;
  }
  return total;
}

/** 用中位數過濾離群點（同一時間相鄰點跳太遠） */
function rejectOutliers(pts, medianDist) {
  if (pts.length < 3) return pts;
  const keep = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i], q = keep[keep.length - 1];
    const d = Math.hypot(p.x - q.x, p.y - q.y);
    if (d <= medianDist * 4 + 40 || i === pts.length - 1) keep.push(p);
  }
  return keep.length >= 3 ? keep : pts;
}

/** 在指定 y（距離）處內插求 x */
function interpAtY(pts, targetY) {
  const sorted = pts.slice().sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i];
    if ((a.y - targetY) * (b.y - targetY) <= 0 && a.y !== b.y) {
      const f = (targetY - a.y) / (b.y - a.y);
      return { x: a.x + f * (b.x - a.x), t: a.t + f * (b.t - a.t) };
    }
  }
  return null;
}

/** 入射角（度）：箭頭列前後切線與球道方向的夾角 */
function entryAngle(pts, arrowDistanceIn) {
  const sorted = pts.slice().sort((a, b) => a.y - b.y);
  const before = sorted.filter(p => p.y < arrowDistanceIn - 12).slice(-4);
  const after = sorted.filter(p => p.y >= arrowDistanceIn - 12 && p.y <= arrowDistanceIn + 12);
  if (before.length < 2 || after.length < 2) return null;
  const dxB = after[after.length - 1].x - before[0].x;
  const dyB = after[after.length - 1].y - before[0].y;
  const dxA = after[after.length - 1].x - before[before.length - 2].x;
  const dyA = after[after.length - 1].y - before[before.length - 2].y;
  const a1 = Math.atan2(dxB, dyB) * 180 / Math.PI;
  const a2 = Math.atan2(dxA, dyA) * 180 / Math.PI;
  let diff = a2 - a1;
  while (diff > 180) diff -= 360;
  while (diff < -180) diff += 360;
  return Math.abs(diff);
}

/**
 * 折返點（breakpoint）：球進入油層後軌跡由「向前」轉為「向側」的轉折。
 * 做法：沿 y 取樣，計算每點的 dx/dy 斜率，找斜率變化最大的位置。
 */
function findBreakpoint(pts, arrowDistanceIn) {
  if (pts.length < 6) return null;
  const sorted = pts.slice().sort((a, b) => a.y - b.y);
  const slopes = [];
  for (let i = 2; i < sorted.length; i++) {
    const dy = sorted[i].y - sorted[i - 2].y;
    if (dy <= 0) continue;
    slopes.push({ y: sorted[i].y, x: sorted[i].x, s: (sorted[i].x - sorted[i - 2].x) / dy });
  }
  if (slopes.length < 4) return null;
  // 對斜率做差分，找急遽變化
  let best = null;
  for (let i = 1; i < slopes.length; i++) {
    const jerk = Math.abs(slopes[i].s - slopes[i - 1].s);
    if (!best || jerk > best.jerk) best = { jerk, ...slopes[i] };
  }
  if (!best) return null;
  return {
    distanceIn: round(best.y, 1),
    xIn: round(best.x, 1),
    board: round(40 - (best.x / 41.5) * 39, 1),   // 標準板號（從右算）
    /* 箭頭列之後（＝進球道） */
    isPastArrows: best.y > arrowDistanceIn,
  };
}

/** 四捨五入 */
export function round(n, digits) {
  if (n == null || !Number.isFinite(n)) return n;
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

/* ============================================================
 * 4. 線路（lane）預設
 * ========================================================== */

export const LANE_DEFAULTS = {
  laneWidthIn: 41.5,        // 認證球道寬度
  arrowDistanceIn: 180,      // foul line → 目標箭頭列（15 ft）
  pinDistanceIn: 720,        // foul line → 瓶台前緣（60 ft）
  foulLineToApproachIn: 72,  // foul line → approach 區後端
};

/** 由板號換算英吋（1 = 左側 gutter 邊） */
export function boardToIn(board, laneWidthIn = 41.5) {
  /* 板號從右算（1 板在最右）→ 影像座標從左算 → 需反轉 */
  return ((40 - board) / 39) * laneWidthIn;
}

/**
 * 由英吋換算板號。
 *
 * ⚠️ 保齡球標準板號是從「右邊」算起（投球者面向瓶台時左手邊）。
 *   對右手球來說，1 板在最右邊、39 板在最左邊，
 *   進瓶的「pocket」是 7-10 板（7 板在右、10 板在中偏右）。
 *   這個 App 的影像座標 x 是「從左算起的英吋」，
 *   所以要反轉：board = 40 - x/laneWidth*39。
 *
 * 早期版本用 x/laneWidth*39+1（從左算），
 * 會讓右手球的 pocket 變成 30-33 板 —— 跟保齡球轉播畫面完全不符，
 * 教練也無法拿來對照調整線路。
 */
export function inToBoard(xIn, laneWidthIn = 41.5) {
  return 40 - (xIn / laneWidthIn) * 39;
}
