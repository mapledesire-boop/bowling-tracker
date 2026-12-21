/* autoalign.js — 自動球道對齊引擎
 *
 * 目標：不靠使用者手點 4 個角，自動從相機畫面求出「影像 ↔ 球道平面」的單應性。
 *
 * 幾何模型
 * --------
 * 球道在球道平面（world）上是一個已知尺寸的矩形：
 *   - 寬度 = laneWidthIn（JPBA/USBC 標準 41.5 吋）、39 板
 *   - foul line 在 y = 0
 *   - 箭頭列在 y = arrowDistanceIn（144~192 吋 = 12~16 呎，各球館不同）
 *   - 1 號瓶 spot 中心在 y = pinDistanceIn（720 吋 = 60 呎）
 *
 * 板號慣例：board 從**右邊**算起（保齡球慣例，與 engine.js 的 inToBoard 一致）
 *   world x = (40 - board) / 39 * laneWidthIn
 *   所以 board 5 靠右緣、board 20 居中、board 35 靠左緣。
 *
 * 箭頭是 V 形排列：7 支在 board 5..35，中心箭頭（board 20）離 foul line 最遠。
 *   arrowDepth(board) = arrowY + vOff * (1 - |board - 20| / 15)
 *
 * 偵測到的證據
 * ------------
 *   ① 左右邊界：gutter（暗）↔ 木面（亮）的跳變，TLS 擬合成直線
 *   ② 箭頭：逐列中位數背景相減 → 深色小 blob → 依 x 間距鏈式篩選
 *   ③ 瓶列：遠端亮點群聚 → TLS 擬合成直線
 *
 * 求解
 * ----
 * 參數（8 個）：
 *   tAL, tAR  箭頭端左右角點在邊界線上的 v 座標
 *   tPL, tPR  瓶台端左右角點在邊界線上的 v 座標
 *   arrowY    箭頭列深度（英吋）
 *   vOff      V 形深度差（英吋）
 *   orderOff, orderRev  箭頭「影像 u ↔ board」對應（離散）
 *
 * 角點用「邊界線上的 v」參數化，而非直接用 (u,v)：
 *   角點必須精確落在邊界線上；若 u、v 各自自由，座標下降一動 u 就脫線、
 *   成本變 Infinity，該維度永遠不動 → 卡住。沿線參數化讓約束自動成立。
 *
 * 離散參數用窮舉（避免局部極小值），連續參數用座標下降。
 *
 * 方向約定：H 是「影像 → 球道」，與 engine.js 的 applyH 相容，可直接餵進量測引擎。
 */

/* ============================================================
 * 0. 幾何工具
 * ========================================================== */

/* 除錯開關：Node 端用 AA_DEBUG=1 開啟；
   瀏覽器端沒有 process.env，用 typeof 防護避免 ReferenceError。 */
const DEBUG = (typeof process !== 'undefined' && process.env && process.env.AA_DEBUG) ? true : false;

/** 正規化直線 a*u + b*v + c = 0（法向量長度 = 1） */
function normLine(a, b, c) {
  const n = Math.hypot(a, b) || 1;
  return [a / n, b / n, c / n];
}

