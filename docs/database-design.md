# 食品追蹤追溯模擬資料表草案

本稿依 2026-12-04 討論，以 BOM 維護、製令、生產登錄三個模組規劃資料。原材料批次與來源採預設範例資料。設計依據見 [系統分析紀錄](system-analysis-log.md)。

## HTML MVP 實作補充

首版介面採原生 HTML、CSS、JavaScript，後端採 Python 3.11 以上版本與 SQLite。下方 PostgreSQL 型別為原設計提案，實際結構見 [schema.sql](../server/schema.sql)。MVP 將重量以百萬分之一 kg 的整數保存，比例換算採精確整數運算並四捨五入至六位小數。

實作表名依序為 items、lots、boms、bom_lines、orders、order_materials、records、inputs、record_events，共九張。操作角色、核准與確認時間保存在相關資料中。更正建立新的生產紀錄修訂，既有已確認修訂供查詢使用，直到新版確認。

## 設計提案與待確認事項

資料型別暫以 PostgreSQL 表達。主鍵採 bigint identity，日期採 date，時間採 timestamptz，顯示時區暫採 Asia/Taipei。重量暫採 numeric(18,6)，以 kg 表示，支援小數。小數位數、四捨五入方式及資料庫選型待確認。

本稿先以重量物料規劃，包材的計數單位待確認。BOM 基準產量可依配方填寫，製令以目標重量按比例換算。

配方核准與生產紀錄確認採下拉式選單切換作業角色進行模擬。資料設計提案以文字欄位保存操作當下的角色，切換角色後保留原歷程。個別人員姓名的記錄方式待確認。品項與來源資料先隨範例提供。

## 資料表總覽

| 模組 | 資料表 | 用途 |
|---|---|---|
| 共用範例資料 | items | 原材料、半成品、成品的品項資料 |
| 共用批次資料 | lots | 原材料來源批次與製令產出批次 |
| BOM 維護 | bom_versions | 配方版本、基準重量、核准及生效時間 |
| BOM 維護 | bom_lines | 各版本的物料理論用量 |
| 製令 | work_orders | 生產品項、目標重量與採用版本 |
| 製令 | work_order_materials | 開立時保存的理論用料 |
| 生產登錄 | production_records | 每張製令的產出重量、登錄修訂與確認狀態 |
| 生產登錄 | production_inputs | 各修訂中按物料批號彙總的實際投入量 |
| 生產登錄 | production_record_events | 修改前後內容、原因、送審及確認歷程 |

## 關聯圖

```mermaid
erDiagram
    items ||--o{ bom_versions : produces
    bom_versions ||--|{ bom_lines : contains
    items ||--o{ bom_lines : component
    items ||--o{ work_orders : produces
    bom_versions ||--o{ work_orders : selected_version
    work_orders ||--|{ work_order_materials : preserves
    items ||--o{ work_order_materials : component
    items ||--o{ lots : identifies
    work_orders o|--o| lots : produces
    work_orders ||--o{ production_records : revisions
    production_records ||--o{ production_inputs : contains
    lots ||--o{ production_inputs : consumed
    production_records ||--o{ production_record_events : history
```

原料批次直接帶來源資料。半成品與成品批次連到來源製令。每張製令完成生產登錄時必須已有一個產出批次。

## 欄位草案

各表皆有 id 主鍵及 created_at 建立時間。下表的「必填」可包含狀態轉換時才需要填寫的欄位。

### items 品項

| 欄位 | 型別 | 規則 |
|---|---|---|
| code | text | 必填、唯一的品項代碼 |
| name | text | 必填，品名 |
| item_type | text | raw_material、semi_finished、finished_product |
| is_active | boolean | 是否可供新資料選用 |

品項類型在被引用後固定。停用的品項仍可供歷史查詢。

### lots 批次

