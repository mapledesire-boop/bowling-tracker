/* test-autoalign.mjs — 自動球道對齊引擎的驗證
 *
 * 做法：合成一張「已知透視投影」的球道畫面（用真實球道幾何），
 * 然後檢查 autoAlign() 能不能把單應性還原回來。
 *
 * 真值來源：JPBA/USBC 標準
 *   球道寬 41.5"、39 板、箭頭在 board 5/10/15/20/25/30/35（距 foul line 180"）
 *   foul line → 1 號瓶 spot 中心 = 720"（60 ft）
 */
import * as A from './autoalign.js';


/* 相機模型與合成影像統一由 synth.mjs 提供（避免兩份真值不一致） */
import { LANE_W, ARROW_Y, PIN_Y, W, H, VOFF, Htrue, proj, synthesize } from './synth.mjs';

/* ---------- 評分 ---------- */
function evalH(H) {
  // 用多個 world 檢查點，看反投影誤差（像素）
  const pts = [];
  for (let b = 1; b < 39; b += 4) {
    const x = b * (LANE_W / 39);
    for (const y of [20, 90, 180, 300, 500, 700]) pts.push([x, y]);
  }
  let err = 0, worst = 0;
  for (const [x, y] of pts) {
    /* H 是「影像 → 球道」（與 engine.js 一致）。
       所以把 world 點投影到影像應該用逆矩陣，
       再把影像點轉回 world 來量誤差。 */
    const p = proj(x, y);
    const den = H[6] * p[0] + H[7] * p[1] + 1;
    if (Math.abs(den) < 1e-12) return { err: Infinity, worst: Infinity };
    const q = [
      (H[0] * p[0] + H[1] * p[1] + H[2]) / den,
      (H[3] * p[0] + H[4] * p[1] + H[5]) / den,
    ];
    const e = Math.hypot(q[0] - x, q[1] - y);
    err += e; worst = Math.max(worst, e);
  }
  return { err: err / pts.length, worst };
}

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

console.log('=== 自動球道對齊驗證 ===\n');

/* 測試 1：完整場景（邊界 + 箭頭 + 瓶） */
{
  console.log('[測試 1] 完整場景（gutter + 箭頭 + 瓶台）');
  const gray = synthesize({});
  const r = A.autoAlign(gray, W, H, { laneWidthIn: LANE_W, arrowDistanceIn: ARROW_Y, pinDistanceIn: PIN_Y });
  console.log(`  ok=${r.ok} confidence=${r.confidence} H=${r.H ? '有' : '無'}`);
  if (r.warnings.length) console.log(`  warnings: ${r.warnings.join(' | ')}`);
  if (r.evidence.edges.length) console.log(`  edges: ${r.evidence.edges.map(e => `${e.kind}(n=${e.inliers},res=${e.residual.toFixed(2)})`).join(' ')}`);
  if (r.evidence.transversals.length) console.log(`  transversals: ${r.evidence.transversals.map(t => `${t.kind}(n=${t.count})`).join(' ')}`);
  if (r.H) {
    const e = evalH(r.H);
    console.log(`  重建誤差：平均 ${e.err.toFixed(3)}"（world 單位），最大 ${e.worst.toFixed(3)}"`);
    check('求解成功', r.ok);
    check('平均誤差 < 2 吋', e.err < 2, `${e.err.toFixed(3)}"`);
    check('最大誤差 < 6 吋', e.worst < 6, `${e.worst.toFixed(3)}"`);
    check('信賴度 > 0.35', r.confidence > 0.35, String(r.confidence));
  } else {
    check('求解成功', false, '無 H');
  }
  console.log();
}

/* 測試 2：只有邊界 + 箭頭（無瓶台） */
{
  console.log('[測試 2] 無瓶台（只有 gutter + 箭頭）');
  const gray = synthesize({ pins: false });
  const edgesRef = A.detectLaneEdges(gray, W, H, {});
  const r = A.autoAlign(gray, W, H, { laneWidthIn: LANE_W, arrowDistanceIn: ARROW_Y, pinDistanceIn: PIN_Y });
  console.log(`  ok=${r.ok} confidence=${r.confidence}`);
  if (r.H) {
    const e = evalH(r.H);
    console.log(`  重建誤差：平均 ${e.err.toFixed(3)}"，最大 ${e.worst.toFixed(3)}"`);
    console.log(`  confidence=${r.confidence}`);
    check('求解成功（降級模式）', r.ok);
    /* 沒有瓶列時深度比例尺在物理上就不可靠（缺遠端錨點），
       但橫向板位仍應準確 → 這才是這個情境真正該驗證的。 */
    check('信心已降級（< 0.35）', r.confidence < 0.35, String(r.confidence));
    check('已提示缺少瓶列', r.warnings.some(w => w.includes('瓶列')), r.warnings.join(' | '));
    const boards = A.boardsOfPoints(r.H, r.evidence.transversals.length
      ? A.detectArrowBlobs(gray, W, H, {
          threshold: 10, areaMin: 3, areaMax: Math.floor(W * H * 0.004), minCount: 4,
          maxW: W * 0.08, maxH: H * 0.08,
          laneX0: Math.floor(edgesRef.left.mean[0] - 6),
          laneX1: Math.ceil(edgesRef.right.mean[0] + 6),
        }).points.slice().sort((a, b) => a.u - b.u)
      : [], LANE_W);
    if (boards.length) {
      const expect = [35, 30, 25, 20, 15, 10, 5];
      const worstB = Math.max(...boards.map((b, i) => Math.abs(b.board - expect[i])));
      check('橫向板位仍準確 (< 1 板)', worstB < 1, `max ${worstB.toFixed(2)} 板`);
    }
  } else check('求解成功', false, '無 H');
  console.log();
}