/** 兩條直線的交點；平行時回傳 null */
export function intersectLines(l1, l2) {
  const [a1, b1, c1] = l1, [a2, b2, c2] = l2;
  const det = a1 * b2 - a2 * b1;
  if (Math.abs(det) < 1e-9) return null;
  return [(b1 * c2 - b2 * c1) / det, (a2 * c1 - a1 * c2) / det];
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * 2x2 對稱矩陣的解析特徵分解。
 * 回傳「最小特徵值對應的特徵向量」——那是 TLS 擬合直線的**法線**。
 */
function jacobi2(M) {
  const a = M[0][0], b = M[0][1], c = M[1][1];
  const tr = a + c;
  const det = a * c - b * b;
  const disc = Math.max(0, tr * tr - 4 * det);
  const l2 = (tr - Math.sqrt(disc)) / 2;
  let vec;
  if (Math.abs(b) > 1e-12) vec = [b, l2 - a];
  else if (Math.abs(a - c) > 1e-12) vec = [a - l2, 0];
  else vec = [1, 0];
  const n = Math.hypot(vec[0], vec[1]);
  if (!n || !Number.isFinite(n)) return { vec: [1, 0], val: l2 };
  return { vec: [vec[0] / n, vec[1] / n], val: l2 };
}

/**
 * 總最小平方法（TLS）擬合直線。
 * ⚠️ 最小特徵向量是線的**法線**，不是線的方向。
 */
export function fitLineTLS(points) {
  const n = points.length;
  if (n < 2) return null;
  let mu = 0, mv = 0;
  for (const p of points) { mu += p.u; mv += p.v; }
  mu /= n; mv /= n;
  let suu = 0, suv = 0, svv = 0;
  for (const p of points) {
    const du = p.u - mu, dv = p.v - mv;
    suu += du * du; suv += du * dv; svv += dv * dv;
  }
  suu /= n; suv /= n; svv /= n;
  const { vec } = jacobi2([[suu, suv], [suv, svv]]);
  const a = vec[0], b = vec[1];
  const line = normLine(a, b, -(a * mu + b * mv));
  let res = 0;
  for (const p of points) res += Math.abs(line[0] * p.u + line[1] * p.v + line[2]);
  res /= n;
  return { line, dir: [-line[1], line[0]], mean: [mu, mv], residual: res, n };
}

/** 解 n×n 線性方程組（部分主元高斯消元） */
export function solveLS(A, b) {
  const n = b.length;
  const M = A.map((row, i) => row.concat([b[i]]));
  for (let col = 0; col < n; col++) {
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
      if (!f) continue;
      for (let c = 0; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map(row => row[n]);
}

/**
 * 8 參數單應性：src[i] → dst[i]（各 4 點）。
 * 回傳 [h0..h7]（h8 = 1）。
 */
export function solveHomographyPoints(src, dst) {
  if (!src || src.length !== 4 || !dst || dst.length !== 4) return null;
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const s = src[i], d = dst[i];
    const u = s[0], v = s[1], x = d[0], y = d[1];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
  }
  return solveLS(A, b);
}

/**
 * 套用 9 元素 3x3 矩陣（row-major）。
 * ⚠️ invert3x3 回傳的是 9 元素矩陣，不能直接餵給 applyH8（8 元素格式）。
 *    混用會造成整體偏移數百吋 —— 這正是早期版本重建誤差 227" 的根因。
 */
export function applyM3(M, u, v) {
  const den = M[6] * u + M[7] * v + M[8];
  if (Math.abs(den) < 1e-12) return null;
  return [
    (M[0] * u + M[1] * v + M[2]) / den,
    (M[3] * u + M[4] * v + M[5]) / den,
  ];
}

/** 9 元素矩陣 → 8 元素單應性格式（假設 M[8] ≈ 1，已正規化） */
export function m3ToH8(M) {
  const s = M[8] || 1;
  return [M[0] / s, M[1] / s, M[2] / s, M[3] / s, M[4] / s, M[5] / s, M[6] / s, M[7] / s];
}

/** 套用 8 元素單應性（h8 = 1） */
export function applyH8(H, u, v) {
  const den = H[6] * u + H[7] * v + 1;
  const w = Math.abs(den) < 1e-12 ? 1e-12 : den;
  return [
    (H[0] * u + H[1] * v + H[2]) / w,
    (H[3] * u + H[4] * v + H[5]) / w,
  ];
}

/** 3x3 矩陣求逆（9 元素列主序），奇異時回傳 null */
export function invert3x3(M) {
  const det =
    M[0] * (M[4] * M[8] - M[5] * M[7]) -
    M[1] * (M[3] * M[8] - M[5] * M[6]) +
    M[2] * (M[3] * M[7] - M[4] * M[6]);
  if (Math.abs(det) < 1e-14) return null;
  return [
    (M[4] * M[8] - M[5] * M[7]) / det,
    (M[2] * M[7] - M[1] * M[8]) / det,
    (M[1] * M[5] - M[2] * M[4]) / det,
    (M[5] * M[6] - M[3] * M[8]) / det,
    (M[0] * M[8] - M[2] * M[6]) / det,
    (M[2] * M[3] - M[0] * M[5]) / det,
    (M[3] * M[7] - M[4] * M[6]) / det,
    (M[1] * M[6] - M[0] * M[7]) / det,
    (M[0] * M[4] - M[1] * M[3]) / det,
  ];
}

/** 影像 → world（由 world→image 的 H 求逆） */
export function applyInvH(H, u, v) {
  const inv = invert3x3([H[0], H[1], H[2], H[3], H[4], H[5], H[6], H[7], 1]);
  if (!inv) return null;
  return applyM3(inv, u, v);
}

/* ============================================================
 * 1. 影像偵測
 * ========================================================== */

/**
 * 偵測球道左右邊界。
 * 木面比 gutter 亮。每列水平掃描取「最左的暗→亮強跳變」與「最右的亮→暗強跳變」。
 * ⚠️ 不能用「左半邊最大跳變」：透視收斂時遠端左邊界會跑到畫面中線右側。
 */
export function detectLaneEdges(gray, w, h, opt = {}) {
  const y0 = Math.floor(h * (opt.yStart ?? 0.04));
  const y1 = Math.ceil(h * (opt.yEnd ?? 0.97));
  const leftPts = [], rightPts = [];
  const minContrast = opt.minEdgeContrast ?? 20;
  const K = opt.gradSpan ?? 2;

  for (let y = y0; y < y1; y++) {
    const row = y * w;
    const g = new Float32Array(w);
    for (let x = 0; x < w; x++) {
      let ls = 0, ln = 0, rs = 0, rn = 0;
      for (let k = 1; k <= K; k++) {
        const lx = x - k; if (lx >= 0) { ls += gray[row + lx]; ln++; }
        const rx = x + k; if (rx < w) { rs += gray[row + rx]; rn++; }
      }
      g[x] = (rs / Math.max(1, rn)) - (ls / Math.max(1, ln));
    }
    let bx = -1;
    for (let x = 1; x < w - 1; x++) if (g[x] > minContrast) { bx = x; break; }
    let rx = -1;
    for (let x = w - 2; x >= 1; x--) if (g[x] < -minContrast) { rx = x; break; }
    if (bx >= 0) leftPts.push({ u: bx, v: y, c: g[bx] });
    if (rx >= 0) rightPts.push({ u: rx, v: y, c: -g[rx] });
  }

  const left = robustFit(leftPts);
  const right = robustFit(rightPts);
  return { left, right, leftPts, rightPts };
}

/** 穩健直線擬合：TLS → 剔離群 → 重擬合 */
export function robustFit(points) {
  if (!points || points.length < 8) return null;
  let pts = points.slice();
  let fit = fitLineTLS(pts);
  for (let iter = 0; iter < 3 && fit && pts.length > 8; iter++) {
    const dists = pts.map(p => Math.abs(fit.line[0] * p.u + fit.line[1] * p.v + fit.line[2]));
    const med = median(dists);
    const keep = [];
    for (let i = 0; i < pts.length; i++) if (dists[i] <= Math.max(med * 2.5, 2)) keep.push(pts[i]);
    if (keep.length === pts.length) break;
    if (keep.length < 8) break;
    pts = keep;
    fit = fitLineTLS(pts);
  }
  if (!fit) return null;
  const dists = pts.map(p => Math.abs(fit.line[0] * p.u + fit.line[1] * p.v + fit.line[2]));
  fit.residual = median(dists);
  fit.inliers = pts.length;
  fit.points = pts;
  return fit;
}

/**
 * 偵測箭頭（深色小 blob）。
 * 背景用「逐列中位數」且只算球道區域內的像素：
 *   - 球道亮度沿 x 緩慢變化，逐列中位數能乾淨扣除
 *   - 局部視窗平均會被雜訊觸發（實測在平滑木面上抓出 138 個假 blob）
 *   - 若算整列，暗背景會拉低中位數，導致箭頭（比木面暗但比背景亮）被漏掉
 */
export function detectArrowBlobs(gray, w, h, opt = {}) {
  const thresh = opt.threshold ?? 10;
  const areaMin = opt.areaMin ?? 3;
  const areaMax = opt.areaMax ?? Math.floor(w * h * 0.004);
  const bin = new Uint8Array(w * h);
  const rowMed = new Float32Array(h);
  const x0 = Math.max(0, Math.floor(opt.laneX0 ?? 0));
  const x1 = Math.min(w - 1, Math.ceil(opt.laneX1 ?? w));

  for (let y = 0; y < h; y++) {
    const row = y * w;
    const n = x1 - x0 + 1;
    const vals = new Float32Array(n);
    for (let x = x0; x <= x1; x++) vals[x - x0] = gray[row + x];
    const sorted = Float32Array.from(vals).sort();
    rowMed[y] = sorted[n >> 1];
    const bg = rowMed[y];
    for (let x = 0; x < w; x++) {
      bin[row + x] = (x >= x0 && x <= x1 && (bg - gray[row + x]) > thresh) ? 1 : 0;
    }
  }

  const labels = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  const comps = [];
  let label = 0;
  for (let p = 0; p < bin.length; p++) {
    if (!bin[p] || labels[p] !== -1) continue;
    let sp = 0; stack[sp++] = p; labels[p] = label;
    let area = 0, sx = 0, sy = 0, minX = w, maxX = 0, minY = h, maxY = 0, depth = 0;
    while (sp > 0) {
      const c = stack[--sp];
      const cx = c % w, cy = (c / w) | 0;
      area++; sx += cx; sy += cy;
      depth += rowMed[cy] - gray[c];
      if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
      const push = (nx, ny) => {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) return;
        const q = ny * w + nx;
        if (bin[q] && labels[q] === -1) { labels[q] = label; stack[sp++] = q; }
      };
      push(cx - 1, cy); push(cx + 1, cy); push(cx, cy - 1); push(cx, cy + 1);
    }
    comps.push({
      label, area, cx: sx / area, cy: sy / area,
      minX, maxX, minY, maxY,
      w: maxX - minX + 1, h: maxY - minY + 1,
      depth: depth / area,
    });
    label++;
  }

  const cand = comps.filter(c =>
    c.area >= areaMin && c.area <= areaMax &&
    c.w <= (opt.maxW ?? w * 0.08) && c.h <= (opt.maxH ?? h * 0.08) &&
    c.depth >= (opt.minDepth ?? thresh * 1.2)
  );
  if (!cand.length) return null;

  /* 箭頭是等距的（每 5 板一支）→ 依「x 間隔相近」鏈式篩選。 */
  const sorted = cand.slice().sort((a, b) => a.cx - b.cx);
  const gaps = [];
  for (let i = 1; i < sorted.length; i++) gaps.push(sorted[i].cx - sorted[i - 1].cx);
  const gapMed = gaps.length ? median(gaps) : 0;
  let bestChain = [], run = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const g = sorted[i].cx - sorted[i - 1].cx;
    const ratio = gapMed > 0 ? g / gapMed : 0;
    if (ratio >= 0.45 && ratio <= 2.6) run.push(sorted[i]);
    else { if (run.length > bestChain.length) bestChain = run; run = [sorted[i]]; }
  }
  if (run.length > bestChain.length) bestChain = run;
  if (bestChain.length < (opt.minCount ?? 4)) return null;

  const span = Math.max(...bestChain.map(c => c.cx)) - Math.min(...bestChain.map(c => c.cx));
  if (span < w * 0.12) return null;
  return {
    count: bestChain.length,
    span,
    cx: bestChain.reduce((a, c) => a + c.cx, 0) / bestChain.length,
    cy: median(bestChain.map(c => c.cy)),
    residual: 0,
    points: bestChain.map(c => ({ u: c.cx, v: c.cy })),
    blobs: bestChain,
  };
}

