# 保齡球專業轉播與 APP：球速、轉速、軌跡及球道量測技術規格摘要

> 查證日期：2026-12-20（UTC）  
> 用途：供 bowling-tracker 的資料模型、CV 量測與轉播數據欄位設計參考。  
> **重要警告：同樣叫「ball speed」的數值，可能量在 release、foul line、arrows、entry board 或 pins 前，數值不可直接互比。產品資料必須保留 measurement point（量測點）與 method（演算法）。**

---

## 0. 摘要：實作時建議採用的欄位語意

| 建議欄位 | 建議定義 | 建議單位 | 證據等級 |
|---|---|---|---|
| `release_speed` / `launch_speed` | 球離手瞬間的速度 | mph（另存 m/s 供計算） | 已查證（LaneTrax 官方文件） |
| `foul_line_speed` | 球越過 foul line 時的速度 | mph | 已查證（USBC 以 17 mph「量在 arrows」為例說明時點的重要性；LaneTrax 定義 crossing foul line） |
| `arrow_speed` | 球通過 arrows 位置的速度 | mph | 已查證（USBC Boot Camp 說明以 arrows 為例；PBA 轉播媒體說法稱「前段」） |
| `entry_speed` / `impact_speed` | 撞瓶瞬間的速度 | mph | 已查證（LaneTrax、Specto 定義） |
| `rev_rate` | 球繞自身旋轉軸的轉動頻率 | RPM（revolutions per minute） | 已查證（USBC/BOWL.com） |
| `board` | 球在指定距離斷面的橫向板位 | board number（可為 .1/.5） | 已查證 |
| `entry_angle` | 球路徑在撞瓶前與橫向板線（board line）的夾角 | degree | 已查證 |
| `measurement_point` | 速度/角度/板位是沿球道哪一點或哪一段推估 | 明確列舉，不預設 | 必要設計要求 |
| `measurement_method` | release marker、radar/optical tracking、video frame tracking、AI model 等 | enum + free text | 必要設計要求 |

---

## 1. 已查證事實：PBA 轉播顯示的球速與轉速

### 1.1 PBA 官方資料能直接證明什麼

1. PBA 官方術語頁把 **revolutions** 定義為「球從釋出到撞上球瓶之間，球體繞圓周滾轉的次數」；這個定義描述的是單次投球總轉數，不是 RPM 的嚴格算法。（來源：https://www.pba.com/about/bowling-lingo）
2. 同一官方頁說明正軸點（PAP）通常是球手釋出時建立初始旋轉軸的球面位置；期暗示轉速／轉軸的物理起點應與 **release 後立即**有關。（來源：https://www.pba.com/about/bowling-lingo）
3. PBA 官方頁定義 **entry angle** 是球進入瓶 pocket 時相對於 pocket 的角度；角度增加通常會增加 strike rate。（來源：https://www.pba.com/about/bowling-lingo）
4. PBA 官方頁說明球道有 **39 個 boards**；右投手的「第一支箭頭」位於第 5 板，第五支箭頭是從右側數第 25 板；這確認 PBA 的板位是從球手持球側數起，不是永遠從畫面左側起算。（來源：https://www.pba.com/about/bowling-lingo）

### 1.2 PBA 官方未公開的量測定義

- **未查證到 PBA 官方規則或官方說明頁明文定義轉播畫面中的「ball speed」量測起點。** PBA 2024 規則書主要有比賽／ foul 定義，搜尋官方網站亦未找到 speed 起點的規格。（PBA 規則書：https://www.pba.com/sites/pba/files/2024-01/PBA%20RULE%20BOOK%202024%20Final_1-19-24%20(1).pdf）
- **未查證到 PBA 官方說明頁明文定義轉播 RPM 是「釋出初速」、「前段平均」或「撞瓶時」RPM。**
- 因此，不能把 PBA 轉播的單一「mph／RPM」欄位無條件稱為 release speed。

### 1.3 轉播慣用口徑：媒體與量測供應商資料

