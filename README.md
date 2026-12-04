# ai-food-traceability
AI-powered food traceability and anomaly audit system for fresh food manufacturing.

## HTML MVP

使用原生 HTML、CSS、JavaScript 開發介面，Python 提供 API，SQLite 保存模擬資料。

### 啟動

需要 Python 3.11 或更新版本，執行所需套件皆為 Python 標準函式庫。

```sh
python3 -m server.app
```

瀏覽器開啟執行主機的連接埠 3000。可透過 `PORT` 指定其他連接埠，開發時使用 `python3 -m server.app --reload` 在 Python 程式或資料結構檔變更時自動重啟後端。

若已安裝 Node.js 與 npm，也可沿用 `npm start`、`npm run dev` 啟動指令，兩者均呼叫 Python 後端。

首次啟動會建立 `data/tracelab.sqlite` 並載入範例。後續啟動沿用資料，開啟同一服務的瀏覽器可查看相同內容。`DB_PATH` 可指定另一個 SQLite 檔案路徑。

### 操作流程

- 右上角下拉選單切換現場生產人員、行政人員、生產管理行政人員及生產主管。
- 生產管理行政人員可建立配方草稿、複製新版、送核准及開立製令。
- 生產主管可核准配方。已核准配方在指定時間生效，逾時核准即生效。
- 行政人員依製令登錄按物料與批號彙總的投入量，以及實際產出重量，送主管確認。
- 生產主管可確認或填原因退回紀錄。更正時由行政人員填寫原因，建立新修訂，再送主管確認。
- 批號追溯可選向後查來源或向前查去向，使用各製令最新已確認修訂。更正待確認時沿用前次已確認資料並提示更正中。

原料範例有三個批次，生產資料包含兩批鳳梨丁、一批西瓜丁、兩批已確認水果盒、一張待登錄及一張待確認製令。可由 `F000004` 向後查看混批來源，或由 `S000001` 向前查看分批使用去向。

### MVP 採用的設計預設

- 重量以 kg 輸入，最多六位小數。資料庫以百萬分之一 kg 的整數保存，比例計算採整數運算並四捨五入至六位小數。
- 每張製令開立時產生唯一的半成品或成品批號，格式為 `S` 或 `F` 加六位以上流水號。
- 模擬角色會連同操作時間保存在紀錄中。角色切換用於實驗操作。
- 同時生效的 BOM 依較大的版本序號選取，核准後配方內容固定。草稿可修改，也可複製內容建立下一版。
- 已開立製令保存原 BOM 與理論用量。生產紀錄可更正並保留修訂歷程。

### 開發檢查

```sh
python3 -m compileall -q server
python3 -m unittest discover -s server -p 'test_*.py' -v
```

Python 測試使用獨立資料庫，檢查重量精度、配方生效、版本提醒、更正歷程、雙向追溯、並行送出及 SQLite 重啟保存。`npm test` 也會執行同一組 Python 測試；`npm run check` 另以 Node.js 檢查瀏覽器 JavaScript 語法。

### 檔案

- `public/index.html` 為 HTML 入口。
- `public/js/` 依模組組織瀏覽器原生 JavaScript。
- `public/styles.css` 定義版面與手機響應式樣式。
- `server/app.py` 提供 HTTP API 與 HTML 靜態檔案服務。
- `server/domain.py` 包含 SQLite 資料操作、業務規則與範例初始化。
- `server/schema.sql` 定義資料表，`server/test_domain.py` 包含後端測試。
- [系統分析文件](docs/system-analysis.md) 與 [資料表草案](docs/database-design.md) 提供需求與設計背景。