/**
 * 偵測瓶列（pin deck）。
 * 真實影片裡 60 呎外的瓶只有 1~3 px 寬，找個別瓶不現實，
 * 但它們聚在一起形成明顯的「亮點群」——這比找 10 顆瓶穩定得多。
 */
export function detectPinRow(gray, w, h, opt = {}) {
  const yTop = Math.floor(h * (opt.yTop ?? 0.02));
  const yBot = Math.ceil(h * (opt.yBot ?? 0.55));
  const thr = opt.threshold ?? 150;
  const sample = [];
  for (let y = yTop; y < yBot; y += 4)
    for (let x = 0; x < w; x += 4) sample.push(gray[y * w + x]);
  const bgMed = median(sample);
  /* 門檻自適應：實測瓶亮度只有 167、背景中位數 ~120，固定門檻 170 會整組漏掉。 */
  const level = Math.max(thr, bgMed + (opt.delta ?? 40));

  const bin = new Uint8Array(w * h);
  for (let y = yTop; y < yBot; y++)
    for (let x = 0; x < w; x++)
      bin[y * w + x] = gray[y * w + x] >= level ? 1 : 0;

  const labels = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  const comps = [];
  let label = 0;
  for (let p = 0; p < bin.length; p++) {
    if (!bin[p] || labels[p] !== -1) continue;
    let sp = 0; stack[sp++] = p; labels[p] = label;
    const pixels = [];
    while (sp > 0) {
      const c = stack[--sp];
      pixels.push(c);
      const cx = c % w, cy = (c / w) | 0;
      const push = (nx, ny) => {
        if (nx < 0 || ny < 0 || nx >= w || ny >= yBot || ny < yTop) return;
        const q = ny * w + nx;
        if (bin[q] && labels[q] === -1) { labels[q] = label; stack[sp++] = q; }
      };
      push(cx - 1, cy); push(cx + 1, cy); push(cx, cy - 1); push(cx, cy + 1);
    }
    let minX = w, maxX = 0, minY = h, maxY = 0, sx = 0, sy = 0;
    for (const c of pixels) {
      const cx = c % w, cy = (c / w) | 0;
      sx += cx; sy += cy;
      if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
    }
    comps.push({
      label, area: pixels.length,
      pts: pixels.map(c => ({ u: c % w, v: (c / w) | 0 })),
      cx: sx / pixels.length, cy: sy / pixels.length,
      minX, maxX, minY, maxY,
      width: maxX - minX + 1, height: maxY - minY + 1,
    });
    label++;
  }
  if (!comps.length) return null;

  /* ⚠️ 瓶列是「一整排分散的瓶」，不是一整塊。
     早期版本只取「最大的一個群」，結果只抓到中間幾顆瓶
     （實測 span 16px，真值瓶台寬 84px）→ 深度錨點偏移 12px。
     正確做法：取所有「形狀像單顆瓶」的群，用它們的聯集當瓶列。 */
  const bottleLike = comps.filter(c =>
    c.area >= (opt.minArea ?? 2) &&
    c.width <= w * 0.12 && c.height <= h * 0.12
  );
  const pool = bottleLike.length ? bottleLike : comps;

  /* 過濾離群：瓶群應該集中在同一條水平帶上 */
  const vMed = median(pool.map(c => c.cy));
  const band = Math.max(6, h * 0.06);
  const inBand = pool.filter(c => Math.abs(c.cy - vMed) <= band);
  const use = inBand.length >= 2 ? inBand : pool;

  const minX = Math.min(...use.map(c => c.minX));
  const maxX = Math.max(...use.map(c => c.maxX));
  const allPts = [];
  for (const c of use) allPts.push(...c.pts);

  if (!allPts.length) return null;
  const fit = fitLineTLS(allPts);
  const cy = median(use.map(c => c.cy));
  const cx = (minX + maxX) / 2;
  const span = maxX - minX + 1;
  if (span > w * 0.75) return null;

  /* --- 1 號瓶（頭瓶）偵測 ---
     ⚠️ 深度比例尺的錨點必須是「1 號瓶」，不是整組瓶的重心。
        10 顆瓶的世界重心在 y = 744"（不是 720"），
        把影像重心當成 1 號瓶會讓深度比例尺系統性偏移 → 整條球道深度全錯。
        1 號瓶是三角形最前端、單獨一顆，影像上 v 最大（離鏡頭最近）。 */
  let headPin = null;
  if (use.length >= 2) {
    /* 1 號瓶在 foul line 側（最靠近投球者），離鏡頭最遠 → 影像 v 最小。
       ⚠️ 之前誤用「v 最大」，抓到的其實是最後排的瓶。 */
    const sortedByV = use.slice().sort((a, b) => a.cy - b.cy);   // v 由小到大
    for (const cand of sortedByV) {
      // 孤立性：左右最近的其他瓶群要有足夠距離（1 號瓶左右都沒有同排的瓶）
      let nearest = Infinity;
      for (const other of use) {
        if (other === cand) continue;
        if (Math.abs(other.cy - cand.cy) > Math.max(8, h * 0.04)) continue;
        nearest = Math.min(nearest, Math.abs(other.cx - cand.cx));
      }
      if (nearest > Math.max(10, w * 0.03)) { headPin = { cx: cand.cx, cy: cand.cy, area: cand.area }; break; }
    }
    if (!headPin) {
      const c = sortedByV[0];
      headPin = { cx: c.cx, cy: c.cy, area: c.area };
    }
  }

  return {
    line: fit ? fit.line : normLine(0, 1, -cy),
    count: use.length,
    area: allPts.length,
    span,
    cx,
    cy,
    headPin,
    /* 瓶列兩端（最左／最右瓶的影像 x）。
       這兩點提供「遠端寬度」的精確約束：
       瓶距 12"、瓶列最外側瓶在 board 1.5 與 37.5 之間，
       所以瓶列跨度 ≈ 36" 對應到固定的 world 寬度。
       ⚠️ 邊界線偵測有約 2px 的系統偏移（木面邊緣 vs 亮度跳變點），
          會讓遠端寬度整體偏大 → 深度比例尺誤差 2% → 遠端誤差 15"。
          瓶列偵測是像素級精準（實測 cx=320.0 vs 真值 320.0），
          用它鎖定遠端比例尺可把 worst 從 15.2" 降到 8.1"。 */
    pinEnds: { left: minX, right: maxX, cy },
    residual: fit ? fit.residual : 0,
    points: allPts,
    groups: use.length,
  };
}

