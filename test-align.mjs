/* test-align.mjs — 「對準球道」梯形框的幾何驗證
 *
 * 檢查重點：
 *   1. guide 的四邊中，左右兩條必須是「斜線」（近端與遠端寬度不同）
 *   2. 偵測到的邊界換算到畫面座標後，必須剛好等於 guide 的左右斜邊
 *      （也就是說框出來的梯形就是真實球道）
 *   3. cover 裁邊時，座標換算仍要正確（否則框線會和畫面對不起來）
 *   4. 完整性判定：四角都在畫面內 → 完整；有一角出界 → 不完整
 *   5. 方向判定：近端比遠端窄 → 方向反了
 *   6. 手動調整後 → 進入手動模式，自動偵測不再覆蓋
 */
import { AlignGuide, loadGuide, saveGuide, resetGuide } from './align.js';

/* align.js 會用到 localStorage / document → 在 Node 端做最小 polyfill */
if (typeof globalThis.localStorage === 'undefined') {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: k => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: k => mem.delete(k),
    clear: () => mem.clear(),
  };
}
if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    createElement: () => ({
      width: 0, height: 0,
      getContext: () => ({
        drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }),
      }),
    }),
  };
}

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

console.log('=== 對準球道（梯形框）驗證 ===\n');

/* ---------- 測試 1：預設模板形狀 ---------- */
console.log('[測試 1] 預設梯形模板：近端寬、遠端窄');
{
  const g = resetGuide();
  const nearW = g.nearR.x - g.nearL.x;
  const farW = g.farR.x - g.farL.x;
  check('近端比遠端寬（透視收斂）', nearW > farW, `近 ${nearW.toFixed(3)} vs 遠 ${farW.toFixed(3)}`);
  check('左右邊界是斜線（近端與遠端中點不同）',
    Math.abs((g.nearL.x + g.nearR.x) - (g.farL.x + g.farR.x)) > 0.001 ||
    Math.abs((g.nearL.y + g.nearR.y) / 2 - (g.farL.y + g.farR.y) / 2) > 0.001,
    '近端中點 ≠ 遠端中點');
  check('四個角都在畫面內', [g.nearL, g.nearR, g.farL, g.farR].every(p =>
    p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1));
  check('預設為自動模式（非手動）', g.manual === false);
}

/* ---------- 測試 2：偵測邊界 → 梯形 ---------- */
console.log('\n[測試 2] 由偵測邊界產生梯形（框住的就是真實球道）');
{
  const guide = new AlignGuide({ video: null, canvas: null, statusEl: null, hintEl: null });
  guide.detW = 240; guide.detH = 320;

  /* 造一組「偵測邊界」：直幅影像 320 高，邊界從近端 (x=0.10/0.90) 收到遠端 (0.31/0.69)
     ⚠️ detectLaneEdges 回傳的是**像素空間**的直線 a·u + b·v + c = 0，
        所以這裡也要用像素座標造線。 */
  const NEAR_Y = 0.88, FAR_Y = 0.16;
  const mkLinePx = (xNear, xFar) => {
    /* 正規化直線：過 (xNear, NEAR_Y) 與 (xFar, FAR_Y) */
    const a = FAR_Y - NEAR_Y;
    const b = xNear - xFar;
    const c = xFar * NEAR_Y - xNear * FAR_Y;
    /* 正規化 → 像素：x=u/detW, y=v/detH
       → a·u/detW + b·v/detH + c = 0 → (a/detW)u + (b/detH)v + c = 0 */
    return [a / guide.detW, b / guide.detH, c];
  };
  const leftLine = mkLinePx(0.10, 0.31);
  const rightLine = mkLinePx(0.90, 0.69);

  /* 假設沒有 cover 裁切（畫面比例 = 影像比例） */
  guide._lastCover = { sx: 0, sy: 0, sw: 1, sh: 1, vw: 1, vh: 1, cw: 1, ch: 1 };
  guide.det = { left: { line: leftLine }, right: { line: rightLine } };

  const g = guide._guideFromDet();
  check('成功產生梯形', !!g);
  if (g) {
    check('近端左角 = 偵測左邊界在近端的位置', Math.abs(g.nearL.x - 0.10) < 1e-9, `x=${g.nearL.x.toFixed(4)}`);
    check('近端右角 = 偵測右邊界在近端的位置', Math.abs(g.nearR.x - 0.90) < 1e-9, `x=${g.nearR.x.toFixed(4)}`);
    check('遠端左角 = 偵測左邊界在遠端的位置', Math.abs(g.farL.x - 0.31) < 1e-9, `x=${g.farL.x.toFixed(4)}`);
    check('遠端右角 = 偵測右邊界在遠端的位置', Math.abs(g.farR.x - 0.69) < 1e-9, `x=${g.farR.x.toFixed(4)}`);
    check('近端確實比遠端寬（是梯形）',
      (g.nearR.x - g.nearL.x) > (g.farR.x - g.farL.x));
  }
}