- Bowling World（保齡球零售／教學媒體）明確指出：PBA 電視的球速量在 **lane 的前段（front part of the lane）**，而一般業餘／球賽量測通常在球道後段，因此 TV 與一般球友數字不可直接比較；該文並列專業選手在 TV 上常見約 **18–20 mph**、一般球手約 **16–17 mph**。這是可信的業內解釋，但不是 PBA 官方規則。（來源：https://bowlingworld.com/blogs/pro-tips/ball-speed-measuring-and-optimizing-your-bowling-ball-s-speed）
- USBC／BOWL.com 的官方教育文以 **「17 mph, measured at the arrows」** 為例，並指出球在道上僅約 2–3 秒；這證明業界「mph」必須附量測點。（來源：https://bowl.com/what-s-your-rev-rate）
- 早期 PBA 轉播使用的 Specto SideTrack／Specto Performance 術語提供明確切點：平均速度由 release 到 entry 的時間與距離計算；entry speed 是球在 **57–59.5 ft** 的平均速度；entry board 是 **59.5 ft** 處板位；entry angle 是 **51–55 ft** 區段的球路角度；arrows board 是 **15 ft** 處板位。（來源：https://www.spectobowling.com/specto-terms）
- Specto 教學亦稱 entry speed 是球撞瓶時的速度，途中會損失約 **3–4 mph**。（來源：https://www.spectobowling.com/tutorialperformance）
- 實務上，PBA 轉播畫面曾被採用 Specto SideTrack 技術；但**未查證到 PBA 官方頁面逐季公告目前所有節目固定使用哪一套供應商或演算法**。（二手來源，證據等級較弱：https://www.nationalbowlingacademy.com/post/identifying-bowler-statistics）

### 1.4 結論

- 轉播顯示的球速通常是 **mph**；轉速通常是 **RPM**。
- **量測起點：不能一概而論。**歷史上至少有「lane front／arrows」與 Specto 的分段計算；官方未公開現行單一口徑。
- 若本專案解析 PBA 畫面，必須把估算點明確標成 `estimated_at`（例如 `front_lane_estimate`），不能無標示地寫成 `release_speed`。

---

## 2. 已查證事實：Strikee Bowling（iOS／Android）

### 2.1 它如何量測

- Strikee 官方網站說明其 **Video Tracker** 會記錄投球影片，比較預定球線與實際軌跡，並追蹤 **laydown（出手落點）、arrows、breakpoint、ball speed**。（來源：http://strikee.app/）
- iOS App Store 描述同樣寫道：錄製投球、分析球路、比較 intended line 與 actual trajectory、review speed，以及檢視 laydown、arrows、breakpoint；這證明其球速／軌跡分析是**影片處理式**功能，而非球鞋／球內感測器資料。（來源：https://apps.apple.com/us/app/strikee-bowling/id6757922003）
- Google Play 描述也把它稱為 Video Tracker，記錄並分析球路、review speed，同時追蹤 arrows、breakpoint 等。（來源：https://play.google.com/store/apps/details?id=com.strikee.app&hl=en-US）
- App Store 的版本說明另出現「lane-scanning previews」及「while your video is processing」，再次支持「上傳／處理影片後產生分析」的實作。（來源：https://apps.apple.com/us/app/strikee-bowling/id6757922003）

### 2.2 公開文件未說明之處

- **未查證到 Strikee 官方頁／商店頁明文說明 ball speed 是量在 release、foul line、arrows 或入口。**
- **未查證到 Strikee 公開頁說明 RPM／rev rate 的量測方法或旋轉軸定義。** 官方首頁與 App Store 功能清單只明示 speed，未列 RPM。
- 因此，不能聲稱 Strikee 已公開採用 radar、專用感測器或特定 frame-based 公式；只能確定它利用電話／影片分析 track shot。

### 2.3 結論

- Strikee 是以**手機影片分析**為核心的 bowling tracker／AI coach；官方明載可追蹤 speed 與路徑節點。（來源：http://strikee.app/；https://apps.apple.com/us/app/strikee-bowling/id6757922003）
- **speed 測到哪裡：未查證到官方公開說明，應標為未知，而非自行假設。**

---

## 3. 已查證事實：LaneTrax 是什麼、顯示哪些數據

### 3.1 身分與量測方式

