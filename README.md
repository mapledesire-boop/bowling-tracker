# 球速分析 — 保齡球投球記錄 PWA

用手機影片量測保齡球的**球速、轉速、板位與線路**，記錄每一次投球並做分析。
可安裝成 App（PWA），離線也能看紀錄。

🔗 **線上版**：https://mapledesire-boop.github.io/bowling-tracker/

---

## 為什麼這樣做

Strikee Bowling 這類 App 的核心都是「用手機影片量測」，而不是靠感測器。
好處是任何一支手機都能用、零硬體成本，壞了再買新的就好。

本 App 走的是同一條路線，但量測邏輯完全寫在本地端（純 JavaScript），
影片不會上傳到任何伺服器 —— 只有量測後的數字會存進 Firebase。

---

## 量測原理

```
影片 → 逐幀抽樣 → 中位數背景 → 差分找球 → 單應性換算 → 球速/轉速/線路
```

### 1. 找出球在哪裡

球在移動，所以「每個像素的多幀中位數」≈ 乾淨的球道背景。
每一幀跟背景相減，二值化之後取**最大連通區**（那就是球），
用**加權質心**取得球的精確位置。

### 2. 影像座標 → 真實球道座標

用**單應性（homography）**把影像點映射成球道平面座標（英吋）。
四組對應點就能解出 8 參數的單應性矩陣，消除透視失真。

對應點有兩種來源：
- **校準模式**（建議）：使用者點選 4 個球道角 → 精準
- **預設假設**：影像左右邊緣 = 球道左右邊緣 → 簡單但有誤差

### 3. 球速

球道方向的真實位移 ÷ 真實時間。取「出手後前段」的平均值，
比整段平均更接近真實出手球速（避免後段減速拉低數字）。

### 4. 轉速

球面紋理在旋轉。把前一幀的裁切**旋轉各種角度**，
跟目前幀比對差異（SAD），差異最小者就是旋轉角。

> ⚠️ **關鍵細節 1**：比對前一定要做**高通濾波**。
> 球的截取區大部分是平滑的徑向明暗漸層（對稱的大訊號），
> 指孔只佔很小一部分。直接比對整張裁切，SAD 會被漸層主導，
> 每幀都判定成 0°，轉速會量不出來。
> 扣掉局部平均後，讓非對稱紋理成為主要訊號 —— 這是實測才發現的問題。

> ⚠️ **關鍵細節 2**：裁切大小要**固定**。
> 球的半徑會因影片編碼雜訊在 11~13px 之間跳動，
> 每幀各自裁切會讓兩張圖尺寸不一致，比對直接失效。
> 取所有偵測半徑的**中位數 × 2** 當作統一裁切大小。

> ⚠️ **關鍵細節 3**：要處理**對稱歧義**。
> 球面接近對稱時（尤其指孔呈正三角形），SAD 有 120°／180° 的多重等價解，
> 單幀比對會在 +12°、-108°、+180° 之間跳動，累積後轉速完全失真
> （實測曾量到 -298 rpm）。
> 解法：先用**完整 ±180°** 搜尋，再用中位數把離群跳變挑掉，
> 累積角度只累加可信樣本。

> ⚠️ **關鍵細節 4**：不要對裁切圖做雙線性重採樣。
> 指孔特徵只有 2~3px 半徑，重採樣會把高對比邊緣糊掉，
> 讓旋轉比對完全失效（實測每幀都判成 0°）。中心點用整數對齊就好。

### 5. 線路

- **板位（board）**：球道寬 41.5" 分成 39 板，由橫向位置換算
  ⚠️ **板號從「右邊」算起**（投球者面向瓶台時的右手邊）：
  1 板在最右、39 板在最左；右手球的 pocket 是 **7-10 板**。
  這是保齡球轉播畫面與教練線路圖的慣例，
  本 App 的板位輸出直接對應這個慣例（`boardToIn` / `inToBoard` 互相反轉）。
- **入射角**：箭頭列前後軌跡切線的夾角
- **折返點（breakpoint）**：軌跡斜率變化最劇烈的位置，也就是球開始「鉤」的地方

---

## 即時分析在手機本機跑（Web Worker）

