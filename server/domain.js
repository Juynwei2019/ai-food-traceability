import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const ROLES = ["field", "clerk", "planner", "supervisor"];
export class Problem extends Error {
  constructor(message, status = 400, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
export function requireValue(condition, message, status = 400, details) {
  if (!condition) throw new Problem(message, status, details);
}
export function weight(value, allowZero = false) {
  const text = String(value ?? "");
  requireValue(
    /^\d{1,7}(\.\d{1,6})?$/.test(text),
    "重量須為數字，最多六位小數、七位整數",
  );
  const [whole, fraction = ""] = text.split(".");
  const result = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, "0"));
  requireValue(allowZero ? result >= 0 : result > 0, "重量必須大於零");
  return result;
}
export const kg = (value) => value / 1_000_000;
export function scale(quantity, target, base) {
  const value = Number(
    (BigInt(quantity) * BigInt(target) + BigInt(base) / 2n) / BigInt(base),
  );
  requireValue(
    Number.isSafeInteger(value) && value > 0 && value <= 9_999_999_999_999,
    "換算後的重量超出範圍或小於儲存精度",
  );
  return value;
}
export function timestamp(value) {
  requireValue(
    typeof value === "string" && /(?:Z|[+-]\d{2}:\d{2})$/.test(value),
    "請提供含時區的有效日期時間",
  );
  const date = new Date(value);
  requireValue(Number.isFinite(date.getTime()), "日期時間格式不正確");
  return date.toISOString();
}
function textValue(value, label, max = 200) {
  requireValue(
    typeof value === "string" &&
      value.trim().length > 0 &&
      value.trim().length <= max,
    `請填寫${label}（最多 ${max} 字）`,
  );
  return value.trim();
}