| 欄位 | 型別 | 規則 |
|---|---|---|
| lot_code | text | 必填，全系統唯一；原料範例採 R 加六位數字 |
| item_id | bigint FK | 必填，連 items |
| source_work_order_id | bigint FK | 半成品、成品連 work_orders，唯一；原料留空 |
| supplier_name | text | 原料範例的供應商名稱 |
| source_reference | text | 原料來源識別碼，區分進貨次別 |
| received_on | date | 原料範例進貨日期 |
| expires_on | date | 原料有效日期；半成品、成品填寫規則待確認 |
| initial_quantity_kg | numeric(18,6) | 原料範例初始數量，必須大於零；製令產出重量由生產紀錄提供 |

不同來源或進貨次別，即使日期相同也建立不同批次。日期欄位可重複。原料批次帶物料、供應商、來源識別碼、日期及數量。製令產出批次的品項必須與來源製令的生產品項一致。

半成品分裝成多桶、多袋時共用同一批次資料。

### bom_versions 配方版本

| 欄位 | 型別 | 規則 |
|---|---|---|
| product_item_id | bigint FK | 必填，連 items，類型為半成品或成品 |
| version_no | integer | 必填，同品項內唯一的版本序號 |
| base_output_kg | numeric(18,6) | 必填、大於零，配方基準產量 |
| status | text | 草案採 draft、pending、approved、rejected |
| scheduled_effective_at | timestamptz | 送審時必填，指定生效時間 |
| approved_at | timestamptz | 核准時填寫 |
| approved_by_role | text | 核准時選取的模擬角色 |
| change_reason | text | 配方變更說明 |

實際生效時間由指定時間與核准時間的較晚者計算。查詢當下已核准且已到生效時間的版本，依實際生效時間由近到遠選取。若有同時生效版本，暫以版本序號較大者優先，此規則待確認。

已核准的配方內容固定，調整時建立新版本。已開製令繼續引用原版本。

### bom_lines 配方明細

| 欄位 | 型別 | 規則 |
|---|---|---|
| bom_version_id | bigint FK | 必填，連 bom_versions |
| material_item_id | bigint FK | 必填，連 items，原材料或半成品 |
| theoretical_quantity_kg | numeric(18,6) | 必填、大於零，該基準產量的理論用量 |

同一版本與物料組合唯一。用量不含加工耗損。半成品透過自己的 BOM 定義配方。需驗證物料與產出品項不同，且多層 BOM 無循環引用。

### work_orders 製令

| 欄位 | 型別 | 規則 |
|---|---|---|
| order_no | text | 必填、唯一，編碼待確認 |
| product_item_id | bigint FK | 必填，連 items，半成品或成品 |
| bom_version_id | bigint FK | 必填，連 bom_versions，品項須一致 |
| target_output_kg | numeric(18,6) | 必填、大於零，目標產量 K |
| production_unit_name | text | 生產單位，暫以文字表示 |
| opened_at | timestamptz | 必填，正式開立時間 |
| previous_work_order_id | bigint FK | 開立時比較的同品項上一張製令，首次留空 |
| version_change_acknowledged_at | timestamptz | 版本不同時，草案採確認提醒後才正式開立 |

開立交易中選定最新生效版本、比較上一張製令、建立製令與理論用料。確認提醒期間若版本或比較對象改變，須重新比較。首次開立的提醒方式待確認。

每張製令的產出批號以 lots.source_work_order_id 唯一關聯，避免在兩處重複保存。製令開立後目標產量調整的處理方式待確認，草案先固定開立時內容。

### work_order_materials 製令理論用料

| 欄位 | 型別 | 規則 |
|---|---|---|
| work_order_id | bigint FK | 必填，連 work_orders |
| material_item_id | bigint FK | 必填，連 items |
| theoretical_quantity_kg | numeric(18,6) | 必填、大於零，開立時換算並保存 |

同一製令與物料組合唯一。理論用量＝目標產量 ÷ BOM 基準產量 × BOM 明細用量。保存後供歷史查詢，保留計算所引用的原 BOM 版本。

### production_records 生產登錄修訂