- LaneTrax 是 **LaneTrax Inc.** 推出的 iPhone AI bowling analytics 應用；官方網站稱其為 pro-level tracking system，只需 iPhone 與 tripod，無需昂貴硬體。（來源：https://www.lanetrax.app/）
- 官方 Getting Started 說得更明確：把 iPhone 放在三腳架、辨識球道、自動偵測並記錄每一球，即時提供分析；FAQ 說 **不需額外感測器或硬體**，目前只支援 iOS。（來源：https://docs.lanetrax.app/getting-started）
- 因此它是**手機相機／AI 視覺追蹤系統**，不是 PBA 官方硬體系統，也不是已查證的 PBA shot tracker。

### 3.2 可顯示／計算的數據

LaneTrax 官方文件列出的超過 15 項 metric 包括：

- Foul line board：球越過 foul line 時的板位；
- Arrows board：球通過 arrows 時板位（例 7.5、9.0）；
- Entry board：進 pocket（1 瓶與其鄰瓶）時的板位；文件建議右投手理想值 17.5 board；
- Hook factor：hook 階段的橫向加速度，單位 boards/s²；
- Breakpoint board、breakpoint distance（自 foul line 至 breakpoint 的直線距離）；
- Launch angle：球離手時相對板線的初始角度；
- Launch speed：**球離手瞬間的速度，也是球在撞瓶前的最高速度**；
- Average speed：**release 至撞瓶全距離的平均速度**；
- Impact speed：**撞上球瓶瞬間的速度**；
- Impact angle（又稱 entry angle）：球進 pocket 撞瓶時的角度；文件稱最佳值為 **6 degrees**；
- Hook boards、max speed loss、speed loss（release 至撞瓶的總減速）、shot time；
- RPM：以「觀察球轉動」計算 rev rate。
（來源：https://docs.lanetrax.app/ios/newsessions/classic-mode）

App Store 摘要則列出 **ball speed、rev rate、launch angle、entry angle**，並可輸出 PDF 報告。（來源：https://apps.apple.com/us/app/lanetrax/id6475736816）

### 3.3 與 PBA 的關係

- LaneTrax 官網與文件**未宣稱是 PBA 官方系統**；未查證到 PBA 官方頁面將 LaneTrax 列為 PBA shot tracking 供應商。因此應把「LaneTrax＝PBA 官方 shot tracking」視為錯誤假設。（來源：https://www.lanetrax.app/；https://docs.lanetrax.app/getting-started）
- 官網也明確聲明 LaneTrax 與 Specto Bowling／Angular Velocity Oy 無 affiliation、endorsement 或 sponsorship；不可把兩者視為同一資料來源。（來源：https://www.lanetrax.app/）

---

## 4. 球速的物理定義差異

### 4.1 三種主要口徑

1. **Release／launch speed（出手速度）**：球離開手的瞬間速度，通常是全程最高值。LaneTrax 官方如此定義。（來源：https://docs.lanetrax.app/ios/newsessions/classic-mode）
2. **Foul-line speed（ foul line 球速）**：球通過 foul line 的瞬時速度；LaneTrax 的 foul-line metric 是該斷面的板位，而 USBC 與 PBA 轉播的PEED 口徑可落在 foul line 前段或 arrows，不能只看欄位名。（來源：https://docs.lanetrax.app/ios/newsessions/classic-mode；https://bowl.com/what-s-your-rev-rate）
3. **Entry／impact speed（進瓶／撞瓶速度）**：撞瓶前／撞瓶瞬間速度。Specto 用 57–59.5 ft 區段平均；LaneTrax 用撞瓶瞬間；兩者算法不完全相同。（來源：https://www.spectobowling.com/specto-terms；https://docs.lanetrax.app/ios/newsessions/classic-mode）

### 4.2 業界報導的常見數值