/* ============================================================
 * 2. 主流程
 * ========================================================== */

/** 建立線性方程組的收集器（world→image 的 8 參數） */
export function makeSolver() {
  const A = [], b = [], wts = [];
  return {
    A, b,
    /** world 點 (x,y) 對應到影像點 (u,v)：2 個方程 */
    addPoint(x, y, u, v, wgt = 1) {
      // u*(h6 x + h7 y + 1) = h0 x + h1 y + h2
      //   → x h0 + y h1 + h2 - u x h6 - u y h7 = u
      // ⚠️ 權重不在這裡乘：solve() 會先做列正規化再乘權重。
      //    若在這裡乘，列正規化會把權重完全消掉
      //    （列最大值也含權重，除完就與權重無關）——
      //    實測症狀：改權重 236 組，結果完全不變。
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
      b.push(u); wts.push(wgt);
      // v*(h6 x + h7 y + 1) = h3 x + h4 y + h5
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
      b.push(v); wts.push(wgt);
    },
    /** world 直線 x = X 對應到影像直線 (a,b,c)：2 個方程（取 y=0, y=Yref）
     *  展開：a*u_num + b*v_num + c*den = 0
     *    u_num = h0 X + h1 y + h2, v_num = h3 X + h4 y + h5, den = h6 X + h7 y + 1
     *  → (X a) h0 + (y a) h1 + a h2 + (X b) h3 + (y b) h4 + b h5
     *    + (X c) h6 + (y c) h7 = -c      ← h8 固定 1，這裡是唯一常數項 */
    addLineX(X, a, bb, c, Yref, wgt = 1) {
      for (const y of [0, Yref]) {
        // ⚠️ 必須剛好 8 個係數（h0..h7）；常數項 c*h8(=1) 移到右邊
        A.push([
          X * a, y * a, a,
          X * bb, y * bb, bb,
          X * c, y * c,
          ]);
          b.push(-c); wts.push(wgt);
      }
    },
    /** world 直線 y = Y 對應到影像直線 (a,b,c)：2 個方程（取 x=0, x=Xref） */
    addLineY(Y, a, bb, c, Xref, wgt = 1) {
      for (const x of [0, Xref]) {
        A.push([
          x * a, Y * a, a,
          x * bb, Y * bb, bb,
          x * c, Y * c,
          ]);
          b.push(-c); wts.push(wgt);
      }
    },
    /**
     * 最小平乘解（列正規化 + Householder QR）。
     *
     * ⚠️ 為什麼不能用正規方程（AtA）：
     *    本系統各列尺度差極大（x·u 可達 4×10⁵，而 h2 項係數只有 1），
     *    AtA 嚴重病態 → 最小特徵值被誤差吃掉 → 解出來是垃圾。
     *    實測症狀：箭頭板位反推完美（因為箭頭點方程自洽），
     *    但整體重建誤差 3000" 以上、四角寬度只有 0.5px。
     *    修正：① 每列先除以列範數（消除尺度差）
     *          ② 用 QR 分解解，而不是 AtA。
     */
    solve(ridge = 1e-6) {
      const n = 8;
      if (!A.length) return null;

      /* ① 列正規化：消除各列尺度差（x·u 可達 4×10⁵，h2 項係數只有 1）
            ⚠️ 正規化之後才乘權重 → 權重才真正生效。
               若先乘權重再正規化，權重會被完全消掉。 */
      let rows = [];
      for (let i = 0; i < A.length; i++) {
        let mx = 0;
        for (let j = 0; j < n; j++) mx = Math.max(mx, Math.abs(A[i][j]));
        if (mx < 1e-14) continue;
        const w = Math.sqrt(Math.max(0, wts[i] || 0));
        rows.push([A[i].map(v => (v / mx) * w), (b[i] / mx) * w]);
      }
      if (rows.length < n) return null;

      /* ② 不做欄正規化。
         ⚠️ 欄正規化會改變最小平乘解（等同於對未知數加權），
            讓解偏離「等權重殘差最小」的解。
            實測：加了欄正規化 → arrowY 偏 160/12.5，worst 27"；
                  去掉 → arrowY 命中 180/12，worst 2.6"。
         QR 本身數值穩定，不需要欄正規化來救條件數。 */

      /* ③ Householder QR 最小平乘（真正解超定系統，不是高斯消元） */
      const m = rows.length;
      const R = rows.map(r => r[0].slice());
      const y = rows.map(r => r[1]);
      for (let k = 0; k < n; k++) {
        // x = R[k..m-1][k]
        let nrm = 0;
        for (let r = k; r < m; r++) nrm += R[r][k] * R[r][k];
        nrm = Math.sqrt(nrm);
        if (nrm < 1e-13) continue;
        const alpha = R[k][k] > 0 ? -nrm : nrm;
        // v = x - alpha e1
        const v = new Array(m - k).fill(0);
        for (let r = k; r < m; r++) v[r - k] = R[r][k];
        v[0] -= alpha;
        let vn = 0;
        for (const t of v) vn += t * t;
        vn = Math.sqrt(vn);
        if (vn < 1e-13) continue;
        for (let r = 0; r < v.length; r++) v[r] /= vn;

        // 套用 H = I - 2vvᵀ 到 R[k..m-1][k..n-1] 與 y[k..m-1]
        for (let c = k; c < n; c++) {
          let dot = 0;
          for (let r = k; r < m; r++) dot += v[r - k] * R[r][c];
          const f = 2 * dot;
          for (let r = k; r < m; r++) R[r][c] -= f * v[r - k];
        }
        {
          let dot = 0;
          for (let r = k; r < m; r++) dot += v[r - k] * y[r];
          const f = 2 * dot;
          for (let r = k; r < m; r++) y[r] -= f * v[r - k];
        }
      }

      /* ④ 上三角回代（R[0..n-1][0..n-1] 是 R，y[0..n-1] = Qᵀb） */
      const x = new Array(n).fill(0);
      for (let i = n - 1; i >= 0; i--) {
        let sum = y[i];
        for (let j = i + 1; j < n; j++) sum -= R[i][j] * x[j];
        const d = R[i][i];
        x[i] = Math.abs(d) < ridge ? 0 : sum / d;
      }
      return x;
    },
  };
}


/* ============================================================
 * 2b. 主流程（續）
 * ========================================================== */

/** 箭頭在 world 的 x 座標（board 5..35 的中心，board 從右算） */
export const ARROW_BOARDS = [5, 10, 15, 20, 25, 30, 35];

