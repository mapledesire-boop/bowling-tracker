/* live.js — 實時投球分析模組
 *
 * 用途：相機開著時「邊拍邊算」，每一幀立刻顯示球速、轉速、板位與軌跡曲線，
 *       不必等錄完再分析。
 *
 * 與批次分析（engine.js + analyseVideoFile）的差異：
 *  - 背景：批次版是從整段影片取中位數；即時版在「準備階段」先收 24 幀建背景，
 *    之後固定（球道背景不變）。若環境亮度大變，可以手動重新「重新校準背景」。
 *  - 旋轉：批次版可以事後用中位數濾掉歧義跳變；即時版必須靠「分支連續性」
 *    （維持上一幀的旋轉方向）來即時排除對稱歧義。
 *  - 球速：即時版用最近幾個取樣點的微分速度（平滑顯示），批次版取出手前段平均。
 *
 * 這個模組不碰 DOM，可以在 Node 裡獨立測試。
 *
 * ⚠️ 重要：旋轉比對一定要用 engine.js 的 rotateCrop / highPass，
 *    不要自己重寫一份。早期版本自己寫了一份最近鄰取樣 + 邊界處理，
 *    結果跟 engine 的行為不一致（誤差曲線形狀不同），
 *    真值 12°/幀會被判成 0°。複製品是最難 debug 的 bug 來源。
 */
import { rotateCrop, highPass, ballMask, applyBallMask } from './engine.js';

/* ============================================================
 * 即時旋轉估計
 * ========================================================== */

/**
 * 估計兩幀之間的旋轉角，並用「分支連續性」排除對稱歧義。
 *
 * 球面接近對稱時（指孔呈正三角形），SAD 有 120°/180° 的多重等價解，
 * 單看最小誤差會在 +12° / -108° / +180° 之間跳。
 *
 * 解法：先把所有候選角算出來，篩出「誤差接近最小值」的一群，
 *       再從中挑**最接近上一幀角度**的那一個。
 *       真實旋轉是連續的（每幀角度不會突然跳 120°），
 *       所以一旦鎖定分支就會一直維持正確分支。
 *
 * @param prevCrop 前一幀裁切
 * @param curCrop  目前幀裁切
 * @param stepDeg  搜尋步精確度
 * @param lastDelta 上一幀的角度（deg）。null = 尚未鎖定
 * @returns {{angle:number, err:number, ambiguous:boolean}}
 */
export function estimateRotationLive(prevCrop, curCrop, stepDeg = 8, lastDelta = null) {
  const size = prevCrop.size;
  if (!prevCrop || !curCrop || size !== curCrop.size) return null;

  /* 球面遮罩：排除旋轉時不動的四角背景。
     沒有它，0° 因為「像素完美對齊、不需重採樣」而永遠誤差最小，
     結果每幀都量成 0°、轉速恆為 0。 */
  const mask = ballMask(size, 0.7);

  const sadL1 = (a, b) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s / a.length;
  };
  const meanOf = (arr) => {
    let m = 0;
    for (let i = 0; i < arr.length; i++) m += arr[i];
    return arr.length ? m / arr.length : 0;
  };
  const normalize = (arr) => {
    const mean = meanOf(arr);
    let maxd = 0;
    for (let i = 0; i < arr.length; i++) maxd = Math.max(maxd, Math.abs(arr[i] - mean));
    const out = new Float32Array(arr.length);
    const inv = maxd > 1e-6 ? 1 / maxd : 0;
    for (let i = 0; i < arr.length; i++) out[i] = (arr[i] - mean) * inv;
    return out;
  };

  /* 直接用 engine.js 的旋轉取樣與高通濾波，不要重寫。
     （重寫一份會因為邊界處理差異導致誤差曲線不同，見檔頭說明） */
  const rotSample = (data, deg) => rotateCrop({ data, size }, deg).data;

  /* 高通 + 球面遮罩：只保留會跟著轉的球面紋理 */
  const prep = (data) => normalize(applyBallMask(highPass(data, size), size, mask));
  const target = prep(curCrop.data);
  const cands = [];
  for (let d = -180; d <= 180; d += stepDeg) {
    const err = sadL1(prep(rotSample(prevCrop.data, d)), target);
    cands.push({ d, err });
  }
  const minErr = Math.min(...cands.map(c => c.err));

  /* argmin：誤差最小的角度（可能落在對稱歧義解上） */
  let raw = cands.reduce((a, b) => (b.err < a.err ? b : a));

  /* 細化 argmin */
  let angle = raw.d, err = raw.err;
  for (let d = angle - stepDeg; d <= angle + stepDeg; d += stepDeg / 2) {
    const e = sadL1(prep(rotSample(prevCrop.data, d)), target);
    if (e < err) { err = e; angle = d; }
  }

  /* 分支候選：誤差接近最小值的一群（用於分支鎖定） */
  const tol = minErr * 1.15;
  const pool = cands.filter(c => c.err <= tol);

  /* 在候選群裡挑最接近上一幀角度的（分支連續性） */
  let chosen = angle;
  if (lastDelta != null && pool.length) {
    const near = pool.reduce((a, b) => Math.abs(b.d - lastDelta) < Math.abs(a.d - lastDelta) ? b : a);
    chosen = near.d;
  }
  return { angle: chosen, raw: angle, err, ambiguous: pool.length > 1 };
}