- USBC／BOWL.com 教學以 **17 mph at the arrows** 為代表；普通球手常見約 16–17 mph。（來源：https://bowl.com/what-s-your-rev-rate；https://bowlingworld.com/blogs/pro-tips/ball-speed-measuring-and-optimizing-your-bowling-ball-s-speed）
- Bowling World 稱 PBA 轉播常見專業值約 **18–20 mph**，但因轉播量測點較靠前。（來源：https://bowlingworld.com/blogs/pro-tips/ball-speed-measuring-and-optimizing-your-bowling-ball-s-speed）
- 第三方教育資料整理專業選手為 **release 約 20–22 mph、撞瓶約 17–18 mph**；這是合理口徑差異的二手整理，不應當作 PBA 官方值。（來源：https://www.bowlingball.com/BowlVersity/ideal-bowling-ball-speed；https://www.bowlingball.com/BowlVersity/bowling-ball-speed-chart）
- Specto 稱球在道上會損失約 **3–4 mph**。（來源：https://www.spectobowling.com/tutorialperformance）

### 4.3 推估／常見說法（非官方）

- 「專業選手約 16–19 mph」只有在把它理解為**已在箭頭／中後段量到的 speed**時才大致合理；若指 release speed，專業值常會較高（約 20–22 mph）。因此本專案不宜用單一「專業球速區間」驗證模型。
- 建議 UI 同時顯示 release speed、arrow speed、entry speed；若研究／轉播資料只給一個 speed，欄位名稱應是 `reported_speed`，並加 `reported_point` 或 `measurement_confidence`。

---

## 5. 轉速（RPM）的量測定義

### 5.1 已查證定義

- BOWL.com（USBC 所屬網站）說 rev rate 是球手賦予球的轉動量，以 **revolutions per minute（RPM）** 表示；RPM 是繞固定軸每分鐘完成完整轉數的頻率。（來源：https://bowl.com/what-s-your-rev-rate）
- 同一官方說明強調：球在道上只有約 2–3 秒，直接數整顆球的轉數會得到「revolutions per shot」，不是 RPM；最真實反映球手施加旋轉的时刻是 **release 後立即、手指離球時**。（來源：https://bowl.com/what-s-your-rev-rate）
- 官方 suggested method：找 PAP，利用貼在球上的膠帶標記軸，逐 frame 計算；但頁面文字疑似公式排版錯誤（寫「10 frames」及乘 15），**本專案不應直接實作該公式**，應改用「觀察 N 圈所經時間 t 秒，RPM = 60N/t」並做 frame rate 校正。（來源：https://bowl.com/what-s-your-rev-rate）
- PBA 官方術語將 revolutions 定義為 release 至 contact pins 間的總轉數，這是 shot revolutions，和 RPM 的時間正規化不同。（來源：https://www.pba.com/about/bowling-lingo）

### 5.2 撇取 spin rate 與 pure roll rate

- **未查證到 PBA、USBC 或 JPBA 官方文件把轉播 RPM 定義成純航向 roll rate，或要求先扣除 axis tilt／axis rotation 後再回推。**
- 業界量測的可見轉數主要是球體的總自轉（visual revolutions），不同系統對可見 logo、油紋、遮蔽及 release timing 的處理可造成數十 RPM 差異。論壇曾舉例同一選手在兩套系統相差約 40 RPM，但這只是使用者觀察，不是官方標準。（二手來源，證據等級弱：https://forum.maverickbowling.com/viewtopic.php?t=14262）
- 因此產品需把 `rev_rate_method` 明確標成 `visible_axis_revolutions_after_release` 或其他實際演算法，不能只標 RPM。

### 5.3 常見值域

- MOTIV 稱約 **300–350 RPM** 為一般平均區間，平均球速約 17–18 mph；PBA／高轉選手常高於此。（來源：https://www.motivbowling.com/blog/am-i-rev-or-speed-dominant.html）
- 常見 PBA 摘要值約 **300–450 RPM**，專業選手概括常見 **300–400+ RPM**；屬教育／第三方整理，不是 PBA 公布的選手強制分布。（來源：https://tablegameshub.com/bowling-ball-speed-calculator/；https://www.thesportofbowling.com/blog/bowling-terms/）
- 「專業選手約 300–500 RPM」可作合理工程先驗，但應容許 power players 超過 500，且不同量測方法不可直接比較。（來源：https://www.motivbowling.com/blog/am-i-rev-or-speed-dominant.html；https://www.thesportofbowling.com/blog/bowling-terms/）

---