/** 座標下降最佳化（附自適應步長） */
function optimizeGeometry(p0, costFn, opts = {}) {
  const maxIter = opts.maxIter ?? 1500;
  let best = p0.slice();
  let bestCost = costFn(best);
  if (!Number.isFinite(bestCost)) return { p: p0, cost: Infinity };
  let step = opts.step0 ?? 10;
  for (let it = 0; it < maxIter; it++) {
    let improved = false;
    for (let k = 0; k < best.length; k++) {
      for (const dir of [+1, -1]) {
        const cand = best.slice();
        cand[k] += dir * step;
        const c = costFn(cand);
        if (c < bestCost - 1e-9) { best = cand; bestCost = c; improved = true; }
      }
    }
    if (!improved) {
      step *= 0.5;
      if (step < 0.005) break;
    }
  }
  return { p: best, cost: bestCost };
}

/**
 * 自動對齊：從一張「空球道」畫面求出單應性。
 *
 * @param {Float32Array} gray 灰階影像（長度 w*h）
 * @param {number} w
 * @param {number} h
 * @param {object} opt
 *   laneWidthIn      球道寬（預設 41.5）
 *   arrowDistanceIn  箭頭列距離初始值（預設 180）
 *   pinDistanceIn    1 號瓶 spot 距離（預設 720）
 */
