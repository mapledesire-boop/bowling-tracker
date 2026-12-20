/* synth.mjs — 合成球道畫面（測試與除錯共用）
 * 真值球道幾何（JPBA/USBC）：
 *   寬 41.5"、39 板、箭頭在 board 5/10/15/20/25/30/35（距 foul line 180"）
 *   foul line → 1 號瓶 spot 中心 = 720"（60 ft）
 */
/* ---------- 造一個真實的相機位置 ---------- */
/* 手機架在球道側邊、面向瓶台方向拍。
   用「foul line 端」與「瓶台端」兩組角定義相機，
   箭頭列（ARROW_Y）的位置自然由透視內插決定（與真實相機一致）。 */
export const LANE_W = 41.5;
export const ARROW_Y = 180;
export const PIN_Y = 720;
export const W = 640, H = 480;

export function makeCamera() {
  /* 真實佈局：手機架在 foul line 後方側邊，朝瓶台拍。
     影像上由下到上：foul line（畫面下緣外）→ 箭頭列（距 foul line 15 呎）
     → 瓶台（距 foul line 60 呎，畫面上緣）。
     所以箭頭列深度 ARROW_Y=180" 對應影像中段，PIN_Y=720" 對應影像上緣。 */
  const foulLeft = [55, 520];    // world (0, 0)         → 畫面下緣
  const foulRight = [605, 520];  // world (LANE_W, 0)
  const pinRight = [362, 40];    // world (LANE_W, PIN_Y) → 畫面上緣
  const pinLeft = [278, 40];     // world (0, PIN_Y)
  const src = [
    [foulLeft[0], foulLeft[1]],
    [foulRight[0], foulRight[1]],
    [pinRight[0], pinRight[1]],
    [pinLeft[0], pinLeft[1]],
  ];
  const dst = [[0, 0], [LANE_W, 0], [LANE_W, PIN_Y], [0, PIN_Y]];
  return { src, dst, foulLeft, foulRight, pinLeft, pinRight };
}

function solveH(src, dst) {
  // 8 參數單應性：world→image
  const A_ = [], b_ = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dst[i], [u, v] = src[i];
    A_.push([x, y, 1, 0, 0, 0, -x * u, -y * u]); b_.push(u);
    A_.push([0, 0, 0, x, y, 1, -x * v, -y * v]); b_.push(v);
  }
  // 高斯消元
  const n = 8;
  const M = A_.map((r, i) => r.concat([b_[i]]));
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12) return null;
    if (piv !== col) { const t = M[piv]; M[piv] = M[col]; M[col] = t; }
    const p = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= p;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col]; if (!f) continue;
      for (let c = 0; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map(r => r[n]);
}

export const cam = makeCamera();
export const Htrue = solveH(cam.src, cam.dst);
if (!Htrue) { console.error('真值單應性求解失敗'); process.exit(1); }

export function proj(x, y) {
  const den = Htrue[6] * x + Htrue[7] * y + 1;
  return [
    (Htrue[0] * x + Htrue[1] * y + Htrue[2]) / den,
    (Htrue[3] * x + Htrue[4] * y + Htrue[5]) / den,
  ];
}

/* ---------- 合成影像 ---------- */
/* 逐像素反投影：把影像點換算回 world，決定該像素畫什麼。
   這是最貼近真實相機的作法（真實畫面本來就是球道平面的透視投影）。 */