/* 測試 3：只有邊界（無箭頭無瓶）→ 應不足 4 組線而誠實回報失敗 */
{
  console.log('[測試 3] 只有 gutter（線對應不足，應誠實回報失敗而非亂猜）');
  const gray = synthesize({ arrows: false, pins: false });
  const r = A.autoAlign(gray, W, H, { laneWidthIn: LANE_W, arrowDistanceIn: ARROW_Y, pinDistanceIn: PIN_Y });
  console.log(`  ok=${r.ok} reason=${r.reason || '-'} warnings=${r.warnings.join(' | ')}`);
  check('誠實回報不足', r.ok === false, `ok=${r.ok}`);
  console.log();
}

/* 測試 4：箭頭反推板位（幾何合理性） */
{
  console.log('[測試 4] 箭頭反推板位（應接近 5/10/15/20/25/30/35）');
  const gray = synthesize({});
  const r = A.autoAlign(gray, W, H, { laneWidthIn: LANE_W, arrowDistanceIn: ARROW_Y, pinDistanceIn: PIN_Y });
  if (r.H && r.evidence.transversals.length) {
    const tr = r.evidence.transversals.find(t => t.kind === 'arrows');
    if (tr) {
      // 用真值箭頭影像位置檢查
      const arrowPts = [];
      for (const board of [5, 10, 15, 20, 25, 30, 35]) {
        const cx = (40 - board) / 39 * LANE_W;
        const cy = ARROW_Y + VOFF * (1 - Math.abs(board - 20) / 15);
        const p = proj(cx, cy);
        arrowPts.push({ u: p[0], v: p[1] });
      }
      const bs = A.boardsOfPoints(r.H, arrowPts, LANE_W);
      console.log('  反推板位：' + bs.map(b => b.board.toFixed(1)).join(', '));
      let maxErr = 0;
      bs.forEach((b, i) => {
        const truth = [5, 10, 15, 20, 25, 30, 35][i];
        maxErr = Math.max(maxErr, Math.abs(b.board - truth));
      });
      check('板位誤差 < 1.5 板', maxErr < 1.5, `max ${maxErr.toFixed(2)} 板`);
    } else check('有箭頭偵測', false);
  } else check('有解', false);
  console.log();
}

/* 測試 5：幾何檢查 — 遠端應比近端窄 */
{
  console.log('[測試 5] 幾何合理性檢查');
  const gray = synthesize({});
  const r = A.autoAlign(gray, W, H, { laneWidthIn: LANE_W, arrowDistanceIn: ARROW_Y, pinDistanceIn: PIN_Y });
  if (r.H) {
    const c = r.corners;
    const nearW = Math.abs(c.nearRight[0] - c.nearLeft[0]);
    const farW = Math.abs(c.farRight[0] - c.farLeft[0]);
    const tArrowL = proj(0, ARROW_Y), tArrowR = proj(LANE_W, ARROW_Y);
    const tPinL = proj(0, PIN_Y), tPinR = proj(LANE_W, PIN_Y);
    console.log(`  箭頭端寬 ${nearW.toFixed(1)}px，瓶台端寬 ${farW.toFixed(1)}px`);
    console.log(`  （真值：箭頭端 ${Math.abs(tArrowR[0]-tArrowL[0]).toFixed(1)}px，瓶台端 ${Math.abs(tPinR[0]-tPinL[0]).toFixed(1)}px）`);
    check('遠端較窄（透視收斂）', farW < nearW);
    check('四角都在畫面內', r.checks.inside === 4, `${r.checks.inside}/4`);
  }
  console.log();
}

console.log(`=== 結果：${pass} 通過 / ${fail} 失敗 ===`);
process.exit(fail ? 1 : 0);
