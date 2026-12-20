/* png-decode.mjs — 純 JavaScript 的 PNG 解碼器（只支援 8-bit RGB / Gray）
 *
 * 為什麼不用 ffmpeg：
 *  GitHub Actions 的 ubuntu-latest runner 沒有預裝 ffmpeg，
 *  用 apt 安裝需要 root 權限（會失敗）。
 *  改成純 JS 解碼後，測試在任何環境（CI、本機、瀏覽器周邊）都能直接跑，
 *  不再有額外依賴。
 *
 * 用法：
 *   const { decodePNG } = await import('./png-decode.mjs');
 *   const { width, height, gray } = decodePNG(buffer);
 */
import zlib from 'node:zlib';

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * 解碼 PNG，回傳灰度資料（單一 channel）。
 * @param {Buffer|Uint8Array} buf PNG 檔案內容
 * @returns {{width:number,height:number,gray:Float32Array}}
 */
export function decodePNG(buf) {
  const b = Buffer.from(buf);
  const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) {
    if (b[i] !== SIG[i]) throw new Error('不是有效的 PNG 檔案');
  }

  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];

  while (pos < b.length) {
    const len = b.readUInt32BE(pos);
    const type = b.toString('ascii', pos + 4, pos + 8);
    const data = b.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len; // 8 (header) + len (data) + 4 (crc)

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (bitDepth !== 8) throw new Error(`不支援的 bit depth: ${bitDepth}`);
  if (interlace !== 0) throw new Error('不支援交錯 PNG');
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : 4;
  if (![0, 2, 4, 6].includes(colorType)) throw new Error(`不支援的 color type: ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);

  let rp = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[rp++];
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[rp++];
      const a = i >= channels ? pixels[rowStart + i - channels] : 0;
      const b2 = y > 0 ? pixels[prevStart + i] : 0;
      const c = (y > 0 && i >= channels) ? pixels[prevStart + i - channels] : 0;
      let v;
      switch (filter) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b2; break;
        case 3: v = x + ((a + b2) >> 1); break;
        case 4: v = x + paeth(a, b2, c); break;
        default: throw new Error(`未知的 PNG filter: ${filter}`);
      }
      pixels[rowStart + i] = v & 0xff;
    }
  }

  // 轉成灰度
  const gray = new Float32Array(width * height);
  for (let p = 0; p < width * height; p++) {
    if (channels === 1) {
      gray[p] = pixels[p];
    } else if (channels === 3) {
      gray[p] = 0.299 * pixels[p * 3] + 0.587 * pixels[p * 3 + 1] + 0.114 * pixels[p * 3 + 2];
    } else if (channels === 2) {
      gray[p] = pixels[p * 2]; // gray + alpha
    } else {
      gray[p] = 0.299 * pixels[p * 4] + 0.587 * pixels[p * 4 + 1] + 0.114 * pixels[p * 4 + 2];
    }
  }
  return { width, height, gray };
}
