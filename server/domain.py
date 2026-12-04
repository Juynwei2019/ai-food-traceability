"""SQLite persistence and food traceability business rules."""

from contextlib import contextmanager
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
import json
import re
import sqlite3
import threading

ROLES = ("field", "clerk", "planner", "supervisor")
MAX_WEIGHT = 9_999_999_999_999


class Problem(Exception):
    def __init__(self, message, status=400, details=None):
        super().__init__(message)
        self.status = status
        self.details = details or {}


def require(condition, message, status=400, details=None):
    if not condition:
        raise Problem(message, status, details)


def weight(value, allow_zero=False):
    text = (
        format(Decimal(str(value)), "f")
        if isinstance(value, float)
        else str(value) if value is not None else ""
    )
    require(
        re.fullmatch(r"[0-9]{1,7}(\.[0-9]{1,6})?", text),
        "重量須為數字，最多六位小數、七位整數",
    )
    whole, _, fraction = text.partition(".")
    result = int(whole) * 1_000_000 + int(fraction.ljust(6, "0"))
    require(result >= 0 if allow_zero else result > 0, "重量必須大於零")
    return result


def kg(value):
    return value / 1_000_000


def scale(quantity, target, base):
    result = (quantity * target + base // 2) // base
    require(0 < result <= MAX_WEIGHT, "換算後的重量超出範圍或小於儲存精度")
    return result


def timestamp(value):
    require(
        isinstance(value, str) and re.search(r"(?:Z|[+-][0-9]{2}:[0-9]{2})$", value),
        "請提供含時區的有效日期時間",
    )
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        require(parsed.tzinfo is not None, "日期時間格式不正確")
        return (
            parsed.astimezone(timezone.utc)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z")
        )
    except (ValueError, OverflowError) as error:
        raise Problem("日期時間格式不正確") from error


def utc_now():
    return (
        datetime.now(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def text_value(value, label, maximum=200):
    require(
        isinstance(value, str) and 0 < len(value.strip()) <= maximum,
        f"請填寫{label}（最多 {maximum} 字）",
    )
    return value.strip()


def identifier(value):
    require(
        isinstance(value, (str, int))
        and not isinstance(value, bool)
        and re.fullmatch(r"[0-9]{1,15}", str(value)),
        "資料識別碼不正確",
    )
    result = int(value)
    require(result > 0, "資料識別碼不正確")
    return result


def authorize(role, allowed):
    require(role in allowed, "請切換至對應作業角色後操作", 403)


class Store:
    def __init__(self, path, *, seed=True, clock=utc_now):
        if str(path) != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.clock = clock
        self.db = sqlite3.connect(
            str(path), isolation_level=None, check_same_thread=False
        )
        self.db.row_factory = sqlite3.Row
        self.db.executescript(Path(__file__).with_name("schema.sql").read_text())
        self.db.execute("PRAGMA journal_mode = WAL")
        self.db.execute("PRAGMA busy_timeout = 5000")
        if seed:
            with self.transaction():
                if not self.get("SELECT id FROM items LIMIT 1"):
                    self.seed_data()

    def close(self):
        with self.lock:
            self.db.close()

    def all(self, sql, *args):
        with self.lock:
            return [dict(row) for row in self.db.execute(sql, args).fetchall()]

    def get(self, sql, *args):
        with self.lock:
            row = self.db.execute(sql, args).fetchone()
            return dict(row) if row else None

    def run(self, sql, *args):
        with self.lock:
            return self.db.execute(sql, args)

    @contextmanager
    def transaction(self):
        with self.lock:
            # Nested business operations participate in the outer atomic action.
            if self.db.in_transaction:
                yield
                return
            self.db.execute("BEGIN IMMEDIATE")
            try:
                yield
                self.db.execute("COMMIT")
            except BaseException:
                self.db.execute("ROLLBACK")
                raise

    def item(self, item_id):
        result = self.get("SELECT * FROM items WHERE id=?", identifier(item_id))
        require(result, "找不到品項", 404)
        return result

    def order(self, order_id):
        result = self.get("SELECT * FROM orders WHERE id=?", identifier(order_id))
        require(result, "找不到製令", 404)
        return result

    def latest(self, order_id):
        return self.get(
            "SELECT * FROM records WHERE order_id=? ORDER BY revision DESC LIMIT 1",
            order_id,
        )

    def confirmed(self, order_id):
        return self.get(
            "SELECT * FROM records WHERE order_id=? AND status='confirmed' ORDER BY revision DESC LIMIT 1",
            order_id,
        )

    def active_bom(self, item_id, now=None):
        now = now or self.clock()
        return self.get(
            """SELECT * FROM boms WHERE item_id=? AND status='approved'
            AND scheduled_at<=? AND approved_at<=?
            ORDER BY MAX(scheduled_at,approved_at) DESC,version DESC LIMIT 1""",
            identifier(item_id),
            now,
            now,
        )

    def record_snapshot(self, record_id):
        return {
            **self.get("SELECT * FROM records WHERE id=?", record_id),
            "inputs": self.all(
                "SELECT lot_id,quantity FROM inputs WHERE record_id=? ORDER BY lot_id",
                record_id,
            ),
        }

    def event(self, record_id, action, role, reason, before):
        self.run(
            """INSERT INTO record_events
            (record_id,action,role,reason,before_data,after_data,created_at) VALUES (?,?,?,?,?,?,?)""",
            record_id,
            action,
            role,
            reason,
            json.dumps(before, ensure_ascii=False) if before else None,
            json.dumps(self.record_snapshot(record_id), ensure_ascii=False),
            self.clock(),
        )

    def serialize_record(self, record):
        if not record:
            return None
        return {
            **record,
            "output": kg(record["output_qty"]),
            "inputs": [
                {**line, "quantity": kg(line["quantity"])}
                for line in self.all(
                    "SELECT * FROM inputs WHERE record_id=?", record["id"]
                )
            ],
        }

    def state(self):
        with self.lock:
            now = self.clock()
            boms = []
            for bom in self.all("SELECT * FROM boms ORDER BY item_id,version DESC"):
                active = self.active_bom(bom["item_id"], now)
                boms.append(
                    {
                        **bom,
                        "base": kg(bom["base_qty"]),
                        "effectiveAt": (
                            max(bom["scheduled_at"], bom["approved_at"])
                            if bom["approved_at"]
                            else None
                        ),
                        "active": bool(active and active["id"] == bom["id"]),
                        "lines": [
                            {**line, "quantity": kg(line["quantity"])}
                            for line in self.all(
                                "SELECT * FROM bom_lines WHERE bom_id=?", bom["id"]
                            )
                        ],
                    }
                )
            orders = []
            for order in self.all("SELECT * FROM orders ORDER BY id DESC"):
                orders.append(
                    {
                        **order,
                        "target": kg(order["target_qty"]),
                        "materials": [
                            {**line, "quantity": kg(line["quantity"])}
                            for line in self.all(
                                "SELECT * FROM order_materials WHERE order_id=?",
                                order["id"],
                            )
                        ],
                        "lot": self.get(
                            "SELECT * FROM lots WHERE order_id=?", order["id"]
                        ),
                        "latest": self.serialize_record(self.latest(order["id"])),
                        "confirmed": self.serialize_record(self.confirmed(order["id"])),
                    }
                )
            lots = []
            for lot in self.all("SELECT * FROM lots ORDER BY id"):
                record = self.confirmed(lot["order_id"]) if lot["order_id"] else None
                quantity = kg(record["output_qty"]) if record else None
                if not lot["order_id"]:
                    quantity = kg(lot["initial_qty"])
                lots.append(
                    {
                        **lot,
                        "quantity": quantity,
                        "available": not lot["order_id"] or bool(record),
                    }
                )
            return {
                "items": self.all("SELECT * FROM items ORDER BY id"),
                "boms": boms,
                "orders": orders,
                "lots": lots,
                "now": now,
            }

    def create_bom(self, body, role, draft_id=None):
        authorize(role, ("planner",))
        with self.transaction():
            existing = (
                self.get("SELECT * FROM boms WHERE id=?", identifier(draft_id))
                if draft_id is not None
                else None
            )
            if draft_id is not None:
                require(
                    existing and existing["status"] == "draft", "僅草稿可以修改", 409
                )
            product = self.item(body.get("item_id"))
            if existing:
                require(
                    existing["item_id"] == product["id"], "修改草稿時須維持原生產品項"
                )
            require(product["type"] != "raw", "原材料不能建立生產配方")
            base = weight(body.get("base"))
            scheduled = timestamp(body.get("scheduled_at"))
            reason = text_value(body.get("reason"), "配方說明")
            require(
                isinstance(body.get("lines"), list) and body["lines"],
                "請至少加入一項物料",
            )
            seen, lines = set(), []
            for line in body["lines"]:
                require(isinstance(line, dict), "物料資料格式不正確")
                material = self.item(line.get("item_id"))
                require(
                    material["type"] != "finished" and material["id"] != product["id"],
                    "投入物料須為其他原料或半成品",
                )
                require(material["id"] not in seen, "同一配方的物料不可重複")
                seen.add(material["id"])
                lines.append((material["id"], weight(line.get("quantity"))))

            def reaches(source, target, visited):
                if source == target:
                    return True
                if source in visited:
                    return False
                visited.add(source)
                return any(
                    reaches(row["item_id"], target, visited)
                    for row in self.all(
                        "SELECT DISTINCT l.item_id FROM bom_lines l JOIN boms b ON b.id=l.bom_id WHERE b.item_id=?",
                        source,
                    )
                )

            require(
                not any(
                    reaches(material_id, product["id"], set())
                    for material_id, _ in lines
                ),
                "配方形成循環引用，請調整投入物料",
            )
            if existing:
                bom_id = existing["id"]
                self.run(
                    "UPDATE boms SET base_qty=?,scheduled_at=?,reason=? WHERE id=?",
                    base,
                    scheduled,
                    reason,
                    bom_id,
                )
                self.run("DELETE FROM bom_lines WHERE bom_id=?", bom_id)
            else:
                version = self.get(
                    "SELECT COALESCE(MAX(version),0)+1 AS next FROM boms WHERE item_id=?",
                    product["id"],
                )["next"]
                bom_id = self.run(
                    "INSERT INTO boms(item_id,version,base_qty,status,scheduled_at,reason) VALUES (?,?,?,'draft',?,?)",
                    product["id"],
                    version,
                    base,
                    scheduled,
                    reason,
                ).lastrowid
            for material_id, quantity in lines:
                self.run(
                    "INSERT INTO bom_lines(bom_id,item_id,quantity) VALUES (?,?,?)",
                    bom_id,
                    material_id,
                    quantity,
                )
            return {"id": bom_id}

    def bom_action(self, bom_id, action, role):
        require(action in ("submit", "approve"), "找不到此操作", 404)
        authorize(role, ("supervisor",) if action == "approve" else ("planner",))
        with self.transaction():
            bom = self.get("SELECT * FROM boms WHERE id=?", identifier(bom_id))
            require(bom, "找不到 BOM", 404)
            if action == "submit":
                require(bom["status"] == "draft", "此配方已送審", 409)
                self.run("UPDATE boms SET status='pending' WHERE id=?", bom["id"])
            else:
                require(bom["status"] == "pending", "僅待核准配方可以核准", 409)
                self.run(
                    "UPDATE boms SET status='approved',approved_at=?,approved_role=? WHERE id=?",
                    self.clock(),
                    role,
                    bom["id"],
                )
            return {"id": bom["id"]}

    def open_order(self, body, role):
        authorize(role, ("planner",))
        with self.transaction():
            product = self.item(body.get("item_id"))
            bom = self.active_bom(product["id"])
            require(bom, "此品項目前沒有已生效的配方")
            require(
                identifier(body.get("bom_id")) == bom["id"],
                "生效配方已變更，請重新檢視用料",
                409,
            )
            previous = self.get(
                "SELECT * FROM orders WHERE item_id=? ORDER BY opened_at DESC,id DESC LIMIT 1",
                product["id"],
            )
            changed = previous and previous["bom_id"] != bom["id"]
            if changed:
                require(
                    body.get("acknowledged") is True
                    and body.get("previous_order_id") == previous["id"],
                    "BOM 版本與上一張製令不同，請確認新版配方後開立",
                    409,
                    {
                        "versionChanged": True,
                        "previousOrderId": previous["id"],
                        "previousBomId": previous["bom_id"],
                        "bomId": bom["id"],
                    },
                )
            target = weight(body.get("target"))
            unit = text_value(body.get("unit"), "生產單位", 60)
            now = self.clock()
            next_id = self.get("SELECT COALESCE(MAX(id),0)+1 AS next FROM orders")[
                "next"
            ]
            code = f"MO-{next_id:06d}"
            order_id = self.run(
                """INSERT INTO orders(code,item_id,bom_id,target_qty,unit,opened_at,previous_order_id,acknowledged_at,role)
                VALUES (?,?,?,?,?,?,?,?,?)""",
                code,
                product["id"],
                bom["id"],
                target,
                unit,
                now,
                previous["id"] if previous else None,
                now if changed else None,
                role,
            ).lastrowid
            for line in self.all("SELECT * FROM bom_lines WHERE bom_id=?", bom["id"]):
                self.run(
                    "INSERT INTO order_materials(order_id,item_id,quantity) VALUES (?,?,?)",
                    order_id,
                    line["item_id"],
                    scale(line["quantity"], target, bom["base_qty"]),
                )
            prefix = "S" if product["type"] == "semi" else "F"
            self.run(
                "INSERT INTO lots(code,item_id,order_id) VALUES (?,?,?)",
                f"{prefix}{order_id:06d}",
                product["id"],
                order_id,
            )
            return {"id": order_id, "code": code}

    def check_inputs(self, order_id, lines):
        require(isinstance(lines, list) and lines, "請至少填寫一筆投入")
        output_lot = self.get("SELECT id FROM lots WHERE order_id=?", order_id)
        require(output_lot, "製令尚無產出批號")
        seen, result = set(), []

        def reaches_output(lot_id, visited):
            if lot_id == output_lot["id"]:
                return True
            if lot_id in visited:
                return False
            visited.add(lot_id)
            source = self.get("SELECT order_id FROM lots WHERE id=?", lot_id)
            record = (
                self.confirmed(source["order_id"])
                if source and source["order_id"]
                else None
            )
            return bool(record) and any(
                reaches_output(line["lot_id"], visited)
                for line in self.all(
                    "SELECT lot_id FROM inputs WHERE record_id=?", record["id"]
                )
            )

        for line in lines:
            require(isinstance(line, dict), "投入資料格式不正確")
            lot = self.get(
                "SELECT * FROM lots WHERE id=?", identifier(line.get("lot_id"))
            )
            require(lot, "投入批號不存在")
            require(lot["id"] not in seen, "相同批號請彙總為一筆")
            seen.add(lot["id"])
            require(
                not lot["order_id"] or self.confirmed(lot["order_id"]),
                "半成品來源尚未經主管確認",
            )
            require(
                self.item(lot["item_id"])["type"] != "finished", "成品批次不能作為投入"
            )
            require(
                not reaches_output(lot["id"], set()),
                "投入會形成批次循環，請重新選擇來源",
            )
            result.append(
                {"lot_id": lot["id"], "quantity": weight(line.get("quantity"))}
            )
        return result

    def submit_record(self, order_id, body, role):
        authorize(role, ("clerk",))
        with self.transaction():
            order = self.order(order_id)
            previous = self.latest(order["id"])
            require(
                body.get("expected_record_id")
                == (previous["id"] if previous else None),
                "生產紀錄已更新，請重新載入",
                409,
            )
            require(
                not previous or previous["status"] != "pending",
                "紀錄已送主管確認，請先核對或退回",
                409,
            )
            reason = text_value(body.get("reason"), "修改原因") if previous else ""
            output = weight(body.get("output"), allow_zero=True)
            completed = timestamp(body.get("completed_at"))
            require(
                order["opened_at"] <= completed <= self.clock(),
                "完工時間須介於製令開立與目前時間之間",
            )
            lines = self.check_inputs(order["id"], body.get("inputs"))
            record_id = self.run(
                """INSERT INTO records(order_id,revision,output_qty,completed_at,status,reason,entered_role,submitted_at)
                VALUES (?,?,?,?,'pending',?,?,?)""",
                order["id"],
                previous["revision"] + 1 if previous else 1,
                output,
                completed,
                reason,
                role,
                self.clock(),
            ).lastrowid
            for line in lines:
                self.run(
                    "INSERT INTO inputs(record_id,lot_id,quantity) VALUES (?,?,?)",
                    record_id,
                    line["lot_id"],
                    line["quantity"],
                )
            self.event(
                record_id,
                "correct_and_submit" if previous else "submit",
                role,
                reason,
                self.record_snapshot(previous["id"]) if previous else None,
            )
            return {"id": record_id}

    def record_action(self, record_id, action, body, role):
        require(action in ("confirm", "return"), "找不到此操作", 404)
        authorize(role, ("supervisor",))
        with self.transaction():
            record = self.get("SELECT * FROM records WHERE id=?", identifier(record_id))
            require(
                record and record["status"] == "pending",
                "紀錄已被處理，請重新載入",
                409,
            )
            require(
                self.latest(record["order_id"])["id"] == record["id"],
                "此修訂已非最新版本",
                409,
            )
            before = self.record_snapshot(record["id"])
            if action == "confirm":
                self.check_inputs(
                    record["order_id"],
                    [
                        {
                            "lot_id": line["lot_id"],
                            "quantity": f"{line['quantity'] // 1_000_000}.{line['quantity'] % 1_000_000:06d}",
                        }
                        for line in before["inputs"]
                    ],
                )
                self.run(
                    "UPDATE records SET status='confirmed',confirmed_role=?,confirmed_at=? WHERE id=?",
                    role,
                    self.clock(),
                    record["id"],
                )
            else:
                text_value(body.get("reason"), "退回原因")
                self.run(
                    "UPDATE records SET status='returned' WHERE id=?", record["id"]
                )
            self.event(record["id"], action, role, body.get("reason") or "", before)
            return {"id": record["id"]}

    def history(self, order_id):
        with self.lock:
            order = self.order(order_id)
            return [
                {
                    **row,
                    "before": (
                        json.loads(row["before_data"]) if row["before_data"] else None
                    ),
                    "after": json.loads(row["after_data"]),
                }
                for row in self.all(
                    "SELECT e.*,r.revision FROM record_events e JOIN records r ON r.id=e.record_id WHERE r.order_id=? ORDER BY e.id DESC",
                    order["id"],
                )
            ]

    def trace(self, lot_id, direction="backward"):
        require(direction in ("backward", "forward"), "追溯方向不正確")
        with self.lock:
            root = self.get("SELECT * FROM lots WHERE id=?", identifier(lot_id))
            require(root, "找不到批號", 404)
            links = self.all(
                """SELECT i.lot_id AS source,l.id AS target,i.quantity,r.order_id FROM inputs i
                JOIN records r ON r.id=i.record_id JOIN lots l ON l.order_id=r.order_id
                WHERE r.status='confirmed' AND r.revision=(SELECT MAX(r2.revision) FROM records r2 WHERE r2.order_id=r.order_id AND r2.status='confirmed')"""
            )

            def visit(current_id, ancestors):
                lot = self.get("SELECT * FROM lots WHERE id=?", current_id)
                record = self.confirmed(lot["order_id"]) if lot["order_id"] else None
                next_path = ancestors | {current_id}
                children = []
                for edge in links:
                    if (
                        edge["target" if direction == "backward" else "source"]
                        != current_id
                    ):
                        continue
                    child_id = edge["source" if direction == "backward" else "target"]
                    require(child_id not in next_path, "批次資料存在循環", 409)
                    children.append(
                        {
                            "quantity": kg(edge["quantity"]),
                            "orderId": edge["order_id"],
                            "node": visit(child_id, next_path),
                        }
                    )
                return {
                    **lot,
                    "item": self.item(lot["item_id"]),
                    "confirmed": not lot["order_id"] or bool(record),
                    "quantity": (
                        kg(record["output_qty"])
                        if record
                        else kg(lot["initial_qty"]) if lot["initial_qty"] else None
                    ),
                    "children": children,
                }

            return visit(root["id"], set())

    def seed_data(self):
        for row in [
            (1, "RM-001", "鳳梨", "raw"),
            (2, "RM-002", "西瓜", "raw"),
            (3, "SF-001", "鳳梨丁", "semi"),
            (4, "SF-002", "西瓜丁", "semi"),
            (5, "FG-001", "鮮切水果盒", "finished"),
        ]:
            self.run("INSERT INTO items(id,code,name,type) VALUES (?,?,?,?)", *row)
        for row in [
            (
                1,
                "R000001",
                1,
                "青田農產",
                "DEMO-IN-001",
                "2026-12-01",
                "2026-12-15",
                weight("100"),
            ),
            (
                2,
                "R000002",
                1,
                "南方果園",
                "DEMO-IN-002",
                "2026-12-02",
                "2026-12-16",
                weight("80"),
            ),
            (
                3,
                "R000003",
                2,
                "青田農產",
                "DEMO-IN-003",
                "2026-12-01",
                "2026-12-14",
                weight("150"),
            ),
        ]:
            self.run(
                "INSERT INTO lots(id,code,item_id,supplier,source_reference,received_on,expires_on,initial_qty) VALUES (?,?,?,?,?,?,?,?)",
                *row,
            )
        since = "2026-01-01T00:00:00.000Z"
        for product, lines in [
            (3, [{"item_id": 1, "quantity": "10"}]),
            (4, [{"item_id": 2, "quantity": "10"}]),
            (5, [{"item_id": 3, "quantity": "4"}, {"item_id": 4, "quantity": "6"}]),
        ]:
            bom_id = self.create_bom(
                {
                    "item_id": product,
                    "base": "10",
                    "scheduled_at": since,
                    "reason": "食品追蹤追溯範例配方",
                    "lines": lines,
                },
                "planner",
            )["id"]
            self.bom_action(bom_id, "submit", "planner")
            self.bom_action(bom_id, "approve", "supervisor")
            self.run("UPDATE boms SET approved_at=? WHERE id=?", since, bom_id)

        def make(product, target, inputs):
            bom = self.active_bom(product)
            order_id = self.open_order(
                {
                    "item_id": product,
                    "bom_id": bom["id"],
                    "target": target,
                    "unit": "包裝組" if product == 5 else "前處理組",
                },
                "planner",
            )["id"]
            self.run(
                "UPDATE orders SET opened_at=? WHERE id=?",
                "2026-12-03T01:00:00.000Z",
                order_id,
            )
            record = self.submit_record(
                order_id,
                {
                    "output": target,
                    "completed_at": "2026-12-03T03:00:00.000Z",
                    "inputs": inputs,
                },
                "clerk",
            )
            self.record_action(record["id"], "confirm", {}, "supervisor")
            return self.get("SELECT id FROM lots WHERE order_id=?", order_id)["id"]

        pineapple_a = make(3, "40", [{"lot_id": 1, "quantity": "40"}])
        pineapple_b = make(3, "30", [{"lot_id": 2, "quantity": "30"}])
        watermelon = make(4, "90", [{"lot_id": 3, "quantity": "90"}])
        make(
            5,
            "50",
            [
                {"lot_id": pineapple_a, "quantity": "12"},
                {"lot_id": pineapple_b, "quantity": "8"},
                {"lot_id": watermelon, "quantity": "30"},
            ],
        )
        make(
            5,
            "50",
            [
                {"lot_id": pineapple_a, "quantity": "20"},
                {"lot_id": watermelon, "quantity": "30"},
            ],
        )
        self.open_order(
            {
                "item_id": 5,
                "bom_id": self.active_bom(5)["id"],
                "target": "30",
                "unit": "包裝組",
            },
            "planner",
        )
        pending = self.open_order(
            {
                "item_id": 3,
                "bom_id": self.active_bom(3)["id"],
                "target": "12",
                "unit": "前處理組",
            },
            "planner",
        )
        self.submit_record(
            pending["id"],
            {
                "output": "12",
                "completed_at": self.clock(),
                "inputs": [{"lot_id": 2, "quantity": "12"}],
            },
            "clerk",
        )