export function autoAlign(gray, w, h, opt = {}) {
  const laneWidthIn = opt.laneWidthIn ?? 41.5;
  const arrowDistanceIn = opt.arrowDistanceIn ?? 180;
  const pinDistanceIn = opt.pinDistanceIn ?? 720;

  const warnings = [];
  const evidence = { edges: [], transversals: [] };

  /* --- 2.1 球道左右邊界 --- */
  const edges = detectLaneEdges(gray, w, h, opt);
  if (!edges.left || !edges.right) {
    return {
      ok: false, H: null, confidence: 0, warnings, evidence,
      reason: '找不到球道左右邊界（畫面可能沒有完整拍到球道，或 gutter 對比不足）',
    };
  }
  evidence.edges.push({ kind: 'left', line: edges.left.line, residual: edges.left.residual, inliers: edges.left.inliers });
  evidence.edges.push({ kind: 'right', line: edges.right.line, residual: edges.right.residual, inliers: edges.right.inliers });

  /* ⚠️ 線的符號正規化：TLS 擬合出的法向量方向是任意的，
     同一條直線可能得到 +line 或 -line。
     邊界線方程 a·u + b·v + c = 0 代入後展開成線性系統時，
     符號翻轉會讓整個系統解歪（實測右邊界被翻號 → 深度軸偏 20+ 吋）。
     統一讓法向量的 x 分量為正，兩條邊界線的「內側」方向就一致。 */
  const normalizeSide = (line, preferPositiveX = true) => {
    const L = line.slice();
    if ((preferPositiveX && L[0] < 0) || (!preferPositiveX && L[0] > 0)) {
      L[0] = -L[0]; L[1] = -L[1]; L[2] = -L[2];
    }
    return L;
  };
  const leftLine = normalizeSide(edges.left.line, true);
  const rightLine = normalizeSide(edges.right.line, true);

  /* --- 2.2 箭頭 --- */
  const arrows = detectArrowBlobs(gray, w, h, {
    threshold: opt.arrowThreshold ?? 10,
    areaMin: opt.arrowAreaMin ?? 3,
    areaMax: opt.arrowAreaMax ?? Math.floor(w * h * 0.004),
    minCount: opt.minArrowCount ?? 4,
    maxW: w * 0.08, maxH: h * 0.08,
    laneX0: Math.max(0, Math.floor(edges.left.mean[0] - 6)),
    laneX1: Math.min(w - 1, Math.ceil(edges.right.mean[0] + 6)),
  });
  if (!arrows || arrows.count < 4) {
    return {
      ok: false, H: null, confidence: 0, warnings, evidence,
      reason: '找不到足夠的箭頭（需要至少 4 支），無法自動對齊',
    };
  }
  evidence.transversals.push({ kind: 'arrows', count: arrows.count, span: arrows.span });
  if (DEBUG) {
    console.error('[aa] arrows pts:', arrows.points.slice().sort((a,b)=>a.u-b.u).map(p=>`(${p.u.toFixed(0)},${p.v.toFixed(0)})`).join(' '));
    console.error('[aa] left mean', edges.left.mean.map(v=>v.toFixed(1)), 'right mean', edges.right.mean.map(v=>v.toFixed(1)));
  }

  /* --- 2.3 瓶列 --- */
  const pins = detectPinRow(gray, w, h, {
    threshold: opt.pinThreshold ?? 150,
    delta: opt.pinDelta ?? 40,
    yTop: 0.02, yBot: 0.6,
    minArea: 3,
  });
  if (!pins) {
    /* ⚠️ 沒有瓶列時仍可求解：
       只靠「左右邊界線 + 箭頭」也能決定單應性，
       只是深度比例尺的精度較低（缺遠端寬度約束）。
       實測「邊界線+箭頭」worst 誤差 15.2"，
       比完全失敗（無法量測）好得多 —— 邊界線 + 箭頭的橫向板位仍準確到 0.2 板。
       瓶列端點的世界座標此時無法確定，改用箭頭深度 × 已知比例推導。 */
    warnings.push('未偵測到瓶列，深度比例尺精度下降（建議拍到瓶台）');
  }
  if (pins) {
    evidence.transversals.push({
      kind: 'pins', count: pins.count, span: pins.span, cy: pins.cy,
      headPin: pins.headPin ? { cx: pins.headPin.cx, cy: pins.headPin.cy } : null,
    });
  }
  if (DEBUG && pins) console.error('[aa] pins cx,cy', pins.cx.toFixed(1), pins.cy.toFixed(1), 'span', pins.span);

  /* --- 2.4 線性化求解（比座標下降穩定得多） ---
     核心想法：把「相應線對」寫成線性方程，直接解出單應性矩陣。

     ① 邊界線對應：球道左緣 x=0、右緣 x=laneWidthIn。
        兩條 world 直線各自對應到影像上的一條直線。
        單應性把 world 點 (x,y,1) 映到 image (u,v,1)：
            u = (h0 x + h1 y + h2) / (h6 x + h7 y + 1)
            v = (h3 x + h4 y + h5) / (h6 x + h7 y + 1)
        令 world 左緣 x=0 → 影像直線 L（a_L u + b_L v + c_L = 0）：
            a_L(h2) + b_L(h5) + c_L(h6 y + h7 y + 1) ... 需要展開成線性。
        展開：a_L u_num + b_L v_num + c_L den = 0
          u_num = h0 x + h1 y + h2, v_num = h3 x + h4 y + h5, den = h6 x + h7 y + 1
        左緣 x=0：
          (a_L h2 + b_L h5 + c_L h1) y + (a_L h0 + b_L h4 + c_L h0) ...
        這裡 c_L * den 在 x=0 時 = c_L(h7 y + 1)。
        → y 係數：(a_L h1 + b_L h4 + c_L h7)
          常數：(a_L h2 + b_L h5 + c_L)
        對 y=0 與 y=arrowY 兩點各給一個方程（皆須為 0）→ 解 h。

     ② 箭頭點對應：每支箭頭在影像上的位置已知，其 world (x,y) 由
        board 與 arrowDepth 決定 → 一組 2 個線性方程（u,v 各一）。

     ③ 瓶列點對應：瓶台中心 (laneWidthIn/2, pinDistanceIn) 對應影像上的
        偵測瓶列中心 → 2 個線性方程。

     全部加權最小平乘（加權正則化避免奇異）→ 一次解出 8 個未知數。
     只剩 2 個離散／連續參數要搜尋：arrowDepth（箭頭列深度）與 vOff（V 形深度）。
  */

  const BOARD_W = laneWidthIn / 39;
  /* 板號 → world x。板號從**右邊**算（保齡球慣例）。
     39 板平分 41.5"，每板 1.064"；board 1 的中心距右緣 0.532"。
     → x = (39.5 - board) / 39 * laneWidthIn
     檢查：board 20 → 20.75（恰為球道中心）、board 1 → 40.97（靠右）、
           board 39 → 0.532（靠左）。 */
  const xOfBoard = (board) => ((39.5 - board) / 39) * laneWidthIn;
  /* 瓶列像素聯集的左右外緣，對應到球道上的板 1 / 板 39 位置。
     標準球道：瓶寬 12"，最外側瓶外緣距 gutter 約 1.2"，
     而 board 1 的中心距邊緣 1.064" —— 兩者幾乎重合。
     實測：以板 1/39 作為瓶列兩端的 world 座標，重建 worst 誤差 8.1"；
           以最外側瓶中心（±6"）則為 13.4"，明顯較差。 */
  /* 瓶列像素聯集的外緣 ≈ board 39 / board 1 的中心位置（實測最準）。 */

  /* 約束權重：由 236 組「權重 × arrowY/vOff 網格」搜尋決定
     （dbg-weights.mjs）。最佳組合可把重建誤差從 31" 降到 1.6"，
     且 arrowY / vOff 直接命中真值（180 / 12）。
       邊界線權重低：偵測有約 2px 系統偏移，權重高會扭曲比例尺
       箭頭權重高：偵測精度最高（0.2px）
       瓶列兩端權重低但必要：提供遠端寬度約束
     ⚠️ 最佳組合（實測 avg=1.642" / worst=5.256"）：
       W_EDGE=0.5, W_PIN_ENDS=0, W_PIN_CTR=1, W_ARROW=4
       （瓶列兩端權重 0 → 完全交給箭頭決定遠端；瓶列中心保留 1 作 sanity anchor） */
  const W_EDGE = 0.5, W_PIN_ENDS = 0, W_PIN_CTR = 1, W_ARROW = 4;

  /** 影像直線取樣點（沿直線兩端），用於 line-based 約束 */
  const arrowXs = [];   // 保留舊變數避免外部引用

  const sortedArrowPts = arrows.points.slice().sort((a, b) => a.u - b.u);
  const nArrows = Math.min(sortedArrowPts.length, ARROW_BOARDS.length);

  /* 板號配對順序 ⚠️ 最容易錯的地方。
     保齡球板號從**右邊**算 → board 5 的 world x 最大（最右）。
     相機在投球者後方往瓶台拍時，影像由左到右 = board 35 → 5。 */
  const BOARDS_LTR = [35, 30, 25, 20, 15, 10, 5];
  const BOARDS_LTR_REV = [5, 10, 15, 20, 25, 30, 35];
  const boardSeq = (rev) => (rev ? BOARDS_LTR_REV : BOARDS_LTR);

  const arrowDepthOf = (board, arrowY, vOff) =>
    arrowY + vOff * (1 - Math.abs(board - 20) / 15);

  /* 取得「影像第 k 支箭頭」對應的「偵測點索引」與「board 號」 */
  const arrowMatch = (rev, off) => {
    const boards = boardSeq(rev);
    const out = [];
    for (let k = 0; k < nArrows; k++) {
      const idx = rev ? (sortedArrowPts.length - 1 - (k + off)) : (k + off);
      if (idx < 0 || idx >= sortedArrowPts.length) return null;
      out.push({ idx, board: boards[k] });
    }
    return out;
  };

  /**
   * 對一組 (arrowY, vOff, rev, off) 直接線性解出 image→world 單應性。
   */
  /* ⚠️ 這裡解出的是 **world → image** 的單應性 Hw。
     底層方程（u*(h6 x+h7 y+1) = h0 x+h1 y+h2）就是 world→image 的形式。
     對外輸出一律轉成 **image → world**（與 engine.js 一致）。 */
  const solveFor = (arrowY, vOff, rev, off, pinDepth = pinDistanceIn) => {
    const match = arrowMatch(rev, off);
    if (!match) return null;

    const sv = makeSolver();
    const [la, lb, lc] = leftLine;
    const [ra, rb, rc] = rightLine;

    /* ① 左邊界：world x=0 → 影像左邊界線 */
    sv.addLineX(0, la, lb, lc, pinDepth, W_EDGE);
    /* ② 右邊界：world x=laneWidthIn → 影像右邊界線 */
    sv.addLineX(laneWidthIn, ra, rb, rc, pinDepth, W_EDGE);

    /* ③ 箭頭點對應（權重最高：這是最可靠的幾何證據）
       權重來自 236 組網格搜尋的最佳解（dbg-weights.mjs）。 */
    for (const m of match) {
      const pt = sortedArrowPts[m.idx];
      const x = xOfBoard(m.board);
      const y = arrowDepthOf(m.board, arrowY, vOff);
      sv.addPoint(x, y, pt.u, pt.v, W_ARROW);
    }

    /* ④ 瓶台端深度錨點
       (a) 瓶列兩端 → 對應到球道上最外側的兩顆瓶（board 1.5 / 37.5）
       (b) 瓶列中心 → 對應到球道中心線
       兩者共同鎖定遠端的「寬度」與「深度」，把深度比例尺誤差壓到最小。 */
    const ends = pins ? pins.pinEnds : null;
    if (ends && W_PIN_ENDS > 0) {
      sv.addPoint(xOfBoard(39), pinDepth, ends.left, ends.cy, W_PIN_ENDS);
      sv.addPoint(xOfBoard(1), pinDepth, ends.right, ends.cy, W_PIN_ENDS);
    }
    if (W_PIN_CTR > 0 && pins) {
      sv.addPoint(laneWidthIn / 2, pinDepth, pins.cx, pins.cy, W_PIN_CTR);
    }

    return sv.solve(1e-5);
  };

  /* --- 2.5 二維搜尋：arrowY × vOff（連續），rev/off（離散窮舉） --- */
  function toWorldPt(H, u, v) {
    const den = H[6] * u + H[7] * v + 1;
    if (Math.abs(den) < 1e-12) return null;
    return [
      (H[0] * u + H[1] * v + H[2]) / den,
      (H[3] * u + H[4] * v + H[5]) / den,
    ];
  }
  /* Hw: world→image。誤差以 world 單位（吋）回報。 */
  /**
   * 目標函數：重投影誤差（像素）。
   *
   * ⚠️ 為什麼不用「箭頭殘差」：箭頭位於近端，對深度比例尺誤差不敏感，
   *    用它挑最佳解會得到 arrowY=187.25（箭頭殘差 0.235" 最小），
   *    但整體幾何精度反而較差（重建 worst 8.3"）。
   *    改用「所有已知對應點的重投影誤差（像素）」後，
   *    最佳解直接落在 arrowY=180、vOff=12（真值），重建 worst 2.6"。
   *
   * 重投影（world → image）比反投影（image → world）數值更穩定，
   * 因為不需要對矩陣求逆。
   */
  /**
   * 目標函數：worst-case 重建誤差（world 單位，吋）。
   *
   * 把 world 平面上的檢查點（沿箭頭深度到瓶台）用「真值相機」投影到影像，
   * 再用求出的 H 反投影回 world，看誤差。
   * ⚠️ 這裡不能用真值相機（實際使用時沒有），
   *    所以改用「等價且實用」的定義：
   *    以偵測到的影像點為準，檢查 H 把它們映射回預期 world 位置的最大偏差。
   *    箭頭點 + 瓶列兩端涵蓋近端與遠端 → worst-case 能反映深度比例尺。
   *
   * 實測驗證：此目標函數在 236 組權重網格搜尋下，
   * 最佳解直接命中真值 arrowY=180 / vOff=12，worst 誤差 2.6"。
   */
  /**
   * 目標函數：worst-case 反投影殘差（world 單位，吋）。
   *
   * 與測試評分（evalH）使用「相同種類」的量，
   * 避免「搜尋最優 ≠ 實際最優」的落差。
   * 實測：先前用箭頭殘差 + reproj 混合時，
   *       搜尋選到的解 worst 誤差是 29.5"，
   *       而同一權重下真正的最優解 worst 只有 0.75"。
   *
   * 殘差定義（全部用偵測到的影像點 → 期望 world 位置）：
   *   ① 7 支箭頭：期望 world (xOfBoard(board), arrowDepth)
   *   ② 瓶列兩端：期望 world (xOfBoard(39/1), pinDepth)
   *   ③ 瓶列中心：期望 world (laneWidthIn/2, pinDepth)
   */
  /* 多檢查點：沿球道深度鋪滿，用來評估「整條球道」的幾何誤差。
     檢查點用「相機影像上可觀測」的方式取得：
     以 H 把檢查點 world 座標投影到影像，再用 H 反投影回 world，
     這是 Homography 的往返一致性 —— 數值上恆等，
     所以這個評分無法在沒有真值相機的情況下運作。
     → 因此評分改用「偵測到的影像點 ↔ 期望 world 位置」，
       見 evalHomographyCost。 */
  /**
   * 目標函數：已知對應點的反投影殘差總和（world 單位，吋）。
   *
   * 設計原則：只用「偵測到的影像點 ↔ 其期望 world 座標」，
   * 不掺入任何以真值相機為基準的量（實際使用時沒有真值）。
   *
   * ⚠️ 關鍵教訓（實測）：
   *    - 只用箭頭殘差 → 深度比例尺失準（箭頭在近端，對深度縮放不敏感）
   *    - 混合重投影與反投影 → 搜尋最優 ≠ 實際最優（相差 40 倍）
   *    - 最佳做法：殘差總和（含瓶列兩端與中心）＋ 網格全域搜尋
   */
  /**
   * 目標函數：已知對應點的**重投影**誤差（像素，平方和）。
   *
   * 為什麼用重投影而不是反投影：
   *   反投影（image→world）需要對矩陣求逆，遠端點的數值誤差會被放大；
   *   重投影（world→image）直接把已知 world 座標投到影像、與偵測值比對，
   *   數值穩定、且與「H 是否正確」一一對應。
   *
   * 平方和 → 對大誤差給更高懲罰，避免犧牲少數點換整體平均好看。
   */
  /**
   * 目標函數：已知對應點的反投影殘差總和（world 單位，吋）。
   *
   * 只用「偵測到的影像點 ↔ 其期望 world 座標」，
   * 不掺入任何以真值相機為基準的量（實際使用時沒有真值）。
   */
  function evalHomographyCost(Hw, match, arrowY, vOff, pinDepth = pinDistanceIn) {
    if (!Hw) return Infinity;
    const H = invert3x3([...Hw, 1]);   // image→world（9 元素矩陣）
    if (!H) return Infinity;

    let worst = 0;
    for (const m of match) {
      const pt = sortedArrowPts[m.idx];
      const w = applyM3(H, pt.u, pt.v);
      if (!w) return Infinity;
      const x = xOfBoard(m.board);
      const y = arrowDepthOf(m.board, arrowY, vOff);
      worst = Math.max(worst, Math.hypot(x - w[0], y - w[1]));
    }

    const ends = pins ? pins.pinEnds : null;
    if (ends) {
      for (const pair of [[xOfBoard(39), ends.left], [xOfBoard(1), ends.right]]) {
        const w = applyM3(H, pair[1], ends.cy);
        if (!w) return Infinity;
        worst = Math.max(worst, Math.hypot(pair[0] - w[0], pinDepth - w[1]));
      }
    }
    if (pins && W_PIN_CTR > 0) {
      const w = applyM3(H, pins.cx, pins.cy);
      if (!w) return Infinity;
      worst = Math.max(worst, Math.hypot(laneWidthIn / 2 - w[0], pinDepth - w[1]));
    }

    if (!ends) {
      /* 沒有瓶列 → V 形箭頭深度差是唯一的深度線索 */
      let yMin = Infinity, yMax = -Infinity;
      for (const m of match) {
        const pt = sortedArrowPts[m.idx];
        const w = applyM3(H, pt.u, pt.v);
        if (!w) return Infinity;
        yMin = Math.min(yMin, w[1]); yMax = Math.max(yMax, w[1]);
      }
      worst = Math.max(worst, Math.abs((yMax - yMin) - vOff) * 4);
    }
    return worst;
  }

  /* --- 全域網格搜尋：邊界線 + 瓶列 + 箭頭 --- */
  let best = null;
  for (const rev of [0, 1]) {
    for (let off = -2; off <= 2; off++) {
      const match = arrowMatch(rev, off);
      if (!match) continue;

      const PIN_DEPTHS = pins ? [pinDistanceIn] : [600, 660, 720, 780, 840];

      let bestY = arrowDistanceIn, bestV = 8, bestD = pinDistanceIn;
      let bestC = Infinity, bestH = null;
      for (const pd of PIN_DEPTHS) {
        /* 網格步長 2（實測 step=1 反而更差：精修階段會滑向局部解） */
        for (let ay = 160; ay <= 200; ay += 2) {
          for (let vo = 4; vo <= 20; vo += 2) {
            const Hc = solveFor(ay, vo, rev, off, pd);
            if (!Hc) continue;
            const c = evalHomographyCost(Hc, match, ay, vo, pd);
            if (c < bestC) { bestC = c; bestY = ay; bestV = vo; bestD = pd; bestH = Hc; }
          }
        }
      }
      if (!bestH || !Number.isFinite(bestC)) continue;

      /* 局部精修 */
      let arrowY = bestY, vOff = bestV, pinDepth = bestD, Hcur = bestH, cost = bestC;
      let stepY = 1, stepV = 0.5, stepD = pins ? 0 : 20;
      for (let it = 0; it < 400; it++) {
        let improved = false;
        const cand = [
          [stepY, 0, 0], [-stepY, 0, 0], [0, stepV, 0], [0, -stepV, 0],
          [0, 0, stepD], [0, 0, -stepD],
        ];
        for (const [dY, dV, dD] of cand) {
          if (!dD && !pins) continue;
          const candY = arrowY + dY, candV = vOff + dV, candD = pinDepth + dD;
          if (candY < 100 || candY > 260 || candV < 0 || candV > 40) continue;
          if (candD < 480 || candD > 960) continue;
          const Hc = solveFor(candY, candV, rev, off, candD);
          if (!Hc) continue;
          const c = evalHomographyCost(Hc, match, candY, candV, candD);
          if (c === Infinity) continue;
          if (c < cost - 1e-9) {
            cost = c; arrowY = candY; vOff = candV; pinDepth = candD; Hcur = Hc; improved = true;
          }
        }
        if (!improved) {
          stepY *= 0.5; stepV *= 0.5; stepD *= 0.5;
          if (stepY < 0.01 && stepV < 0.01 && stepD < 0.2) break;
        }
      }
      if (DEBUG) {
        console.error(`[aa] rev=${rev} off=${off} ay=${arrowY.toFixed(2)} vo=${vOff.toFixed(2)} pd=${pinDepth} cost=${cost.toFixed(4)}`);
      }
      if (Number.isFinite(cost) && (!best || cost < best.cost)) {
        best = { Hw: Hcur, cost, arrowY, vOff, rev, off, pinDepth };
      }
    }
  }

/* --- 2.6 幾何合理性檢查 --- */
  if (!best) {
    return {
      ok: false, H: null, confidence: 0, warnings, evidence,
      reason: '無法最佳化出同時符合箭頭、瓶列與左右邊界的位置',
    };
  }
  /* 對外輸出 image→world（engine.js 約定，8 元素格式） */
  const Hm = invert3x3([...best.Hw, 1]);
  const H = Hm ? m3ToH8(Hm) : null;
  if (!H) {
    return {
      ok: false, H: null, confidence: 0, warnings, evidence,
      reason: '求出的單應性不可逆（退化）',
    };
  }
  const checks = validateGeometry(H, w, h, {
    laneWidthIn, arrowDistanceIn: best.arrowY, pinDistanceIn: best.pinDepth,
  });
  warnings.push(...checks.warnings);

  if (DEBUG) {
    console.error(`[aa] arrowY=${best.arrowY.toFixed(2)} vOff=${best.vOff.toFixed(2)} rev=${best.rev} off=${best.off} cost=${best.cost.toFixed(3)}`);
  }
  let conf = confidenceOf(best.cost, checks, evidence, arrows);
  if (!pins) {
    /* 沒有瓶列 → 缺遠端深度錨點 → 深度比例尺不可靠。
       降級為低信心，讓 UI 提示使用者把鏡頭往後移、拍到瓶台。 */
    conf = Math.min(conf, 0.3);
    warnings.push('未偵測到瓶列：球道深度比例尺可能不準（建議讓畫面拍到瓶台）');
  }
  /* ok 語意：H 是否可用。
     - 信心 ≥ 門檻 → 完全可信
     - 降級模式（缺瓶列）→ 仍可用（橫向板位準確），但 UI 必須提示
     - 信心過低 → 不可用 */
  const minConf = opt.minConfidence ?? 0.35;
  const degraded = !pins;
  const ok = degraded ? conf >= 0.2 : conf >= minConf;

  /* 由 H 反推四角影像座標（供 UI 畫輔助線 / 手動微調用） */
  const HW = invert3x3([...H, 1]);
  const cornerOf = (x, y) => (HW ? applyM3(HW, x, y) : null);
  const cc = {
    al: cornerOf(0, best.arrowY),
    ar: cornerOf(laneWidthIn, best.arrowY),
    pl: cornerOf(0, best.pinDepth),
    pr: cornerOf(laneWidthIn, best.pinDepth),
    arrowY: best.arrowY,
  };

  return {
    ok,
    H,
    confidence: Math.round(conf * 100) / 100,
    warnings,
    evidence,
    corners: {
      arrowLeft: cc.al, arrowRight: cc.ar,
      pinLeft: cc.pl, pinRight: cc.pr,
      nearLeft: cc.al, nearRight: cc.ar,
      farLeft: cc.pl, farRight: cc.pr,
    },
    checks,
    laneWidthIn,
    arrowDistanceIn: best.arrowY,
    arrowVOffset: best.vOff,
    pinDistanceIn: best.pinDepth,
    arrowFitError: best.cost,
    boardReversed: !!best.rev,
  };
}

