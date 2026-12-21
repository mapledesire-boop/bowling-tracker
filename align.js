/* align.js — 「對準球道」全螢幕輔助
 *
 * 需求（使用者）：
 *   「希望的是可以在影像中有斜線可以對準，應該會是梯形，
 *     在相機中有線框住球道範圍；此時不要看到其他選項，
 *     所以用彈出視窗放在最上層比較好」
 *
 * 設計：
 *   - 全螢幕 overlay（z-index 5000），開啟時蓋住整個 App 的其他選項。
 *   - 畫面上畫一個梯形：左右兩條是**斜線**（＝球道左右邊界），
 *     上下兩條是虛線，框住的就是球道範圍。
 *   - 梯形的兩條斜邊**由偵測到的真實球道邊界產生**：
 *     使用者一看就知道球道有沒有被完整拍進畫面、有沒有拍歪。
 *     偵測不到時退回預設模板（可以拖曳四個角微調）。
 *   - 四角可拖曳微調（不同手機、站位、角度都要能調），存進 localStorage。
 *
 * 座標系統（重要）：
 *   - guide 的四角：畫面正規化座標（0~1，相對於整個 overlay 畫面）
 *   - 偵測結果：影像像素座標（autoalign 的 240×N 縮圖）
 *   - 影片用 object-fit:cover，會裁邊 → 影像像素與畫面座標之間
 *     必須過 cover 轉換，否則框線會和實際畫面對不起來。
 */
import { detectLaneEdges } from './autoalign.js?v=2';

/* 預設梯形模板（畫面正規化座標）——偵測不到時使用
   近端 = 畫面下方（離相機近、foul line 端）→ 寬
   遠端 = 畫面上方（離相機遠、瓶台端）    → 窄 */
const DEFAULT_GUIDE = {
  nearL: { x: 0.10, y: 0.88 },
  nearR: { x: 0.90, y: 0.88 },
  farL:  { x: 0.31, y: 0.18 },
  farR:  { x: 0.69, y: 0.18 },
};

const STORE_KEY = 'bt_align_guide_v1';

/* 邊界偵測用的縮圖尺寸：寬固定 240，高度保持影片比例（避免拉伸失真） */
const DET_W = 240;

/* 梯形的上下緣在畫面上的位置 */
const NEAR_Y = 0.88;
const FAR_Y = 0.16;

export function loadGuide() {
  try {
    const g = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (g && g.nearL && g.nearR && g.farL && g.farR) {
      return {
        nearL: clampPt(g.nearL), nearR: clampPt(g.nearR),
        farL: clampPt(g.farL), farR: clampPt(g.farR),
        manual: !!g.manual,
      };
    }
  } catch {}
  const d = JSON.parse(JSON.stringify(DEFAULT_GUIDE));
  d.manual = false;
  return d;
}
export function saveGuide(g) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(g)); } catch {}
}
export function resetGuide() {
  const g = JSON.parse(JSON.stringify(DEFAULT_GUIDE));
  g.manual = false;
  saveGuide(g);
  return g;
}
function clampPt(p) {
  return {
    x: Math.min(1, Math.max(0, Number(p.x) || 0)),
    y: Math.min(1, Math.max(0, Number(p.y) || 0)),
  };
}

export class AlignGuide {
  /**
   * @param {object} opts
   *   video      — HTMLVideoElement（相機畫面）
   *   canvas     — 疊圖用的 canvas
   *   statusEl   — 狀態文字元素
   *   hintEl     — 提示文字元素
   */
  constructor(opts) {
    this.video = opts.video;
    this.canvas = opts.canvas;
    this.statusEl = opts.statusEl;
    this.hintEl = opts.hintEl;
    this.manual = loadGuide();   // 使用者手動調整過的四角
    this.guide = JSON.parse(JSON.stringify(this.manual));
    this.guide.manual = this.manual.manual;
    this.det = null;
    this.running = false;
    this.raf = 0;
    this.dragging = null;
    this.detCanvas = document.createElement('canvas');
    this.detCtx = this.detCanvas.getContext('2d', { willReadFrequently: true });
    this.detW = DET_W;
    this.detH = DET_W;
    this._lastCover = null;
    this._bindDrag();
  }