## 6. PBA 轉播畫面數據條

### 6.1 可查證的欄位語意

- **Ball speed：mph。** PBA 官方未公開現行起點；歷史／產業說法是 lane 前段（常以 arrows 附近為代表）。（來源：https://bowlingworld.com/blogs/pro-tips/ball-speed-measuring-and-optimizing-your-bowling-ball-s-speed；https://bowl.com/what-s-your-rev-rate）
- **Rev rate／RPM：RPM。** 官方教育口徑以 release 後立即為最佳量測時點。（來源：https://bowl.com/what-s-your-rev-rate）
- **Board：板號，可含小數。** PBA 官方定義球道 39 boards、右投手從右側數；第一箭頭 5 板、第五箭頭 25 板。（來源：https://www.pba.com/about/bowling-lingo）
- **Entry angle：degree。** PBA 官方定義為相對 pocket 的進瓶角度；LaneTrax 也將 impact angle／entry angle 定義為撞瓶瞬間角度。（來源：https://www.pba.com/about/bowling-lingo；https://docs.lanetrax.app/ios/newsessions/classic-mode）
- Specto 的 entry angle 實際是 51–55 ft 區段球路角度，而 entry board 是 59.5 ft 板位；顯示「entry angle」不代表該角度是在撞瓶那一點直接量得。（來源：https://www.spectobowling.com/specto-terms）

### 6.2 PBA board 編號慣例

- 39 板由球手持球側算起：右投手從右 gutter 旁第 1 板數至左側第 39 板；左投手反向，中心仍為第 20 板。（USBC 教學原文搜尋摘要：https://images.bowl.com/bowl/media/legacy/internap/bowl/coaching/pdfs/Level%20IScript.pdf）
- PBA 第一箭頭＝第 5 板、第五箭頭＝第 25 板，證明右投板位由右側起算。（來源：https://www.pba.com/about/bowling-lingo）

### 6.3 未查證事項

- **未查證到 PBA 官方公布所有轉播數據條的固定欄位順序、字名、顯示精度或每季技術供應商。** 因此不應以某一季電視截圖推測「PBA 官方規格」。
- 若需要精確重建畫面，應保存每季／每節目測試影像並以該節目圖示為準。

---

## 7. Lane 幾何規格（USBC／JAPAN BOWLING）

### 7.1 寬度、板數

- PBA 官方說球道由 **39 strips／boards** 組成；合成道以仿木紋表示 board pattern。（來源：https://www.pba.com/about/bowling-lingo）
- USBC Equipment Specifications 的搜尋摘錄明确規定：**foul line lane-side 至 1 號 pin spot 中心＝60 ft ± 1/2 in**。（來源：https://bowl.com/getmedia/08ef148d-c0e4-4e00-9e0d-855ba4729ad5/equipment-specs-manual.pdf）
- 常見 playing surface 寬為 **41.5 in（約 1.05 m）**，分為 39 boards；不是每條 board 都剛好整整 1 inch（39 × 1.064 in ≈ 41.5 in）。（來源：https://en.wikipedia.org/wiki/Tenpin_bowling；PBA board 定義：https://www.pba.com/about/bowling-lingo）
- JAPAN BOWLING 官方認證規格給的是容許範圍：lane 寬 **1.0414 m（41 in）至 1.0668 m（42 in）**；含 gutters 寬 **60 in–60 1/4 in**。（來源：https://www.japan-bowling.or.jp/wp-content/uploads/2024/10/b0c0d0ee419bfca4c7b41c08e7cc9fdb.pdf）
- JPBA 所屬規則體系亦規定 foul line 至 1 號 pin spot 中心 **60 ft，容差 ±1/2 in（18.288 m ± 13 mm）**。（來源：https://jpba1.jp/mypage/notification/document/2025/JBO_BowlingStandardRules.pdf；https://japanbowling.org/wp-content/uploads/2026/06/JBOrule260514.pdf）

### 7.2 箭頭（arrows／darts／range finders）