| 欄位 | 型別 | 規則 |
|---|---|---|
| work_order_id | bigint FK | 必填，連 work_orders |
| revision_no | integer | 必填，同製令內唯一，由 1 遞增 |
| actual_output_kg | numeric(18,6) | 送主管確認時必填，草案允許零產出 |
| status | text | 草案採 draft、pending、confirmed、returned |
| completed_at | timestamptz | 生產完成時間，與輸入系統的時間分開 |
| entered_by_role | text | 登錄時選取的模擬角色 |
| submitted_at | timestamptz | 送主管確認時間 |
| confirmed_at | timestamptz | 主管確認時間 |
| confirmed_by_role | text | 確認時選取的模擬角色 |
| correction_reason | text | 修訂既有紀錄時必填 |

每個修訂包含該製令完整投入清單與產出重量。確認時鎖定該修訂；更正以複製前版建立新修訂處理，重新送主管確認。

草案採同製令僅一個編輯中或待確認修訂。正式追溯查詢使用已確認的最高修訂號；更正待確認期間仍顯示前次已確認資料，另提示更正中。首次尚未確認的紀錄標示為待確認，模擬查詢的顯示方式待確認。

### production_inputs 實際投入彙總

| 欄位 | 型別 | 規則 |
|---|---|---|
| production_record_id | bigint FK | 必填，連 production_records |
| input_lot_id | bigint FK | 必填，連 lots，原料或半成品批次 |
| actual_input_kg | numeric(18,6) | 必填、大於零，紙本彙總實際投入量 |

同一修訂與投入批次組合唯一。投入物料由 lots.item_id 取得。同一品項不同批號分筆，相同批號多次投入合計一筆。

確認時須驗證投入批次來源存在，且製令產出與投入間無自我引用或循環。BOM 以外用料、缺少預期物料、投入量超出範例數量等情境的提示或阻擋規則待確認。

### production_record_events 操作與更正歷程

| 欄位 | 型別 | 規則 |
|---|---|---|
| production_record_id | bigint FK | 必填，連 production_records |
| action | text | create、edit、submit、return、confirm |
| actor_role | text | 必填，操作當下選取的模擬角色 |
| reason | text | 更正時必填，退回原因規則待確認 |
| before_data | jsonb | 修改前的紀錄主檔與投入明細，新建時可空 |
| after_data | jsonb | 修改後的紀錄主檔與投入明細 |

操作時間使用 created_at。更正建立新修訂時保留前一版完整內容作為比較基準。主檔、明細與歷程在同一交易保存，歷程採追加方式。

## 完整性與查詢

- 所有外鍵皆建立可支援關聯查詢的索引，優先重用以該欄位開頭的唯一索引。
- 投入批次反查建立 production_inputs(input_lot_id, production_record_id) 索引。
- BOM 選版可使用品項、狀態索引，搭配指定生效時間與核准時間判斷。
- 同品項上一張製令以 opened_at、id 排序，並建立對應複合索引。取消製令是否納入比較待確認。
- 保留被引用的配方、批次及製令，刪除關聯採 RESTRICT。正式開立、批次建立、送審、確認與更正均以交易保持資料一致，重試依唯一鍵避免重複建立。
- 重量以精確十進位計算。若選定小數精度造成正數用料捨入為零，應提示調整精度；顯示精度與保存精度需一併確認。

## 追蹤追溯路徑

向後追溯從成品 lots 開始，沿來源製令找到最新已確認的 production_records，再讀 production_inputs 的投入 lots。遇到半成品批次，持續沿其來源製令展開，直到原材料及來源資料。

向前追蹤從原料或半成品 lots 開始，反查最新已確認修訂中的 production_inputs，找到使用它的製令與產出 lots，再繼續展開後續用途。

同批半成品分給多張製令、同張製令投入多個半成品批號，皆由 production_inputs 表達。每次查詢僅選各製令的一個有效確認修訂，以免重複計算歷史版本。

## 範例資料驗證情境

品項與數量於建立範例時選定。範例至少串接兩批同品項半成品與兩張成品製令，呈現其中一批半成品供兩張成品製令使用，且其中一張成品製令投入兩批半成品。每張半成品製令均有可回查的原料來源。

設計檢查涵蓋原料來源查回、原料去向展開、每製令唯一產出批次、保留原配方用量、逾時核准生效，以及更正後採用最新確認修訂。