相機預覽要 30fps，但「找球 → 裁切 → 旋轉比對」是純 CPU 重活，
放在主執行緒會讓預覽掉幀，量測結果也跟著失真。

所以改成 **Web Worker**：

- `live-worker.js` 是一個 module Worker，所有逐幀分析都在背景執行緒做
- 主執行緒只做：把畫面縮成灰階 → `postMessage` 交給 Worker → 收結果 → 更新畫面
- 灰階陣列用 transferable（`Float32Array` 轉移 buffer）傳，**零拷貝**
- Worker 拿不到相機串流本身，只拿到影格 → 隱私上更乾淨
- 兩邊狀態機（idle → waiting → tracking → frozen）共用同一套邏輯
- **Worker 不可用時自動退回主執行緒**（舊版行為不變，不會壞掉）

真正達到「用手機當計算器」：運算完全在本機，影片不上傳伺服器。

---

## 球道校準系統（準確的關鍵）

沒有校準，所有數字都只是相對值。校準流程：

1. 點量測畫面頂部的紅色橫幅「請先設定球道」（未校準時才出現）
2. 依畫面下方的逐步提示點 4 個球道角：
   ① 近端左 gutter ② 近端右 gutter ③ 遠端右 gutter ④ 遠端左 gutter
3. 按「套用」→ 存進 `localStorage`（`bt_cal`）
4. 重新設定背景（球離開畫面時按「重新建立背景」）→ 開始偵測

校準完橫幅自動消失。

| 設定項 | 說明 |
|---|---|
| 球道寬度 | 預設 41.5 吋（JPBA 標準） |
| 箭頭距離 | 從 foul line 起算，預設 180 吋（15 呎） |
| 目標板位 | 右手球 10 板 / 左手球 30 板 |

---

## 轉播式數據條

量測畫面頂部有一排五欄（對應電視轉播的資訊密度）：

| 欄位 | 意義 |
|---|---|
| **Target** | 目標板位（你設定的 pocket，預設 10 板） |
| **Laydown** | 出手點板位 |
| **Arrows** | 通過箭頭列時的板位 |
| **Break** | 折返點板位 |
| **Speed** | 球速 mph |

---

## 真實影片驗證工具

`analyse-real.mjs` — 用真實影片跑與 App **完全相同**的量測引擎：

```bash
# 1. 下載影片（支援 Google Drive / Google Cloud Storage）
python3 /tmp/fetch-clip.py "<分享網址>"

# 2. 分析
node analyse-real.mjs /tmp/bowling-real/clip_xxx.mp4 --fps 30
# 有校準點時（4 點，影像正規化座標）
node analyse-real.mjs clip.mp4 --calib calib.json
```

流程：`ffmpeg 抽影格 → 純 JS PNG 解碼 → medianBackground → detectBall
→ extractCrop → estimateRotationSeries → solveHomography → computeMetrics`

輸出包含：偵測率、球速（mph/kmh）、轉速（rpm）、板位、入射角、折返點。

**偵測率是關鍵指標**：真實球道有油膜、反光、觀眾背影，
若偵測率 < 60% 表示對比度不足，需要調 `detectBall` 的 threshold
或 `minArea`，而不是硬把結果當成真值。

---

## 球道規格（JPBA 標準）

| 項目 | 數值 |
|---|---|
| 球道寬度 | 41.5 吋（±0.5 吋容許） |
| 目標箭頭列 | 從 foul line 起 12–16 呎（預設 15 呎 = 180 吋） |
| 箭頭間隔 | 每 5 板一個，共 7 個 |
| 板數 | 39 板（編號從右算，1 板在最右） |

---

## Android App（原生封裝）

除了網頁版，也有真正的 Android App（Capacitor 封裝，WebView 內跑同一份程式碼）。

- **下載頁**：<https://mapledesire-boop.github.io/bowling-tracker/download.html>
- **APK 直連**：<https://mapledesire-boop.github.io/bowling-tracker/dist/bowling-tracker-debug.apk>
- 套件名稱：`com.fengle.bowlingtracker`，App 名「球速分析」，Android 6.0 以上
- 權限：`CAMERA`（即時量測）、`INTERNET`（記錄同步）