- PBA 官方術語頁：10 個 dots 在 foul line 後 **7 ft**；7 支 arrows 排成三角形，從 foul line 後 **16 ft** 開始；依 USBC 規則在 **35 ft、40 ft** 另有 range finders。（來源：https://www.pba.com/about/bowling-lingo）
- **7 支箭頭**位於 **board 5、10、15、20、25、30、35**，每支相隔 5 boards；中心箭頭在第 20 板且通常離 foul line 最遠，形成 V 形排列。（來源：http://www.bowlersreference.com/Approach/Targeting/；https://www.flybowling.com/article/understanding-bowling-lane-boards-essential-knowledge-for-equipment-procurement.html）
- USBC 規則允許 arrows 起點位於 foul line 後約 **12–16 ft** 的範圍（各箭頭通常再依板位形成 V 形，最大箭頭（中心箭頭）較遠）；PBA 官方口徑則明確寫 **16 ft 開始**。（來源：https://www.bowlingball.com/BowlVersity/bowling-lane-specifications；https://www.pba.com/about/bowling-lingo）
- **JAPAN BOWLING 官方認證 PDF 中，本次未查證到其 arrows 的 12–16 ft 與 5-board 間距文字；不可直接宣稱 JPBA 與 USBC 細節完全相同。**（JAPAN BOWLING 規格總頁：https://www.japan-bowling.or.jp/wp-content/uploads/2024/10/b0c0d0ee419bfca4c7b41c08e7cc9fdb.pdf）

### 7.3 Foul line 至瓶台／pit

- 標準基準不是「foul line 至瓶台前緣」，而是 **foul line 至 1 號瓶 spot 中心 60 ft**。（來源：https://bowl.com/getmedia/08ef148d-c0e4-4e00-9e0d-855ba4729ad5/equipment-specs-manual.pdf）
- JAPAN BOWLING 認證規格另定義：從 foul line 至 pit（不含 tail plank）標準長 **19.1563 m = 62 ft 10 3/16 in**，容差 ±1/2 in；另以 foul line 至 1 號 pin spot 中心 18.288 m／60 ft、±1/2 in 作另一基準。（來源：https://www.japan-bowling.or.jp/wp-content/uploads/2024/10/b0c0d0ee419bfca4c7b41c08e7cc9fdb.pdf）
- **未查證到 JPBA／USBC 官方文件中「pin deck 前緣距 foul line」或「瓶台總長」的單一數字；上述 60 ft 是瓶位基準，不應誤標為瓶台前緣距離。**（USBC 規格：https://bowl.com/getmedia/08ef148d-c0e4-4e00-9e0d-855ba4729ad5/equipment-specs-manual.pdf）

### 7.4 建議用於幾何模型的標準座標

以 foul line 為 `y=0`、球道中心為 `x=0`：

- right-hand board 座標：`x = -41.5/2 + (board - 0.5) * 41.5/39` inches（board 20 中心約 x=0）；
- arrows：y = 192 in（16 ft），x 對應 boards 5/10/15/20/25/30/35；若要支援不同球館，需在 calibration 階段辨識實際箭頭深度；
- head pin spot：y = 720 in（60 ft），x=0；
- Pit 長度的認證值：y = 62 ft 10 3/16 in（JPBA/JAPAN BOWLING），但瓶台前緣仍需各場館校準。

---

## 8. Entry angle（進瓶角度）

### 8.1 已查證定義

- BOWL.com 定義 entry angle 為球路徑在撞擊 pocket 時與 boards 的夾角；右投手撞 1–3 pocket、左投手撞 1–2 pocket。經典理想區間約 **4–6 degrees**；低於約 3 degrees 偏直立，過陡則可能捲 4 瓶或造成 4–9 不穩。（來源：https://www.bowling.com/knowledge-hub/bowling-tips/entry-angle-is-everything-how-driving-the-5-pin-turns-poket-hits-into-strikes）
- LaneTrax 官方定義 impact angle（又稱 entry angle）為球進 pocket 撞瓶時的角度，並稱最佳值 **6 degrees**。（來源：https://docs.lanetrax.app/ios/newsessions/classic-mode）
- Specto 的實作則量 51–55 ft 區段的球路角度，作為 entry angle；並在 59.5 ft 量 entry board。（來源：https://www.spectobowling.com/specto-terms）
- 「entry angle」不等於「entry point／entry board」；同一進瓶板位可以有不同角度。（來源：https://www.bowling.com/knowledge-hub/bowling-tips/entry-angle-is-everything-how-driving-the-5-pin-turns-poket-hits-into-strikes）