  /* ---------- 拖曳四角 ---------- */
  _bindDrag() {
    const cv = this.canvas;
    if (!cv || !cv.addEventListener) return;   // 無 DOM 環境（測試）時略過
    cv.style.pointerEvents = 'auto';
    cv.style.touchAction = 'none';
    const corners = () => [
      ['nearL', this.guide.nearL], ['nearR', this.guide.nearR],
      ['farL', this.guide.farL], ['farR', this.guide.farR],
    ];
    const pick = (nx, ny) => {
      let best = null, bd = 0.10;
      for (const [k, p] of corners()) {
        const d = Math.hypot(p.x - nx, p.y - ny);
        if (d < bd) { bd = d; best = k; }
      }
      return best;
    };
    const pos = ev => {
      const r = cv.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      return { x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.height };
    };
    cv.addEventListener('pointerdown', ev => {
      const p = pos(ev);
      if (!p) return;
      const k = pick(p.x, p.y);
      if (!k) return;
      this.dragging = k;
      try { cv.setPointerCapture(ev.pointerId); } catch {}
      ev.preventDefault();
    });
    cv.addEventListener('pointermove', ev => {
      if (!this.dragging) return;
      const p = pos(ev);
      if (!p) return;
      this.guide[this.dragging] = clampPt(p);
      ev.preventDefault();
    });
    const end = ev => {
      if (!this.dragging) return;
      this.dragging = null;
      /* 使用者動過 → 進入手動模式，之後不再被自動偵測覆蓋 */
      this.manual = {
        nearL: { ...this.guide.nearL }, nearR: { ...this.guide.nearR },
        farL: { ...this.guide.farL }, farR: { ...this.guide.farR },
        manual: true,
      };
      saveGuide(this.manual);
      try { cv.releasePointerCapture(ev.pointerId); } catch {}
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
  }

  /** 回到自動模式（梯形跟著偵測到的球道走） */
  reset() {
    this.manual = resetGuide();
    this.guide = JSON.parse(JSON.stringify(this.manual));
  }

  start() {
    if (this.running) return;
    this.running = true;
    this._loop();
  }
  stop() {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  _loop() {
    if (!this.running) return;
    this.raf = requestAnimationFrame(() => this._loop());
    this.draw();
    this._detect();
  }

  /* ---------- cover 轉換 ----------
     影片 object-fit:cover → 顯示時會裁掉一部分。
     回傳把「影片像素座標」映到「畫素座標」的函式。 */
  _cover(cw, ch) {
    const v = this.video;
    const vw = v && v.videoWidth ? v.videoWidth : 1;
    const vh = v && v.videoHeight ? v.videoHeight : 1;
    const vr = vw / vh, cr = cw / ch;
    let sx, sy, sw, sh;
    if (cr > vr) { sh = ch; sw = ch * vr; sx = (cw - sw) / 2; sy = 0; }
    else { sw = cw; sh = cw / vr; sx = 0; sy = (ch - sh) / 2; }
    return {
      sx, sy, sw, sh, vw, vh,
      PX: u => sx + (u / vw) * sw,
      PY: v => sy + (v / vh) * sh,
    };
  }

  /* ---------- 偵測真實球道邊界 ---------- */
  _detect() {
    const v = this.video;
    if (!v || v.readyState < 2 || !v.videoWidth) { this.det = null; return; }
    const detH = Math.max(40, Math.round(DET_W * v.videoHeight / v.videoWidth));
    if (this.detCanvas.width !== DET_W || this.detCanvas.height !== detH) {
      this.detCanvas.width = DET_W;
      this.detCanvas.height = detH;
      this.detW = DET_W;
      this.detH = detH;
    }
    try {
      const dc = this.detCtx;
      dc.drawImage(v, 0, 0, DET_W, detH);
      const data = dc.getImageData(0, 0, DET_W, detH).data;
      const gray = new Uint8ClampedArray(DET_W * detH);
      for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
        gray[i] = (data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114);
      }
      const edges = detectLaneEdges(gray, DET_W, detH, { yStart: 0.08, yEnd: 0.94 });
      this.det = (edges.left && edges.right) ? edges : null;
    } catch (e) {
      this.det = null;
    }
  }

  /* ---------- 由偵測結果產生梯形（畫面正規化座標） ----------
     左邊界線 → farL/nearL；右邊界線 → farR/nearR。 */
  _guideFromDet() {
    if (!this.det || !this._lastCover) return null;
    const { left, right } = this.det;
    const cov = this._lastCover;
    /* 畫面 y → 影像正規化 y → 偵測線在該處的 x → 畫面正規化 x */
    const screenXAt = (line, screenY) => {
      const vNorm = this._imgYForScreenY(screenY);
      if (vNorm == null) return null;
      const u = xAtY(line, vNorm * this.detH);
      if (u == null) return null;
      return this._screenX(u / this.detW);
    };
    const nearL = screenXAt(left.line, NEAR_Y);
    const nearR = screenXAt(right.line, NEAR_Y);
    const farL = screenXAt(left.line, FAR_Y);
    const farR = screenXAt(right.line, FAR_Y);
    if (nearL == null || nearR == null || farL == null || farR == null) return null;
    return {
      nearL: { x: nearL, y: NEAR_Y },
      nearR: { x: nearR, y: NEAR_Y },
      farL: { x: farL, y: FAR_Y },
      farR: { x: farR, y: FAR_Y },
    };
  }

  /** 球道是否完整落在畫面內（含少許邊界） */
  _fitResult(g) {
    const pts = [g.nearL, g.nearR, g.farL, g.farR];
    let inside = 0;
    for (const p of pts) {
      if (p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1) inside++;
    }
    /* 遠端太寬 → 可能是平行鏡頭或偵測到別的邊；近端窄於遠端 → 方向反了 */
    const nearW = g.nearR.x - g.nearL.x;
    const farW = g.farR.x - g.farL.x;
    const inverted = nearW > 0 && farW > 0 && nearW < farW * 0.9;
    return { inside, total: pts.length, inverted, nearW, farW };
  }

  /* 影像正規化 y（0~1）→ 畫面正規化 y（0~1） */
  _screenY(vNorm) {
    const r = this._lastCover;
    if (!r) return vNorm;
    const py = r.sy + vNorm * r.sh;
    return py / (r.ch || 1);
  }
  /* 影像正規化 x（0~1）→ 畫面正規化 x（0~1） */
  _screenX(uNorm) {
    const r = this._lastCover;
    if (!r) return uNorm;
    const px = r.sx + uNorm * r.sw;
    return px / (r.cw || 1);
  }
  /* 畫面正規化 y → 影像正規化 y（反推） */
  _imgYForScreenY(t) {
    const r = this._lastCover;
    if (!r || !r.sh) return t;
    const py = t * r.ch;
    const v = (py - r.sy) / r.sh;
    if (v < -0.2 || v > 1.2) return null;
    return Math.min(1, Math.max(0, v));
  }

  /* ---------- 繪圖 ---------- */
  draw() {
    const cv = this.canvas;
    const wrap = cv.parentElement;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(1, Math.round(rect.width * dpr));
    const ch = Math.max(1, Math.round(rect.height * dpr));
    if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
    const x = cv.getContext('2d');
    x.clearRect(0, 0, cw, ch);

    const cov = this._cover(cw, ch);
    this._lastCover = { ...cov, cw, ch };

    /* 梯形來源：使用者手動調整過 → 用手動的；否則用偵測到的真實球道 */
    const auto = this.manual.manual ? null : this._guideFromDet();
    if (auto) this.guide = { ...auto, manual: false };
    else if (!this.manual.manual) {
      this.guide = {
        nearL: { ...this.manual.nearL }, nearR: { ...this.manual.nearR },
        farL: { ...this.manual.farL }, farR: { ...this.manual.farR },
        manual: false,
      };
    }

    const g = this.guide;
    const P = p => ({ x: p.x * cw, y: p.y * ch });
    const nl = P(g.nearL), nr = P(g.nearR), fl = P(g.farL), fr = P(g.farR);

    /* 梯形半透明填色 */
    x.beginPath();
    x.moveTo(nl.x, nl.y); x.lineTo(fr.x, fr.y); x.lineTo(fl.x, fl.y); x.lineTo(nr.x, nr.y);
    x.closePath();
    x.fillStyle = 'rgba(34,211,238,.07)';
    x.fill();

    /* 內部斜線（斜紋，讓「框住範圍」更明顯） */
    x.save();
    x.clip();
    x.strokeStyle = 'rgba(34,211,238,.16)';
    x.lineWidth = 1.5;
    const step = Math.max(28, cw / 12);
    for (let d = -ch; d < cw + ch; d += step) {
      x.beginPath();
      x.moveTo(d, 0);
      x.lineTo(d + ch, ch);
      x.stroke();
    }
    x.restore();

    /* 梯形邊線：左右是「斜線」（球道左右邊界），上下虛線 */
    x.lineCap = 'round';
    x.strokeStyle = '#22d3ee';
    x.lineWidth = Math.max(3, cw / 130);
    x.shadowColor = 'rgba(34,211,238,.85)';
    x.shadowBlur = Math.max(6, cw / 60);
    x.beginPath(); x.moveTo(nl.x, nl.y); x.lineTo(fl.x, fl.y); x.stroke();
    x.beginPath(); x.moveTo(nr.x, nr.y); x.lineTo(fr.x, fr.y); x.stroke();

    x.shadowBlur = 0;
    x.setLineDash([12, 10]);
    x.lineWidth = Math.max(2, cw / 200);
    x.strokeStyle = 'rgba(34,211,238,.75)';
    x.beginPath(); x.moveTo(fl.x, fl.y); x.lineTo(fr.x, fr.y); x.stroke();
    x.beginPath(); x.moveTo(nl.x, nl.y); x.lineTo(nr.x, nr.y); x.stroke();
    x.setLineDash([]);

    /* 四角把手 */
    const hs = Math.max(7, cw / 46);
    for (const [p, label] of [[nl, '近左'], [nr, '近右'], [fl, '遠左'], [fr, '遠右']]) {
      x.fillStyle = '#22d3ee';
      x.beginPath(); x.arc(p.x, p.y, hs, 0, Math.PI * 2); x.fill();
      x.strokeStyle = '#06101f'; x.lineWidth = 2; x.stroke();
      x.fillStyle = 'rgba(255,255,255,.92)';
      x.font = `600 ${Math.max(11, cw / 34)}px sans-serif`;
      x.textAlign = 'center';
      x.fillText(label, p.x, p.y - hs - 6);
    }
    x.textAlign = 'left';

    /* 狀態 */
    const fit = this._fitResult(g);
    let cls = '', txt;
    if (!this.det) {
      txt = '正在偵測球道邊界…（看不到時請調整光線或角度）';
    } else if (fit.inverted) {
      cls = 'near'; txt = '方向不對 — 請把手機轉到球道另一側';
    } else if (fit.inside < fit.total) {
      cls = 'near'; txt = '球道沒拍完整 — 請把手機往後退一點';
    } else {
      cls = 'ok'; txt = '✅ 球道完整入鏡，可以開始量測';
    }
    if (this.statusEl) {
      this.statusEl.textContent = txt;
      this.statusEl.className = 'align-status' + (cls ? ' ' + cls : '');
    }
  }
}

/* 正規化座標的直線 a·x + b·y + c = 0 → 在 y 處的 x */
function xAtY(line, y) {
  if (!line || !line.length) return null;
  const [a, b, c] = line;
  if (Math.abs(a) < 1e-9) return null;
  return -(b * y + c) / a;
}
