# bowling-tracker — 保齡球球速／轉速／線路分析 PWA

## 目標
像 Strikee 一樣，用手機影片量測球速、轉速、球路（線路），並可安裝成 App（PWA）。

## 量測原理
手機拍投球過程 → 逐幀偵測球 → 單應性換算真實球道座標 → 速度／轉速／板位／折返點

## 檔案
- index.html      — 單一頁 App（含 UI、Firebase、錄影與分析流程）
- engine.js       — 純量測引擎（無 DOM 相依，可單獨測試）
- test-engine.mjs — 引擎測試（17 項）
- manifest.json   — PWA manifest
- sw.js           — Service Worker（離線可安裝）
- icons/          — App 圖示

## Firebase（沿用現有 bowling-team 專案）
- Google 登入：popop（桌面/Android）+ redirect（iOS/Safari）
- RTDB 路徑：
  - bowlingShots/<uid>/<shotId> — 每次投球紀錄
  - bowlingSessions/<uid>/<sessionId> — 每次練習
  - bowlingProfiles/<uid> — 使用者設定（相機設定、球道校準）