### 8.2 角度參考線注意事項

- 實作時應以球道的橫向板線（與 foul line 平行）為 0° reference；正負號可依左右方向定義。
- PBA 官方的 words 是「相對 pocket 的角度」，LaneTrax／BOWL.com 是「相對 boards 的撞瓶路徑角」。工程上應明確採用後者並另存 pocket reference point。

---

## 9. 已查證事實 vs 推估／常見說法清單

### 9.1 已查證事實

- 39 boards；board 20 為中心；從持球側計數。（來源：https://www.pba.com/about/bowling-lingo；https://images.bowl.com/bowl/media/legacy/internap/bowl/coaching/pdfs/Level%20IScript.pdf）
- foul line 至 1 號瓶 spot 中心 60 ft ±1/2 in。（來源：https://bowl.com/getmedia/08ef148d-c0e4-4e00-9e0d-855ba4729ad5/equipment-specs-manual.pdf）
- 7 arrows，中央 board 20；PBA 口徑從 foul line 後 16 ft 開始；dots 在 7 ft。（來源：https://www.pba.com/about/bowling-lingo）
- LaneTrax 是 iPhone camera／AI tracker；明確區分 launch、average、impact speed，並列 entry angle、breakpoint、board、RPM 等。（來源：https://docs.lanetrax.app/getting-started；https://docs.lanetrax.app/ios/newsessions/classic-mode）
- Strikee 是 video tracker，能由錄影分析 speed 與球路節點。（來源：http://strikee.app/；https://apps.apple.com/us/app/strikee-bowling/id6757922003）
- RPM 是每分鐘完整自轉數；最可信的量測時點是 release 後立即。（來源：https://bowl.com/what-s-your-rev-rate）
- entry angle 理想區間約 4–6°，LaneTrax 最佳建議 6°。（來源：https://www.bowling.com/knowledge-hub/bowling-tips/entry-angle-is-everything-how-driving-the-5-pin-turns-poket-hits-into-strikes；https://docs.lanetrax.app/ios/newsessions/classic-mode）

### 9.2 推估／常見說法（非官方權威規格）

- PBA 現行轉播 speed 的精確量測點／演算法：**未查證到權威來源**；「front part of lane」是媒體說法。（來源：https://bowlingworld.com/blogs/pro-tips/ball-speed-measuring-and-optimizing-your-bowling-ball-s-speed）
- PBA 現行轉播 RPM 是否做 axis-roll 分量校正：**未查證到權威來源**。
- Strikee speed 究竟量在 foul line、arrows 或其他點：**未查證到官方說明**。
- LaneTrax 是否為 PBA 官方 tracking：**已查證顯示並無此官方關係；此說法應排除**。（來源：https://www.lanetrax.app/；https://docs.lanetrax.app/getting-started）
- 一般球手 16–17 mph、專業轉播 18–20 mph、專業 release 20–22 mph、entry 17–18 mph、專業 RPM 300–500：均為教育／產業整理，必須標註量測點，不可混用。（來源：https://bowl.com/what-s-your-rev-rate；https://bowlingworld.com/blogs/pro-tips/ball-speed-measuring-and-optimizing-your-bowling-ball-s-speed；https://www.bowlingball.com/BowlVersity/ideal-bowling-ball-speed；https://www.thesportofbowling.com/blog/bowling-terms/）
- 「JPBA 箭頭必為 5/10/15/20/25/30/35 boards、12–16 ft」：本次在 JPBA／JAPAN BOWLING 官方 PDF 僅查證到寬度、60 ft 與 pit 長，未查證到該箭頭明細，故本文件把它列為 USBC／一般規格，不列為已證實 JPBA 細節。

---

## 10. 對 bowling-tracker 實作的直接建議

1. **不要只存 `speed`。** 至少存：
   - `value_mph`
   - `measurement_point`：`release` / `foul_line` / `arrows` / `entry` / `estimated_front_lane` / `unknown`
   - `measurement_method`：`video_cv` / `manual_frame` / `reported_pba` / `vendor`
   - `uncertainty_mph`