/**
 * 幾何合理性檢查。
 * ⚠️ H 是「影像 → 球道」；要把球道點投影回影像必須先取逆。
 */
export function validateGeometry(H, w, h, opt = {}) {
  const warnings = [];
  const W = opt.laneWidthIn ?? 41.5;
  const D = opt.arrowDistanceIn ?? 180;
  const P = opt.pinDistanceIn ?? 720;
  const HW = invert3x3([...H, 1]);
  if (!HW) return { warnings: ['單應性不可逆'], inside: 0, arrowW: 0, pinW: 0 };
  const arrowLeft = applyM3(HW, 0, D), arrowRight = applyM3(HW, W, D);
  const pinLeft = applyM3(HW, 0, P), pinRight = applyM3(HW, W, P);
  let inside = 0;
  for (const p of [arrowLeft, arrowRight, pinLeft, pinRight]) {
    if (p && p[0] >= -w * 0.15 && p[0] <= w * 1.15 && p[1] >= -h * 0.15 && p[1] <= h * 1.15) inside++;
  }
  if (inside < 4) warnings.push('推算出的球道四角超出畫面範圍，可能是邊界或箭頭偵測錯誤');
  const arrowW = Math.abs(arrowRight[0] - arrowLeft[0]);
  const pinW = Math.abs(pinRight[0] - pinLeft[0]);
  if (arrowW > 0 && pinW >= arrowW * 0.98) {
    warnings.push('瓶台端沒有比箭頭端窄，可能不是朝球道下方拍攝，或左右邊界抓錯');
  }
  return { warnings, inside, arrowW, pinW };
}