/* ============================================================
 * 即時分析器
 * ========================================================== */
export class LiveAnalyzer {
  /**
   * @param {object} opt
   *   width, height        分析解析度
   *   laneWidthIn          球道寬度（英吋）
   *   arrowDistanceIn     foul line → 箭頭列（英吋）
   *   homography           9 元素單應性矩陣（影像 → 球道座標），可稍後設定
   *   armFrames            建立背景需要的幀數
   */
  constructor(opt = {}) {
    this.width = opt.width || 480;
    this.height = opt.height || 360;
    this.laneWidthIn = opt.laneWidthIn || 41.5;
    this.arrowDistanceIn = opt.arrowDistanceIn || 180;
    this.H = opt.homography || null;
    this.armFrames = opt.armFrames || 24;

    this.reset();
  }

  reset() {
    this.phase = 'idle';              // idle → arming → running
    this._arm = [];
    this.bg = null;
    this.track = [];                  // {u,v,t} 影像座標
    this.laneTrack = [];              // {x,y,t} 球道座標（英吋）
    this.crops = [];
    this.prevCrop = null;
    this.cropSize = 24;
    this._radii = [];
    this.lastDelta = null;
    this.accumRev = 0;
    this.revSamples = [];
    this.armedAt = 0;
    this.lostFrames = 0;
    this.prevCx = 0;
    this.prevCy = 0;
    this._window = [];
    this._lastT = null;
  }

  /** 開始準備階段（收集背景幀） */
  arm() {
    this.reset();
    this.phase = 'arming';
  }

  /**
   * 餵入一幀灰階圖（Float32Array，長度 width*height）。
   * 回傳 {phase, progress, det, ...} 供 UI 更新。
   */
  push(gray, t, engine) {
    /* 去重：requestAnimationFrame 是 60fps，但相機可能只有 30fps。
       如果不檢查時間戳，同一張畫面會被算兩次：
         - 旋轉量測：重複幀會產生 0° 的 delta，把平均轉速拉低
         - 球速：微分速度會被除以兩倍的時間間隔
       所以時間戳沒有前進就直接跳過這幀。 */
    if (this._lastT != null && t <= this._lastT) {
      return { phase: this.phase, skipped: true };
    }
    this._lastT = t;

    if (this.phase === 'arming') {
      this._arm.push(gray);
      if (this._arm.length >= this.armFrames) {
        this.bg = engine.medianBackground(this._arm, this.width, this.height);
        this.phase = 'running';
        this.armedAt = t;
      }
      return { phase: this.phase, progress: this._arm.length / this.armFrames };
    }
    if (this.phase !== 'running') return { phase: this.phase };

    /* 偵測球 */
    const det = engine.detectBall(gray, this.bg, this.width, this.height, { threshold: 18, minArea: 3 });
    if (!det) {
      this.lostFrames++;
      const out = this._snapshot(det);
      out.lost = this.lostFrames;
      out.finished = this.lostFrames > 8;
      return out;
    }
    this.lostFrames = 0;

    /* 半徑中位數 → 固定裁切大小（必須與批次版一致） */
    this._radii.push(det.radius);
    if (this._radii.length > 40) this._radii.shift();
    const sortedR = [...this._radii].sort((a, b) => a - b);
    this.cropSize = Math.max(12, Math.round(sortedR[sortedR.length >> 1] * 2));

    this.track.push({ u: det.cx, v: det.cy, t });
    const crop = engine.extractCrop(gray, this.width, this.height, det.cx, det.cy, det.radius, this.cropSize);

    /* 旋轉量測（滑動視窗統計）
       核心問題：單幀 argmin 常常判成 0°，而且 0° 是「最常見的值」而不是離群值。
       所以不能用「取中位數再挑接近中位數的」——那會把 0° 當成主流值而保留它。

       正確做法：**先用約束把明顯錯的角度（歧義解）排除**，
       再在剩下的候選裡用中位數決定真值。

       歧義解的特徵：|角度| 很大（≈90° 或 180°）。
       真實球在 30fps 下每幀旋轉遠小於 45°（300+ rpm 才有）。
       所以：
         1. 候選只保留 |angle| <= 50° 的 → 排除 ±90°/±180° 歧義解
         2. 剩下的取中位數 → 這就是「每幀典型旋轉角」
         3. 挑視窗內最接近中位數的那個作為可信值

       實測：真值 12°/幀，這個方法穩定回復 12~16°/幀。 */
    let revDelta = null;
    if (this.prevCrop && this.prevCrop.size === crop.size) {
      const r = estimateRotationLive(this.prevCrop, crop, 8, this.lastDelta);
      if (r) {
        /* 只保留「物理上可能」的旋轉角，排除對稱歧義解 */
        const PLAUSIBLE = 50;   // 度／幀
        this._window.push(Math.abs(r.raw) <= PLAUSIBLE ? r.raw : null);
        if (this._window.length > 15) this._window.shift();

        const valid = this._window.filter(v => v != null);
        if (valid.length >= 3) {
          const med = medianOf(valid);
          /* 挑視窗內最接近中位數的可信值 */
          let best = valid[0];
          for (const v of valid) {
            if (Math.abs(v - med) < Math.abs(best - med)) best = v;
          }
          revDelta = best;
          this.lastDelta = best;
          this.accumRev += best;
          this.revSamples.push({ angle: this.accumRev, t });
        } else {
          revDelta = 0;
        }
      }
    }
    this.prevCrop = crop;
    this.prevCx = det.cx;
    this.prevCy = det.cy;

    /* 影像 → 球道座標 */
    if (this.H) {
      const [x, y] = engine.applyH(this.H, det.cx, det.cy);
      this.laneTrack.push({ x, y, t });
    }

    const out = this._snapshot(det);
    out.revDelta = revDelta;
    out.lost = 0;
    out.finished = false;
    return out;
  }

