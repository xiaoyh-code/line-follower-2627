# 紅帝王蟹分選線 · MuJoCo × SO‑101

這個目錄包含可獨立執行的船上分選仿真，供操作者用虛擬腕鏡示範翻蟹及搬運，並讓其他 AI agent 重建模型、修改控制器、驗證分流。所有相機及機械臂都在模擬環境內。不要啟動手機相機、讀取 USB 串口或接通實體馬達。

![工位俯視配置](workcell-plan.svg)

## 1　第一次接手，先跑通這條路

建議用 Node 22.12+ 或相容新版、npm、支援 WebGL 2 與 WebAssembly 的瀏覽器。已附上 GLB、MJCF、手臂網格和關節路徑，日常操作只需 Node。以下指令從這份 README 所在目錄執行。

```sh
npm ci
npm run dev -- --host 127.0.0.1 --port 55732 --strictPort
```

打開 [獨立模擬器](http://127.0.0.1:55732/station/)。若你是在完整 Simulation 專案的根目錄啟動 Vite，請用 [專案內的入口](http://127.0.0.1:55732/examples/king-crab/station/)。兩個入口選一個即可。端口已佔用時先看正在運行的頁面，或另選端口。直接雙擊 HTML 會令模組、WASM 和網格的載入受限。

1. 等右上角顯示「運行中」。全景可旋轉縮放，視角選單可轉到腕鏡。
2. 選「按殼闊分流」，保留 55 mm 教學門檻，先送標準蟹，再送細蟹。標準蟹應沿主帶入艙，細蟹應由第二支臂搬到副帶。每次等上一隻完成或入格後再送下一隻。
3. 選「試車 · 覆核路徑」，待緩衝格編號亮起後點選緩衝格。看第三支臂的腕鏡及該個案三張影像，輸入覆核人代號，選擇送入艙或放流。確認格位清空、完成數加一。
4. 在個案記錄按「下載影像同記錄」。解壓後核對三張 PNG 和一份 JSON。重新整理頁面會清空本次記錄，先下載需要保留的資料。

## 2　手動示範與交接

### 1 號臂從側面夾住，再順時針翻至腹面向上

等輸送線空閒並清空覆核格，選「手動示範」及 1 號臂。這個模式會在工位放一隻練習蟹。先開錄製，確認夾爪由近臂一側水平接近殼邊，按「夾實並附著」。只調夾爪開度不會建立附著。若位置超出容許範圍，先調肩、肘和腕俯仰，再夾一次。

提起至蟹腳離開帶面。從腕鏡朝夾爪看的方向，逐步把腕轉由約 +1.57 rad 減到 −1.57 rad。用外部全景核對蟹與腕部一起轉，腹甲向上後降低並放開。腕鏡本身隨腕旋轉，蟹在鏡中相對穩定是正常現象。不要另寫一段相反方向的蟹旋轉動畫。

### 2 號臂接收細蟹

可直接切去 2 號練習樣本，或回到流水線，選細蟹並勾選「自動驗出細蟹後，交我手動搬運」。後者會保留同一個案編號及量度記錄。等到程式切入 2 號腕鏡後開始錄製，夾住、提起、橫移到副帶上方，再降低放開。副帶中心在世界 Y = −0.30 m。放手位置不合適時，控制器會保留附著並提示重新對位。

### 3 號臂人工覆核

3 號 SO‑101 安裝在可移動的龍門架。選格時，龍門架把腕鏡帶到該格。人工決定去向，控制器按既定路徑送出。第三支臂目前由覆核命令和龍門架定位驅動。可逐關節錄製的工位為 1 號和 2 號。

### 示範檔

停止錄製後下載 `mujoco-joint-demo.json`。每個 step 有模擬時間 time、手臂編號 arm、指令 targets、實際關節位置 positions、附著索引 attached 及蟹姿態 crab。arm 從 1 起算，attached 從 0 起算，null 表示已放開。附著時 orientation 為 [x,y,z,w]，MuJoCo free joint 內部為 [w,x,y,z]。腕鏡影格以 camera 和 JPEG data URL 放入部分 step。

關節記錄目標為 30 Hz，腕鏡約每 0.2 秒一張。實際間距受瀏覽器渲染影響，重播或訓練請用 time 對齊。這是自訂示範格式。要轉成 LeRobot Dataset，先固定關節次序、分開 observation.state 和 action、解碼影像、按照時間戳配對，再切分成功和失敗 episode。尚未提供已訓練的策略或真機移植驗證。

## 3　判定、尺寸和資料來源

| 模式 | 系統做甚麼 | 適合驗證 |
| --- | --- | --- |
| 按殼闊分流 | 底視有效殼闊中位數大於門檻留艙，小於門檻轉副帶，等於門檻或無有效數值送覆核 | 尺寸及兩臂動作 |
| 依影像及觀察判定 | 讀取人工輸入的腳數、殼形、棘刺、性別與影像質素，結合兩個量度視角 | 證據不足、衝突及邊界處理 |
| 三種試車路徑 | 操作者指定目的地，保存原判定與實際路由 | 單獨測試出口及人工操作 |

完整規則要求 5 至 10 組時間遞增的資料，至少 5 組且過半有效配對。底視與斜視差異超過 2 mm、投票衝突、觀察不清楚或臨界樣本進覆核。品種需要最少兩票一致，且無相反票。八隻可見附肢加殼長寬比大於 0.9 會觸發疑似斷腳雪蟹覆核，這條規則仍需實物資料驗證。55 mm 只用於示範。按殼闊分流會略過品種、性別及跨鏡差異限制。

固定相機為 top、oblique、bottom，腕鏡為 wrist1 至 wrist3。沿用原 LeRobot 預覽的 640×360、名義 30 fps。拍攝時以同一模擬狀態投影，按 50 mm 平面基準換算。量度使用模擬器提供的背甲網格遮罩，底視用理想透射剪影。背甲有弧度，側刺尖離開基準平面會造成兩個鏡頭的量度差異。現有模型沒有可靠的雌雄標籤，分類準確率及光學量度精度仍待驗證。

個案 ZIP 的 top.png、oblique.png、bottom.png 是最後一組同步影像。record.json 保留每組量度、示範門檻、原始觀察、判定、試車路由、覆核人和已發生的事件。待完成後才下載可取得完整事件序列。記錄只存在當前頁面記憶體。

## 4　模型是怎樣做出來的

![原創程序化紅帝王蟹](king-crab-preview.png)

蟹由 [generate_king_crab.py](generate_king_crab.py) 以 Python 和 NumPy 建模。程式逐點生成背甲、棘刺、腹板、口器、眼睛、觸鬚、左右不等大的鉗及三對步足，計算三角面、法線和頂點顏色，直接寫成 [king-crab.glb](king-crab.glb)。蟹的網格由本專案生成，沒有下載現成蟹模型。形態參考 Alaska Sea Grant 的 *Biological Field Techniques for Lithodid Crabs* 及 [阿拉斯加漁獵部門物種資料](https://www.adfg.alaska.gov/index.cfm?adfg=redkingcrab.printerfriendly)。預覽圖用 Blender 渲染。這版的可編輯來源是 Python。

原尺寸裸殼寬 160 mm，連刺寬 178 mm，足展 619 mm。Shell_width_L_bare / Shell_width_R_bare 標示殼邊，Gauge_tip_L_spines_included / Gauge_tip_R_spines_included 標示側刺尖。GLB 以米為單位，+Y 向上、−Z 向前。匯入 MuJoCo 後 (x,y,z) 轉為 (−z,−x,y)，再乘 0.36。標準樣本的理論刺尖跨度為 64.08 mm，細蟹在瀏覽器再乘 0.72，沿用同一碰撞代理。畫面量到的毫米值可能與理論跨度不同。

SO‑101 的關節、慣量、機械臂外形及 STL 來自 [MuJoCo Menagerie / RobotStudio SO‑101](https://github.com/google-deepmind/mujoco_menagerie/tree/main/robotstudio_so101)，保留 [上游 XML](station/so101/so101.xml) 及 [Apache 2.0 授權](station/so101/LICENSE)。本專案加入三個安裝位、控制器、手腕相機、蟹與輸送設備。請勿把第三方機械臂描述為自行繪製。

**下次建模偏好**　用戶裝好 Blender 後，請用 Blender 直接建模，交付可編輯的 .blend 及仿真 GLB。先另存新版本，保留網格分件、原點、實際單位、量度標記及殼部命名。先測試匯入器再替換原檔。現有轉換器假定索引三角面、已套用的節點變換、POSITION、NORMAL 及 8 位 COLOR_0。Blender 匯出時的材質、浮點顏色、交錯緩衝區或多 primitive 可能需要修改解析器。切勿執行舊生成器覆蓋手工編修的模型。

## 5　給 AI agent 的程式導覽

| 檔案 | 職責與修改時要檢查的地方 |
| --- | --- |
| [layout.js](station/layout.js) | 米制工位位置。主帶方向 +X，世界 +Z 向上，緩衝區在 +Y，副帶在 −Y。改佈局時同步改 Python 幾何、IK 和鏡頭。 |
| [build_workcell.py](station/build_workcell.py) | 轉換蟹網格及色彩，建立透明帶、機架、緩衝格、相機及 11 個蟹實例。依次加入手臂及腕鏡，重建原生模型 ZIP。 |
| [add_so101.py](station/add_so101.py)、[wrist_cameras.py](station/wrist_cameras.py) | 複製上游手臂並分配 r1_、r2_、r3_ 前綴。以 SciPy 逆運動學求兩支臂各 61 個姿態，寫入 arm-paths.json。 |
| [controller.js](station/controller.js) | 固定步長推進 mj_step、更新伺服目標、記錄工序、管理十格、處理手動及覆核。附著用 inverse(T_tool) × T_crab 保存相對姿態，移動時用 T_tool × T_relative 還原。 |
| [display.js](station/display.js) | Three.js 讀取 MuJoCo 世界矩陣、繪製 GLB、生成相機影像及殼遮罩。注意腕鏡矩陣要每次更新。 |
| [inspection.js](station/inspection.js) | 投影校準、輪廓量度、跨幀統計、完整判定與覆核事件。 |
| [app.js](station/app.js) | 載入 WASM 與 VFS、接駁 UI 及控制器、處理尺寸模式與試車、下載證據和示範。 |
| [scene-plan.md](scene-plan.md) | 原始研究設計、待驗證假設及船上尺寸限制。運行行為以本 README 和測試為準。 |

正常順序為 start → intake → a1_lift → a1_flip → a1_lower → to_scan → scan → decide。留艙沿主帶離開，剔除由 2 號臂接手，覆核經 index_store 進格，再由 resolve 指令送出。十格全滿時停止入料。舊名稱 a1_roll、a2_push 仍是路徑參數，真實關節名稱請查 r1_、r2_、r3_。MuJoCo 解算伺服關節，送帶、附著和排隊由程式指定蟹的 freejoint 位姿。未驗證摩擦抓持、跌落、夾壓或在船隻搖晃下的可靠性。

## 6　重建、測試及交付

在副本或獨立分支重建。第一條 Python 指令會重新產生蟹 GLB，第二條會重寫模型、路徑及 ZIP。只改控制器或網頁時直接執行 npm test 和 npm run build。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install numpy==2.2.6 scipy==1.17.1 mujoco==3.6.0
.venv/bin/python generate_king_crab.py --width-mm 160
.venv/bin/python station/build_workcell.py
npm test
npm run build
npm run preview -- --host 127.0.0.1
```

重建測試使用 Python 3.12。瀏覽器及 Node 測試使用鎖檔中的 @mujoco/mujoco 4.0.1。預覽用終端列出的連接埠加上 /station/。原生 MuJoCo 使用者可解壓 [場景包](station/workcell-mjcf.zip)，保留 assets/ 和 XML 的相對位置，載入 workcell.xml。自動流程、錄製和覆核由 JS 驅動，請在瀏覽器測試整條線。

每次交付前執行以下核對。

- 跑 [控制測試](station/controller.test.mjs) 和 [判讀測試](station/inspection.test.mjs)。確認翻轉未鬆爪前背甲朝下、兩個出口不同、覆核格可重用及細蟹能手動交接。
- 在瀏覽器實試標準蟹、細蟹及人工覆核，用腕鏡錄短片段，讀回 JSON 的時間戳和附著狀態。不要只看畫面是否載入。
- 如遇空白畫面，先檢查 WASM、GLB、XML 和 assets 的 HTTP 回應，以及 WebGL 2。若只有原生場景失敗，檢查 XML 引用路徑。若出現反向翻轉，查腕關節符號及工具相對矩陣，避免把同一旋轉套用兩次。
- 使用原始資料時保留來源和授權。修訂時記下哪些是幾何事實、哪些是演示假設、哪些經過測試。不要把單一模型試車結果當成真實漁獲辨識、法規核准或真機安全驗證。