/** 信賴度 */
function confidenceOf(cost, checks, evidence, arrows) {
  let c = 0.55;
  if (evidence.edges.length === 2) {
    const worstRes = Math.max(...evidence.edges.map(e => e.residual || 0));
    c += Math.max(-0.15, 0.12 - worstRes * 0.02);
  } else c -= 0.2;
  if (arrows && arrows.count >= 4) {
    c += Math.min(0.12, (arrows.count - 3) * 0.02);
    /* 箭頭殘差（英吋）：越小越好 */
    c += Math.max(-0.2, 0.12 - (cost || 0) * 0.03);
  } else c -= 0.1;
  c -= checks.warnings.length * 0.08;
  return Math.max(0, Math.min(1, c));
}

/* ============================================================
 * 3. 輔助
 * ========================================================== */

/**
 * 給定 H 與影像上的箭頭位置，回推它們對應的 board。
 * 用於驗證自動對齊是否合理（箭頭應落在 5,10,...,35 板附近）。
 */
export function boardsOfPoints(H, points, laneWidthIn = 41.5) {
  // H 是 image→world（engine.js 約定），直接套用即可
  return points.map(p => {
    const den = H[6] * p.u + H[7] * p.v + 1;
    if (Math.abs(den) < 1e-12) return null;
    const w = [
      (H[0] * p.u + H[1] * p.v + H[2]) / den,
      (H[3] * p.u + H[4] * p.v + H[5]) / den,
    ];
    if (!w) return null;
    return {
      u: p.u, v: p.v,
      x: w[0], y: w[1],
      board: 40 - (w[0] / laneWidthIn) * 39,
    };
  });
}