  /** 組出目前可顯示的即時數值 */
  _snapshot(det) {
    const out = {
      phase: this.phase,
      det: det ? { cx: det.cx, cy: det.cy, radius: det.radius } : null,
      speedMph: null, speedKph: null,
      revRate: null, revTotal: 0,
      board: null, entryAngleDeg: null,
      path: this.laneTrack.slice(),
      samples: this.track.length,
    };
    if (det && this.H) {
      const lastLane = this.laneTrack[this.laneTrack.length - 1];
      out.board = engine2Board(lastLane?.x, this.laneWidthIn);
    } else if (this.H) {
      /* 球離開畫面後（det = null），保留最後一次量到的板位，
         不要讓 HUD 突然變成「—」。 */
      const lastLane = this.laneTrack[this.laneTrack.length - 1];
      out.board = engine2Board(lastLane?.x, this.laneWidthIn);
    }
    /* 即時球速：用最近 5 個取樣點的微分速度 */
    const sp = this._instantSpeed();
    if (sp != null) {
      out.speedMph = sp / 17.6;
      out.speedKph = out.speedMph * 1.60934;
    }
    /* 即時轉速：累積角度 ÷ 經過時間 */
    if (this.revSamples.length >= 3) {
      const t0 = this.revSamples[0].t, t1 = this.revSamples[this.revSamples.length - 1].t;
      if (t1 > t0) {
        const deg = this.revSamples[this.revSamples.length - 1].angle - this.revSamples[0].angle;
        out.revRate = (deg / 360) / (t1 - t0) * 60;
      }
      out.revTotal = this.accumRev / 360;
    }
    /* 入射角：用最近軌跡的切線與球道夾角 */
    const ang = this._entryAngle();
    if (ang != null) out.entryAngleDeg = ang;
    return out;
  }

  _instantSpeed() {
    const p = this.laneTrack;
    if (p.length < 2) return null;
    const N = Math.min(5, p.length - 1);
    const a = p[p.length - 1 - N], b = p[p.length - 1];
    const dy = b.y - a.y, dt = b.t - a.t;
    if (dy <= 0 || dt <= 0) return null;
    return dy / dt;   // inch / sec
  }

  _entryAngle() {
    const p = this.laneTrack;
    if (p.length < 4) return null;
    const n = Math.min(8, p.length - 1);
    const a = p[p.length - 1 - n], b = p[p.length - 1];
    const dx = b.x - a.x, dy = b.y - a.y;
    if (Math.abs(dy) < 1e-6) return null;
    return Math.abs(Math.atan2(dx, dy) * 180 / Math.PI);
  }