export function createStore(
  path,
  { seed = true, clock = () => new Date().toISOString() } = {},
) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  let inTransaction = false;
  const transaction = (operation) => {
    if (inTransaction) return operation();
    db.exec("BEGIN IMMEDIATE");
    inTransaction = true;
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    } finally {
      inTransaction = false;
    }
  };
  const authorize = (role, allowed) =>
    requireValue(allowed.includes(role), "請切換至對應作業角色後操作", 403);
  const item = (id) => {
    const result = get("SELECT * FROM items WHERE id=?", Number(id));
    requireValue(result, "找不到品項", 404);
    return result;
  };
  const order = (id) => {
    const result = get("SELECT * FROM orders WHERE id=?", Number(id));
    requireValue(result, "找不到製令", 404);
    return result;
  };
  const latest = (id) =>
    get(
      "SELECT * FROM records WHERE order_id=? ORDER BY revision DESC LIMIT 1",
      Number(id),
    );
  const confirmed = (id) =>
    get(
      "SELECT * FROM records WHERE order_id=? AND status='confirmed' ORDER BY revision DESC LIMIT 1",
      Number(id),
    );
  const activeBom = (itemId, now = clock()) =>
    get(
      `SELECT * FROM boms WHERE item_id=? AND status='approved'
    AND scheduled_at<=? AND approved_at<=? ORDER BY MAX(scheduled_at,approved_at) DESC,version DESC LIMIT 1`,
      Number(itemId),
      now,
      now,
    );
  const recordSnapshot = (recordId) => {
    const record = get("SELECT * FROM records WHERE id=?", recordId);
    return {
      ...record,
      inputs: all(
        "SELECT lot_id,quantity FROM inputs WHERE record_id=? ORDER BY lot_id",
        recordId,
      ),
    };
  };
  const event = (recordId, action, role, reason, before) =>
    run(
      `INSERT INTO record_events
    (record_id,action,role,reason,before_data,after_data,created_at) VALUES (?,?,?,?,?,?,?)`,
      recordId,
      action,
      role,
      reason,
      before ? JSON.stringify(before) : null,
      JSON.stringify(recordSnapshot(recordId)),
      clock(),
    );

  function state() {
    return {
      items: all("SELECT * FROM items ORDER BY id"),
      boms: all("SELECT * FROM boms ORDER BY item_id,version DESC").map(
        (bom) => ({
          ...bom,
          base: kg(bom.base_qty),
          effectiveAt: bom.approved_at
            ? [bom.scheduled_at, bom.approved_at].sort().at(-1)
            : null,
          active: activeBom(bom.item_id)?.id === bom.id,
          lines: all("SELECT * FROM bom_lines WHERE bom_id=?", bom.id).map(
            (line) => ({ ...line, quantity: kg(line.quantity) }),
          ),
        }),
      ),
      orders: all("SELECT * FROM orders ORDER BY id DESC").map((row) => ({
        ...row,
        target: kg(row.target_qty),
        materials: all(
          "SELECT * FROM order_materials WHERE order_id=?",
          row.id,
        ).map((line) => ({ ...line, quantity: kg(line.quantity) })),
        lot: get("SELECT * FROM lots WHERE order_id=?", row.id),
        latest: serializeRecord(latest(row.id)),
        confirmed: serializeRecord(confirmed(row.id)),
      })),
      lots: all("SELECT * FROM lots ORDER BY id").map((lot) => ({
        ...lot,
        quantity: lot.order_id
          ? confirmed(lot.order_id)
            ? kg(confirmed(lot.order_id).output_qty)
            : null
          : kg(lot.initial_qty),
        available: !lot.order_id || Boolean(confirmed(lot.order_id)),
      })),
      now: clock(),
    };
  }
  function serializeRecord(record) {
    if (!record) return null;
    return {
      ...record,
      output: kg(record.output_qty),
      inputs: all("SELECT * FROM inputs WHERE record_id=?", record.id).map(
        (line) => ({ ...line, quantity: kg(line.quantity) }),
      ),
    };
  }
  function createBom(body, role, draftId = null) {
    authorize(role, ["planner"]);
    return transaction(() => {
      const existing =
        draftId === null
          ? null
          : get("SELECT * FROM boms WHERE id=?", Number(draftId));
      if (draftId !== null)
        requireValue(existing?.status === "draft", "僅草稿可以修改", 409);
      const product = item(body.item_id);
      if (existing)
        requireValue(
          existing.item_id === product.id,
          "修改草稿時須維持原生產品項",
        );
      requireValue(product.type !== "raw", "原材料不能建立生產配方");
      const base = weight(body.base);
      const scheduled = timestamp(body.scheduled_at);
      const reason = textValue(body.reason, "配方說明");
      requireValue(
        Array.isArray(body.lines) && body.lines.length > 0,
        "請至少加入一項物料",
      );
      const seen = new Set();
      const lines = body.lines.map((line) => {
        requireValue(line && typeof line === "object", "物料資料格式不正確");
        const material = item(line.item_id);
        requireValue(
          material.type !== "finished" && material.id !== product.id,
          "投入物料須為其他原料或半成品",
        );
        requireValue(!seen.has(material.id), "同一配方的物料不可重複");
        seen.add(material.id);
        return { id: material.id, quantity: weight(line.quantity) };
      });
      // Check every saved version so future approvals cannot create a recursive BOM.
      const reaches = (from, target, visited = new Set()) => {
        if (from === target) return true;
        if (visited.has(from)) return false;
        visited.add(from);
        return all(
          "SELECT DISTINCT l.item_id FROM bom_lines l JOIN boms b ON b.id=l.bom_id WHERE b.item_id=?",
          from,
        ).some((row) => reaches(row.item_id, target, visited));
      };
      requireValue(
        !lines.some((line) => reaches(line.id, product.id)),
        "配方形成循環引用，請調整投入物料",
      );
      const version = get(
        "SELECT COALESCE(MAX(version),0)+1 AS next FROM boms WHERE item_id=?",
        product.id,
      ).next;
      let id;
      if (existing) {
        id = existing.id;
        run(
          "UPDATE boms SET base_qty=?,scheduled_at=?,reason=? WHERE id=?",
          base,
          scheduled,
          reason,
          id,
        );
        run("DELETE FROM bom_lines WHERE bom_id=?", id);
      } else {
        id = Number(
          run(
            "INSERT INTO boms(item_id,version,base_qty,status,scheduled_at,reason) VALUES (?,?,?,'draft',?,?)",
            product.id,
            version,
            base,
            scheduled,
            reason,
          ).lastInsertRowid,
        );
      }
      for (const line of lines)
        run(
          "INSERT INTO bom_lines(bom_id,item_id,quantity) VALUES (?,?,?)",
          id,
          line.id,
          line.quantity,
        );
      return { id };
    });
  }
  function bomAction(id, action, role) {
    authorize(role, action === "approve" ? ["supervisor"] : ["planner"]);
    return transaction(() => {
      const bom = get("SELECT * FROM boms WHERE id=?", Number(id));
      requireValue(bom, "找不到 BOM", 404);
      if (action === "submit") {
        requireValue(bom.status === "draft", "此配方已送審", 409);
        run("UPDATE boms SET status='pending' WHERE id=?", bom.id);
      } else {
        requireValue(bom.status === "pending", "僅待核准配方可以核准", 409);
        run(
          "UPDATE boms SET status='approved', approved_at=?,approved_role=? WHERE id=?",
          clock(),
          role,
          bom.id,
        );
      }
      return { id: bom.id };
    });
  }
  function openOrder(body, role) {
    authorize(role, ["planner"]);
    return transaction(() => {
      const product = item(body.item_id);
      const bom = activeBom(product.id);
      requireValue(bom, "此品項目前沒有已生效的配方");
      requireValue(
        Number(body.bom_id) === bom.id,
        "生效配方已變更，請重新檢視用料",
        409,
      );
      const previous = get(
        "SELECT * FROM orders WHERE item_id=? ORDER BY opened_at DESC,id DESC LIMIT 1",
        product.id,
      );
      const changed = previous && previous.bom_id !== bom.id;
      if (changed) {
        requireValue(
          body.acknowledged === true && body.previous_order_id === previous.id,
          "BOM 版本與上一張製令不同，請確認新版配方後開立",
          409,
          {
            versionChanged: true,
            previousOrderId: previous.id,
            previousBomId: previous.bom_id,
            bomId: bom.id,
          },
        );
      }
      const target = weight(body.target);
      const unit = textValue(body.unit, "生產單位", 60);
      const now = clock();
      const next = get("SELECT COALESCE(MAX(id),0)+1 AS next FROM orders").next;
      const code = `MO-${String(next).padStart(6, "0")}`;
      const id = Number(
        run(
          `INSERT INTO orders(code,item_id,bom_id,target_qty,unit,opened_at,previous_order_id,acknowledged_at,role)
        VALUES (?,?,?,?,?,?,?,?,?)`,
          code,
          product.id,
          bom.id,
          target,
          unit,
          now,
          previous?.id ?? null,
          changed ? now : null,
          role,
        ).lastInsertRowid,
      );
      for (const line of all(
        "SELECT * FROM bom_lines WHERE bom_id=?",
        bom.id,
      )) {
        run(
          "INSERT INTO order_materials(order_id,item_id,quantity) VALUES (?,?,?)",
          id,
          line.item_id,
          scale(line.quantity, target, bom.base_qty),
        );
      }
      const lotCode = `${product.type === "semi" ? "S" : "F"}${String(id).padStart(6, "0")}`;
      run(
        "INSERT INTO lots(code,item_id,order_id) VALUES (?,?,?)",
        lotCode,
        product.id,
        id,
      );
      return { id, code };
    });
  }
  function checkInputs(orderId, lines) {
    requireValue(
      Array.isArray(lines) && lines.length > 0,
      "請至少填寫一筆投入",
    );
    const outputLot = get("SELECT id FROM lots WHERE order_id=?", orderId);
    const seen = new Set();
    return lines.map((line) => {
      requireValue(line && typeof line === "object", "投入資料格式不正確");
      const lot = get("SELECT * FROM lots WHERE id=?", Number(line.lot_id));
      requireValue(lot, "投入批號不存在");
      requireValue(!seen.has(lot.id), "相同批號請彙總為一筆");
      seen.add(lot.id);
      requireValue(
        !lot.order_id || confirmed(lot.order_id),
        "半成品來源尚未經主管確認",
      );
      requireValue(
        item(lot.item_id).type !== "finished",
        "成品批次不能作為投入",
      );
      const reachesOutput = (lotId, visited = new Set()) => {
        if (lotId === outputLot.id) return true;
        if (visited.has(lotId)) return false;
        visited.add(lotId);
        const source = get("SELECT order_id FROM lots WHERE id=?", lotId);
        const record = source?.order_id ? confirmed(source.order_id) : null;
        return record
          ? all("SELECT lot_id FROM inputs WHERE record_id=?", record.id).some(
              (input) => reachesOutput(input.lot_id, visited),
            )
          : false;
      };
      requireValue(
        !reachesOutput(lot.id),
        "投入會形成批次循環，請重新選擇來源",
      );
      return { lotId: lot.id, quantity: weight(line.quantity) };
    });
  }
  function submitRecord(orderId, body, role) {
    authorize(role, ["clerk"]);
    return transaction(() => {
      const currentOrder = order(orderId);
      const previous = latest(currentOrder.id);
      requireValue(
        (body.expected_record_id ?? null) === (previous?.id ?? null),
        "生產紀錄已更新，請重新載入",
        409,
      );
      requireValue(
        previous?.status !== "pending",
        "紀錄已送主管確認，請先核對或退回",
        409,
      );
      const reason = previous ? textValue(body.reason, "修改原因") : "";
      const output = weight(body.output, true);
      const completed = timestamp(body.completed_at);
      requireValue(
        completed >= currentOrder.opened_at && completed <= clock(),
        "完工時間須介於製令開立與目前時間之間",
      );
      const lines = checkInputs(currentOrder.id, body.inputs);
      const id = Number(
        run(
          `INSERT INTO records(order_id,revision,output_qty,completed_at,status,reason,entered_role,submitted_at)
        VALUES (?,?,?,?,'pending',?,?,?)`,
          currentOrder.id,
          (previous?.revision ?? 0) + 1,
          output,
          completed,
          reason,
          role,
          clock(),
        ).lastInsertRowid,
      );
      for (const line of lines)
        run(
          "INSERT INTO inputs(record_id,lot_id,quantity) VALUES (?,?,?)",
          id,
          line.lotId,
          line.quantity,
        );
      event(
        id,
        previous ? "correct_and_submit" : "submit",
        role,
        reason,
        previous ? recordSnapshot(previous.id) : null,
      );
      return { id };
    });
  }
  function recordAction(id, action, body, role) {
    authorize(role, ["supervisor"]);
    return transaction(() => {
      const record = get("SELECT * FROM records WHERE id=?", Number(id));
      requireValue(
        record && record.status === "pending",
        "紀錄已被處理，請重新載入",
        409,
      );
      requireValue(
        latest(record.order_id).id === record.id,
        "此修訂已非最新版本",
        409,
      );
      const before = recordSnapshot(record.id);
      if (action === "confirm") {
        checkInputs(
          record.order_id,
          before.inputs.map((line) => ({
            lot_id: line.lot_id,
            quantity: kg(line.quantity).toFixed(6),
          })),
        );
        run(
          "UPDATE records SET status='confirmed',confirmed_role=?,confirmed_at=? WHERE id=?",
          role,
          clock(),
          record.id,
        );
      } else {
        textValue(body.reason, "退回原因");
        run("UPDATE records SET status='returned' WHERE id=?", record.id);
      }
      event(record.id, action, role, body.reason ?? "", before);
      return { id: record.id };
    });
  }
  function history(orderId) {
    order(orderId);
    return all(
      `SELECT e.*,r.revision FROM record_events e JOIN records r ON r.id=e.record_id WHERE r.order_id=? ORDER BY e.id DESC`,
      Number(orderId),
    ).map((row) => ({
      ...row,
      before: row.before_data ? JSON.parse(row.before_data) : null,
      after: JSON.parse(row.after_data),
    }));
  }
  function trace(lotId, direction) {
    requireValue(["backward", "forward"].includes(direction), "追溯方向不正確");
    const root = get("SELECT * FROM lots WHERE id=?", Number(lotId));
    requireValue(root, "找不到批號", 404);
    const links =
      all(`SELECT i.lot_id AS source,l.id AS target,i.quantity,r.order_id FROM inputs i
      JOIN records r ON r.id=i.record_id JOIN lots l ON l.order_id=r.order_id
      WHERE r.status='confirmed' AND r.revision=(SELECT MAX(r2.revision) FROM records r2 WHERE r2.order_id=r.order_id AND r2.status='confirmed')`);
    const visit = (id, ancestors = new Set()) => {
      const lot = get("SELECT * FROM lots WHERE id=?", id);
      const sourceRecord = lot.order_id ? confirmed(lot.order_id) : null;
      const nextPath = new Set(ancestors).add(id);
      const children = links
        .filter(
          (edge) =>
            (direction === "backward" ? edge.target : edge.source) === id,
        )
        .map((edge) => {
          const childId = direction === "backward" ? edge.source : edge.target;
          requireValue(!nextPath.has(childId), "批次資料存在循環", 409);
          return {
            quantity: kg(edge.quantity),
            orderId: edge.order_id,
            node: visit(childId, nextPath),
          };
        });
      return {
        ...lot,
        item: item(lot.item_id),
        confirmed: !lot.order_id || Boolean(sourceRecord),
        quantity: sourceRecord
          ? kg(sourceRecord.output_qty)
          : lot.initial_qty
            ? kg(lot.initial_qty)
            : null,
        children,
      };
    };
    return visit(root.id);
  }
  const store = {
    db,
    all,
    get,
    run,
    state,
    activeBom,
    createBom,
    bomAction,
    openOrder,
    submitRecord,
    recordAction,
    history,
    trace,
    transaction,
  };
  if (seed && !get("SELECT id FROM items LIMIT 1"))
    transaction(() => seedData(store, clock));
  return store;
}

