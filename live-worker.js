/* live-worker.js — 即時量測的 Web Worker
 *
 * 為什麼要 Worker：
 *   每幀都要做「找球 → 裁切 → 旋轉比對」，
 *   這是純 CPU 的重活。放在主執行緒會讓捲動、動畫卡頓，
 *   也會讓相機預覽掉幀 → 量測失真。
 *   丟到 Worker 裡，手機的 CPU 就在平行核心上跑，
 *   主執行緒只負責畫面 → 主介面不卡。
 *
 * 使用者需求：「實時攝影的分析可用手機當計算器」
 * → 全部計算都在手機上完成，不經任何伺服器。
 */

import * as E from './engine.js?v=8';
import { LiveAnalyzer } from './live.js?v=8';

let an = null;
let H = null;

self.onmessage = (ev) => {
  const msg = ev.data || {};
  const type = msg.type;

  switch (type) {
    /* 建立（或重建）分析器 */
    case 'init': {
      an = new LiveAnalyzer({
        width: msg.width, height: msg.height,
        laneWidthIn: msg.laneWidthIn, arrowDistanceIn: msg.arrowDistanceIn,
        armFrames: msg.armFrames || 24,
      });
      H = msg.H || null;
      an.H = H;
      an.arm();
      self.postMessage({ type: 'ready' });
      break;
    }

    /* 丟一幀進來分析 */
    case 'frame': {
      if (!an) return;
      /* gray 可以是 Float32Array（轉移）或一般陣列（複製）。
         用 transferable 的話是零成本，量測資料量不小，值得。 */
      const gray = msg.gray;
      try {
        const out = an.push(gray, msg.t, E);
        self.postMessage({ type: 'result', out });
      } catch (e) {
        self.postMessage({ type: 'error', message: String(e && e.message || e) });
      }
      break;
    }

    /* 收這一球、算出最終結果 */
    case 'finalize': {
      if (!an) return;
      try {
        const m = an.finalize(E);
        self.postMessage({ type: 'final', result: m });
      } catch (e) {
        self.postMessage({ type: 'error', message: String(e && e.message || e) });
      }
      break;
    }

    /* 重設（例如重新建立背景） */
    case 'reset': {
      if (!an) return;
      an.reset();
      an.H = H;
      an.arm();
      self.postMessage({ type: 'ready' });
      break;
    }

    /* 換單應性（重新校準後） */
    case 'homography': {
      H = msg.H || null;
      if (an) an.H = H;
      break;
    }
  }
};