function invertH() {
  // 求 Htrue 的 3x3 逆矩陣
  const M = [[Htrue[0], Htrue[1], Htrue[2]], [Htrue[3], Htrue[4], Htrue[5]], [Htrue[6], Htrue[7], 1]];
  const det =
    M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) -
    M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) +
    M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
  return [
    [(M[1][1] * M[2][2] - M[1][2] * M[2][1]) / det, (M[0][2] * M[2][1] - M[0][1] * M[2][2]) / det, (M[0][1] * M[1][2] - M[0][2] * M[1][1]) / det],
    [(M[1][2] * M[2][0] - M[1][0] * M[2][2]) / det, (M[0][0] * M[2][2] - M[0][2] * M[2][0]) / det, (M[0][2] * M[1][0] - M[0][0] * M[1][2]) / det],
    [(M[1][0] * M[2][1] - M[1][1] * M[2][0]) / det, (M[0][1] * M[2][0] - M[0][0] * M[2][1]) / det, (M[0][0] * M[1][1] - M[1][0] * M[0][1]) / det],
  ];
}
const Hinv = invertH();
function unproj(u, v) {
  const den = Hinv[2][0] * u + Hinv[2][1] * v + Hinv[2][2];
  if (Math.abs(den) < 1e-12) return null;
  return [
    (Hinv[0][0] * u + Hinv[0][1] * v + Hinv[0][2]) / den,
    (Hinv[1][0] * u + Hinv[1][1] * v + Hinv[1][2]) / den,
  ];
}

export const boardW = LANE_W / 39;
export const VOFF = 12;   // 中心箭頭比兩端箭頭深多少（吋）

export function synthesize(opts = {}) {
  const gray = new Float32Array(W * H);
  const arrowBoards = [5, 10, 15, 20, 25, 30, 35];
  // 瓶位（world）
  const pinPts = [];
  for (let i = 0; i < 10; i++) {
    const row = Math.floor(i / 4);
    const idx = i % 4;
    const bx = (idx - 1.5 + (row === 3 ? 0.5 : 0)) * 12 + LANE_W / 2;
    const by = PIN_Y - row * 12;
    pinPts.push([bx, by]);
  }

  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const p = unproj(u, v);
      let val = 40;   // 背景（球道外的暗色）
      if (p) {
        const [x, y] = p;
        if (y > -30 && y < PIN_Y + 80) {
          if (x >= 0 && x <= LANE_W) {
            /* 真實球道木面是平滑的（板與板之間沒有明顯亮度差，
               只有非常淡的接縫），不能畫成 39 條交替紋理 ——
               那會讓箭頭偵測抓出一堆假 blob。 */
            val = 120;
            // 極淡的木紋與接縫
            val += 5 * Math.sin(y / 11) + 3 * Math.sin(x / 4.7);
            const b = Math.floor(x / boardW);
            if (b % 13 === 0) val -= 4;   // 很淡的板縫
            /* 箭頭（深色三角）
               ⚠️ 板號從**右邊**算起（保齡球慣例）：
                  world x = (40 - board) / 39 * LANE_W
               中心箭頭（board 20）離 foul line 最遠，形成 V 形。 */
            if (opts.arrows !== false) {
              for (const board of arrowBoards) {
                /* 板位中心的世界座標：板號從右算，board 1 靠右緣。
                   39 板平分 41.5"，每板 1.064"，board 1 中心距右緣 0.532"。
                   → x = (39.5 - board) / 39 * LANE_W  （board 20 恰為中心） */
                const cx = (39.5 - board) / 39 * LANE_W;
                const cy = ARROW_Y + VOFF * (1 - Math.abs(board - 20) / 15);
                if (Math.abs(x - cx) <= boardW * 0.42 && Math.abs(y - cy) <= 4.5) { val = 48; break; }
              }
            }
            // 瓶（明亮）
            if (opts.pins !== false) {
              for (const [bx, by] of pinPts) {
                if (Math.abs(x - bx) <= 4 && Math.abs(y - by) <= 4) { val = 225; break; }
              }
            }
          } else if (x > -11 && x < 0) {
            val = 34;   // 左 gutter
          } else if (x > LANE_W && x < LANE_W + 11) {
            val = 34;   // 右 gutter
          }
        }
      }
      gray[v * W + u] = val;
    }
  }

  // 少量雜訊
  if (opts.noise !== false) {
    let seed = 12345;
    for (let i = 0; i < gray.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      gray[i] += ((seed >> 16) % 11) - 5;
    }
  }
  // 輕微模糊（模擬對焦）
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let s = 0, n = 0;
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) {
          const xx = x + i, yy = y + j;
          if (xx < 0 || xx >= W || yy < 0 || yy >= H) continue;
          s += gray[yy * W + xx]; n++;
        }
      out[y * W + x] = s / n;
    }
  return out;
}