function seedData(store, clock) {
  store.transaction(() => {
    const { run } = store;
    const items = [
      [1, "RM-001", "鳳梨", "raw"],
      [2, "RM-002", "西瓜", "raw"],
      [3, "SF-001", "鳳梨丁", "semi"],
      [4, "SF-002", "西瓜丁", "semi"],
      [5, "FG-001", "鮮切水果盒", "finished"],
    ];
    for (const row of items)
      run("INSERT INTO items(id,code,name,type) VALUES (?,?,?,?)", ...row);
    for (const row of [
      [
        1,
        "R000001",
        1,
        "青田農產",
        "DEMO-IN-001",
        "2026-12-01",
        "2026-12-15",
        weight("100"),
      ],
      [
        2,
        "R000002",
        1,
        "南方果園",
        "DEMO-IN-002",
        "2026-12-02",
        "2026-12-16",
        weight("80"),
      ],
      [
        3,
        "R000003",
        2,
        "青田農產",
        "DEMO-IN-003",
        "2026-12-01",
        "2026-12-14",
        weight("150"),
      ],
    ]) {
      run(
        "INSERT INTO lots(id,code,item_id,supplier,source_reference,received_on,expires_on,initial_qty) VALUES (?,?,?,?,?,?,?,?)",
        ...row,
      );
    }
  });
  const since = "2026-01-01T00:00:00.000Z";
  for (const recipe of [
    { product: 3, lines: [{ item_id: 1, quantity: "10" }] },
    { product: 4, lines: [{ item_id: 2, quantity: "10" }] },
    {
      product: 5,
      lines: [
        { item_id: 3, quantity: "4" },
        { item_id: 4, quantity: "6" },
      ],
    },
  ]) {
    const { id } = store.createBom(
      {
        item_id: recipe.product,
        base: "10",
        scheduled_at: since,
        reason: "食品追蹤追溯範例配方",
        lines: recipe.lines,
      },
      "planner",
    );
    store.bomAction(id, "submit", "planner");
    store.bomAction(id, "approve", "supervisor");
    store.run("UPDATE boms SET approved_at=? WHERE id=?", since, id);
  }
  function make(product, target, inputs) {
    const bom = store.activeBom(product);
    const { id } = store.openOrder(
      {
        item_id: product,
        bom_id: bom.id,
        target,
        unit: product === 5 ? "包裝組" : "前處理組",
      },
      "planner",
    );
    store.run(
      "UPDATE orders SET opened_at=? WHERE id=?",
      "2026-12-03T01:00:00.000Z",
      id,
    );
    const record = store.submitRecord(
      id,
      { output: target, completed_at: "2026-12-03T03:00:00.000Z", inputs },
      "clerk",
    );
    store.recordAction(record.id, "confirm", {}, "supervisor");
    return store.get("SELECT id FROM lots WHERE order_id=?", id).id;
  }
  const pineappleA = make(3, "40", [{ lot_id: 1, quantity: "40" }]);
  const pineappleB = make(3, "30", [{ lot_id: 2, quantity: "30" }]);
  const watermelon = make(4, "90", [{ lot_id: 3, quantity: "90" }]);
  make(5, "50", [
    { lot_id: pineappleA, quantity: "12" },
    { lot_id: pineappleB, quantity: "8" },
    { lot_id: watermelon, quantity: "30" },
  ]);
  make(5, "50", [
    { lot_id: pineappleA, quantity: "20" },
    { lot_id: watermelon, quantity: "30" },
  ]);
  const { id } = store.openOrder(
    { item_id: 5, bom_id: store.activeBom(5).id, target: "30", unit: "包裝組" },
    "planner",
  );
  // Seed a pending record for the supervisor flow.
  const pending = store.openOrder(
    {
      item_id: 3,
      bom_id: store.activeBom(3).id,
      target: "12",
      unit: "前處理組",
    },
    "planner",
  );
  store.submitRecord(
    pending.id,
    {
      output: "12",
      completed_at: clock(),
      inputs: [{ lot_id: 2, quantity: "12" }],
    },
    "clerk",
  );
  return id;
}