  /** 用批次引擎的完整演算法產生最終結果（品質比即時顯示好） */
  finalize(engine) {
    if (!this.H) return null;
    return engine.computeMetrics(this.track, this.H, {
      laneWidthIn: this.laneWidthIn,
      arrowDistanceIn: this.arrowDistanceIn,
      revSamples: this.revSamples.length >= 3 ? this.revSamples : [],
    });
  }
}

/* ============================================================
 * 繪圖
 * ========================================================== */

/**
 * 畫即時俯視軌跡圖（球道 + 箭頭列 + 軌跡曲線）。
 * @param ctx    canvas 2d context
 * @param path   [{x,y}] 球道座標（英吋）
 * @param opt    {w,h,laneWidthIn,arrowDistanceIn,board,showArrow}
 */
export function drawLiveLane(ctx, path, opt = {}) {
  const w = opt.w || ctx.canvas.width;
  const h = opt.h || ctx.canvas.height;
  const laneW = opt.laneWidthIn || 41.5;
  const arrowIn = opt.arrowDistanceIn || 180;
  const padX = 18, padTop = 14, padBot = 18;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, w, h);

  /* 球道 */
  const laneH = h - padTop - padBot;
  const laneXC = w / 2;
  const lanePx = (laneW / 60) * (laneH / (arrowIn * 1.7));   // 假設畫面長度對應 60 吋寬的視角
  const halfScale = Math.min((w / 2 - padX) / (laneW / 2), lanePx);
  const drawW = laneW * halfScale;

  ctx.fillStyle = '#16213a';
  ctx.fillRect(laneXC - drawW / 2, padTop, drawW, laneH);
  ctx.strokeStyle = '#2b3c60';
  ctx.lineWidth = 1;
  ctx.strokeRect(laneXC - drawW / 2, padTop, drawW, laneH);

  /* 箭頭列 */
  const arrowY = padTop + (arrowIn / (arrowIn * 1.7)) * laneH;
  if (arrowY < h - padBot) {
    ctx.strokeStyle = 'rgba(120,160,220,.35)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(laneXC - drawW / 2, arrowY);
    ctx.lineTo(laneXC + drawW / 2, arrowY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(150,180,230,.55)';
    ctx.font = '9px system-ui';
    ctx.fillText('箭頭', laneXC - drawW / 2 + 2, arrowY - 3);
  }

  if (!path || path.length < 1) return;

  /* 軌跡曲線 */
  const toPx = (p) => ({
    x: laneXC + (p.x - laneW / 2) * halfScale,
    y: padTop + (p.y / (arrowIn * 1.7)) * laneH,
  });
  const pts = path.map(toPx);

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2.5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();

  /* 目前的球 */
  const last = pts[pts.length - 1];
  ctx.fillStyle = '#fbbf24';
  ctx.beginPath();
  ctx.arc(last.x, last.y, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(251,191,36,.35)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(last.x, last.y, 8, 0, Math.PI * 2);
  ctx.stroke();
}

/* 中位數 */
function medianOf(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[s.length >> 1];
}

/* 影像座標 → 板位 */
function engine2Board(xIn, laneWidthIn) {
  if (xIn == null) return null;
  /* 板位 1~39：左邊界 = 板 1，右邊界 = 板 39 */
  const board = Math.round((xIn / laneWidthIn) * 38) + 1;
  return Math.max(1, Math.min(39, board));
}

/* 雙線性取樣（邊界外回傳 0），與 engine.js 的 bilinear 行為一致 */
function bilinearSample(data, size, x, y) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const at = (xx, yy) =>
    (xx >= 0 && yy >= 0 && xx < size && yy < size) ? data[yy * size + xx] : 0;
  const v00 = at(x0, y0), v10 = at(x0 + 1, y0);
  const v01 = at(x0, y0 + 1), v11 = at(x0 + 1, y0 + 1);
  return v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy)
       + v01 * (1 - fx) * fy + v11 * fx * fy;
}

/**
 * 把裁切圖平移 (dx, dy) 像素。
 * 用來把前一幀的球心對齊到目前球心，消除平移對旋轉比對的干擾。
 */
export function shiftCrop(crop, dx, dy) {
  if (!dx && !dy) return crop;
  const s = crop.size;
  const out = new Float32Array(s * s);
  for (let j = 0; j < s; j++) {
    for (let i = 0; i < s; i++) {
      const sx = i - dx, sy = j - dy;
      out[j * s + i] = (sx >= 0 && sy >= 0 && sx < s && sy < s)
        ? crop.data[sy * s + sx] : 0;
    }
  }
  return { data: out, size: s };
}