**為什麼 App 形式比較好**

| 面向 | App | 網頁版 |
|---|---|---|
| 權限 | 相機權限一次授權、用途清楚 | 每次開新分頁可能再跳權限框 |
| 體驗 | 獨立圖示、離線可用、不會被關掉 | 靠「加入主畫面」模擬 |
| 上架 | 可直接發 Google Play | PWA 需 TWA 包一層，審查較麻煩 |
| 隱私 | 影片留本機（架構本來就如此） | 同左 |

**建置方式**（本機無 Android Studio 時）

```bash
npm install @capacitor/core@^7 @capacitor/cli@^7 @capacitor/android@^7
mkdir -p www && cp index.html engine.js live.js sw.js manifest.json www/ && cp -r icons www/
npx cap add android && npx cap sync android
cd android && ./gradlew assembleDebug     # 需要 JDK 21 + Android SDK 35
```

輸出：`android/app/build/outputs/apk/debug/app-debug.apk`

目前是 debug 簽章，上架前需要正式 keystore 簽章。

---

## 檔案結構

```
index.html          單一頁 App（UI + Firebase + 錄影/分析流程）
engine.js           純量測引擎（無 DOM 相依，可獨立測試）
png-decode.mjs      純 JS PNG 解碼器（測試用，免 ffmpeg 依賴）
test-engine.mjs     引擎單元測試（17 項）
test-symmetry.mjs   對稱性／紋理歧義測試
e2e-test.mjs        端對端測試（合成影片 → 量測結果）
make-testvideo.py   產生合成投球影片的每一幀（測試用）
make-testvideo.sh   產生瀏覽器 e2e 用的 WebM 測試影片
make-icons.py       產生 PWA 圖示（純 stdlib 手寫 PNG 編碼）
manifest.json       PWA manifest
sw.js               Service Worker（離線快取；程式碼採 network-first）
.github/workflows/  Pages 部署 + CI 測試
```

---

## 測試

```bash
node test-engine.mjs      # 單元測試：單應性、背景、偵測、旋轉、球速、板位
node test-symmetry.mjs    # 指孔對稱性造成的量測歧義
python3 make-testvideo.py # 產生測試影格（e2e 需要）
node e2e-test.mjs         # 端對端：合成影片 → 真實量測結果
```

端對端測試會合成一段「球以已知速度移動、以已知轉速旋轉」的影片，
再用**與 App 完全相同的程式路徑**分析，驗證量測值誤差。

CI（GitHub Actions）會自動跑以上全部測試，並在測試通過後才部署到 Pages。

> **實測準確度**：合成影片真值 12°/幀（60 rpm）→ 實測 51~53 rpm；
> 球速、板位、入射角、軌跡長度全部命中預期。

---

## Firebase

沿用既有的 `bowling-team` 專案（與其他人事／抽籤 App 共用）：

| 路徑 | 內容 |
|---|---|
| `bowlingShots/<uid>/<shotId>` | 每次投球紀錄 |
| `bowlingProfiles/<uid>` | 使用者設定 |

- 登入：Google 登入（桌面用 popup、iOS/Safari 用 redirect）
- 未登入也能用，紀錄存本機 `localStorage`

---

## 拍攝建議

1. **固定機位**（用三腳架或靠在東西上），不要移動
2. 從**側面**拍，鏡頭對準整條球道
3. 球在畫面中要**全程可見**（從出手到撞瓶）
4. 光線充足，球面要有**可辨識的花紋或指孔**（轉速靠它）
5. 盡量用 **60fps**（轉速量測精度更高）
6. 第一次用先做一次**幾何校準**

### 關於影片格式

App 錄影用的是瀏覽器的 `MediaRecorder`（iOS／Android 皆為 **WebM/VP8 或 VP9**）。
如果你從相簿挑影片，**WebM 優先**；
部分瀏覽器（尤其桌面的 Chromium build）沒有 H.264 解碼器，MP4 會解碼成全黑畫面。

---

## 授權與隱私

- 影片完全在裝置上處理，不會上傳
- 只有量測後的數字（球速／轉速／板位）會存到 Firebase
- 每筆紀錄只有自己的 uid 能看到