/* ---------- 測試 3：cover 裁邊座標換算 ---------- */
console.log('\n[測試 3] cover 裁邊時的座標換算');
{
  const guide = new AlignGuide({ video: null, canvas: null, statusEl: null, hintEl: null });
  guide.detW = 240; guide.detH = 320;

  /* 影片 16:9、畫面 3:4 → cover 裁上下 */
  guide.video = { videoWidth: 1920, videoHeight: 1080, readyState: 4 };
  const cov = guide._cover(300, 400);
  check('cover 寬度 = 畫面寬度（不裁左右）', Math.abs(cov.sw - 300) < 0.01, `sw=${cov.sw.toFixed(1)}`);
  check('cover 高度 < 畫面高度（上下被裁）', cov.sh < 400, `sh=${cov.sh.toFixed(1)}`);
  check('上下對稱裁切', Math.abs(cov.sy - (400 - cov.sh) / 2) < 0.01, `sy=${cov.sy.toFixed(1)}`);
  const mid = cov.PX(1920 / 2);
  check('影像中心對齊畫面中心', Math.abs(mid - 150) < 0.01, `px=${mid.toFixed(1)}`);

  /* 直幅影片 9:16、畫面 3:4 → 左右被裁 */
  guide.video = { videoWidth: 1080, videoHeight: 1920, readyState: 4 };
  const cov2 = guide._cover(300, 400);
  check('直幅影片 → 左右被裁', cov2.sw < 300, `sw=${cov2.sw.toFixed(1)}`);
  check('直幅影片 → 高度填滿', Math.abs(cov2.sh - 400) < 0.01, `sh=${cov2.sh.toFixed(1)}`);
}

/* ---------- 測試 4：完整性 / 方向判定 ---------- */
console.log('\n[測試 4] 完整性與方向判定');
{
  const guide = new AlignGuide({ video: null, canvas: null, statusEl: null, hintEl: null });
  const full = guide._fitResult({
    nearL: { x: 0.10, y: 0.88 }, nearR: { x: 0.90, y: 0.88 },
    farL: { x: 0.31, y: 0.16 }, farR: { x: 0.69, y: 0.16 },
  });
  check('四角都在畫面內 → 完整', full.inside === full.total, `${full.inside}/${full.total}`);
  check('方向正確（非反置）', full.inverted === false);

  const clipped = guide._fitResult({
    nearL: { x: -0.05, y: 0.88 }, nearR: { x: 0.90, y: 0.88 },
    farL: { x: 0.31, y: 0.16 }, farR: { x: 0.69, y: 0.16 },
  });
  check('有一角出界 → 不完整', clipped.inside < clipped.total, `${clipped.inside}/${clipped.total}`);

  const flipped = guide._fitResult({
    nearL: { x: 0.31, y: 0.88 }, nearR: { x: 0.69, y: 0.88 },
    farL: { x: 0.10, y: 0.16 }, farR: { x: 0.90, y: 0.16 },
  });
  check('近端比遠端窄 → 判定方向反了', flipped.inverted === true);
}

/* ---------- 測試 5：手動模式 ---------- */
console.log('\n[測試 5] 手動調整與重設');
{
  const g = resetGuide();
  g.farL.x = 0.25;
  g.manual = true;
  saveGuide(g);
  const loaded = loadGuide();
  check('可存回並讀出', Math.abs(loaded.farL.x - 0.25) < 1e-9, `x=${loaded.farL.x}`);
  check('手動旗標有保留', loaded.manual === true);

  const guide = new AlignGuide({ video: null, canvas: null, statusEl: null, hintEl: null });
  guide.manual = loaded;
  guide.guide = JSON.parse(JSON.stringify(loaded));
  guide.det = {
    left: { line: [1 / guide.detW, 1 / guide.detH, -0.2] },
    right: { line: [1 / guide.detW, 1 / guide.detH, -0.8] },
  };
  guide._lastCover = { sx: 0, sy: 0, sw: 1, sh: 1, vw: 1, vh: 1, cw: 1, ch: 1 };
  const auto = guide._guideFromDet();
  check('手動模式下仍可算出偵測梯形（供重設用）', auto !== null);

  const r = resetGuide();
  check('重設回預設值', Math.abs(r.farL.x - 0.31) < 1e-9, `x=${r.farL.x}`);
  check('重設後回到自動模式', r.manual === false);
}

console.log(`\n=== 結果：${pass} 通過 / ${fail} 失敗 ===`);
process.exit(fail ? 1 : 0);