2. **RPM 必須附量測時點與 method。** 若用 video CV：
   - 以 release 後可見軸／標誌的完整轉數 N 與經過時間 t（秒）計 `RPM = 60N/t`；
   - 排除 release 遮蔽與落地後階段；
   - 至少量 2–3 圈以降低 frame sampling error；
   - 不能把「整球 total revolutions」直接標 RPM。
3. **速度可用多點速度曲線。** 若模型能估計 release、arrow、entry，顯示三者，並以入口速度另存 `entry_speed`。
4. **Entry angle 要與 entry board 分開。** 前者是球路角度（度），後者是進瓶板位（board）；兩者不可互換。
5. **幾何校準固定採用 39 boards 與 60 ft head-pin 基準**，但箭頭深度及不同球館仍應影像校準；JPBA 箭頭細節另行降級標記。
6. **外部資料解析要記錄來源層級。** `official`（PBA/USBC/JAPAN BOWLING）、`vendor`（Strikee/LaneTrax/Specto）、`media`、`community`；不可把 community 推論包裝成 PBA 官方定義。

---

## 11. 來源索引（按可信度分層）

### 官方／規格

- PBA Bowling Lingo：https://www.pba.com/about/bowling-lingo
- PBA 2024 Rule Book：https://www.pba.com/sites/pba/files/2024-01/PBA%20RULE%20BOOK%202024%20Final_1-19-24%20(1).pdf
- USBC Equipment Specifications Manual：https://bowl.com/getmedia/08ef148d-c0e4-4e00-9e0d-855ba4729ad5/equipment-specs-manual.pdf
- USBC/BOWL.com Rev Rate：https://bowl.com/what-s-your-rev-rate
- USBC Coaching Level I：https://images.bowl.com/bowl/media/legacy/internap/bowl/coaching/pdfs/Level%20IScript.pdf
- JAPAN BOWLING 設施／設備認證規格：https://www.japan-bowling.or.jp/wp-content/uploads/2024/10/b0c0d0ee419bfca4c7b41c08e7cc9fdb.pdf
- JBO Bowling Rules（JPBA 網站）：https://jpba1.jp/mypage/notification/document/2025/JBO_BowlingStandardRules.pdf
- JBO Rules（另一官方站）：https://japanbowling.org/wp-content/uploads/2026/06/JBOrule260514.pdf

### 供應商／產品官方

- Strikee 官網：http://strikee.app/
- Strikee iOS App Store：https://apps.apple.com/us/app/strikee-bowling/id6757922003
- Strikee Google Play：https://play.google.com/store/apps/details?id=com.strikee.app&hl=en-US
- LaneTrax 官網：https://www.lanetrax.app/
- LaneTrax Getting Started：https://docs.lanetrax.app/getting-started
- LaneTrax Classic Mode metrics：https://docs.lanetrax.app/ios/newsessions/classic-mode
- LaneTrax App Store：https://apps.apple.com/us/app/lanetrax/id6475736816
- Specto terms／metric definitions：https://www.spectobowling.com/specto-terms
- Specto performance tutorial：https://www.spectobowling.com/tutorialperformance

### 產業／教育媒體（用於解釋，不視為官方規格）

- Bowling World — Ball Speed：https://bowlingworld.com/blogs/pro-tips/ball-speed-measuring-and-optimizing-your-bowling-ball-s-speed
- BOWL.com — Entry Angle：https://www.bowling.com/knowledge-hub/bowling-tips/entry-angle-is-everything-how-driving-the-5-pin-turns-poket-hits-into-strikes
- Bowling Ball — speed chart：https://www.bowlingball.com/BowlVersity/bowling-ball-speed-chart
- Bowling Ball — ideal speed：https://www.bowlingball.com/BowlVersity/ideal-bowling-ball-speed
- MOTIV — rev/speed dominant：https://www.motivbowling.com/blog/am-i-rev-or-speed-dominant.html
- Bowling lane targets reference：http://www.bowlersreference.com/Approach/Targeting/
