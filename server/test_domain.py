"""Regression checks for the Python backend and existing SQLite data."""

from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from server.app import MAX_BODY_SIZE, create_server
from server.domain import Problem, Store, kg, scale, timestamp, weight

INITIAL_TIME = "2026-12-04T12:00:00.000Z"


class DomainTests(unittest.TestCase):
    def setUp(self):
        self.now = INITIAL_TIME
        self.store = Store(":memory:", clock=lambda: self.now)

    def tearDown(self):
        self.store.close()

    def recipe(self, scheduled=INITIAL_TIME, quantities=("5", "5")):
        bom = self.store.create_bom(
            {
                "item_id": 5,
                "base": "10",
                "scheduled_at": scheduled,
                "reason": "配方更新",
                "lines": [
                    {"item_id": 3, "quantity": quantities[0]},
                    {"item_id": 4, "quantity": quantities[1]},
                ],
            },
            "planner",
        )
        self.store.bom_action(bom["id"], "submit", "planner")
        return bom["id"]

    def record_body(self, order_id, **overrides):
        record = self.store.latest(order_id)
        return {
            "expected_record_id": record["id"] if record else None,
            "output": "30",
            "completed_at": INITIAL_TIME,
            "inputs": [
                {"lot_id": 4, "quantity": "12"},
                {"lot_id": 6, "quantity": "18"},
            ],
            **overrides,
        }

    def test_decimal_precision_and_invalid_weights(self):
        self.assertEqual(weight("0.000001"), 1)
        self.assertEqual(weight(0.000001), 1)
        self.assertEqual(weight("12.75"), 12_750_000)
        self.assertEqual(
            scale(weight("0.1"), weight("0.3"), weight("1")), weight("0.03")
        )
        self.assertEqual(weight("0", allow_zero=True), 0)
        for value in ("NaN", "-2", "0", "1.0000001", "10000000", "", "1e3", True, None):
            with self.subTest(value=value), self.assertRaises(Problem):
                weight(value)
        self.assertEqual(timestamp("2026-12-04T20:00:00+08:00"), INITIAL_TIME)
        with self.assertRaises(Problem):
            timestamp("2026-12-04T12:00:00")

    def test_split_and_mixed_lots_trace_both_directions(self):
        backward = self.store.trace(7)
        self.assertEqual(len(backward["children"]), 3)
        pineapple = [
            edge["node"]["code"]
            for edge in backward["children"]
            if edge["node"]["item"]["id"] == 3
        ]
        self.assertEqual(pineapple, ["S000001", "S000002"])
        self.assertEqual(
            [
                edge["node"]["code"]
                for edge in self.store.trace(4, "forward")["children"]
            ],
            ["F000004", "F000005"],
        )
        self.assertEqual(
            len(self.store.trace(1, "forward")["children"][0]["node"]["children"]), 2
        )

    def test_future_and_late_approval_preserve_old_orders(self):
        original = self.store.order(6)
        materials = self.store.all("SELECT * FROM order_materials WHERE order_id=6")
        future = "2026-12-05T12:00:00.000Z"
        bom_id = self.recipe(future)
        self.assertEqual(self.store.active_bom(5)["id"], 3)
        self.store.bom_action(bom_id, "approve", "supervisor")
        self.assertEqual(self.store.active_bom(5)["id"], 3)
        self.now = future
        self.assertEqual(self.store.active_bom(5)["id"], bom_id)
        late_id = self.recipe(future)
        self.now = "2026-12-06T12:00:00.000Z"
        self.assertEqual(self.store.active_bom(5)["id"], bom_id)
        self.store.bom_action(late_id, "approve", "supervisor")
        self.assertEqual(self.store.active_bom(5)["id"], late_id)
        self.assertEqual(self.store.order(6), original)
        self.assertEqual(
            self.store.all("SELECT * FROM order_materials WHERE order_id=6"), materials
        )

    def test_order_version_acknowledgement_and_atomicity(self):
        bom_id = self.recipe()
        self.store.bom_action(bom_id, "approve", "supervisor")
        before = len(self.store.state()["orders"])
        body = {"item_id": 5, "bom_id": bom_id, "target": "25.5", "unit": "包裝組"}
        with self.assertRaises(Problem) as raised:
            self.store.open_order(body, "planner")
        self.assertEqual(raised.exception.status, 409)
        self.assertTrue(raised.exception.details["versionChanged"])
        self.assertEqual(len(self.store.state()["orders"]), before)
        with self.assertRaises(Problem):
            self.store.open_order(
                {**body, "acknowledged": True, "previous_order_id": 4}, "planner"
            )
        opened = self.store.open_order(
            {**body, "acknowledged": True, "previous_order_id": 6}, "planner"
        )
        saved = next(
            row for row in self.store.state()["orders"] if row["id"] == opened["id"]
        )
        self.assertEqual(
            [line["quantity"] for line in saved["materials"]], [12.75, 12.75]
        )
        self.assertEqual(
            self.store.get(
                "SELECT COUNT(*) AS count FROM lots WHERE order_id=?", opened["id"]
            )["count"],
            1,
        )
        with self.assertRaises(Problem):
            self.store.bom_action(bom_id, "approve", "supervisor")
        before = len(self.store.state()["orders"])
        tiny_bom = self.recipe(quantities=("0.1", "9.9"))
        self.store.bom_action(tiny_bom, "approve", "supervisor")
        with self.assertRaises(Problem):
            self.store.open_order(
                {
                    **body,
                    "bom_id": tiny_bom,
                    "target": "0.000001",
                    "acknowledged": True,
                    "previous_order_id": opened["id"],
                },
                "planner",
            )
        self.assertEqual(len(self.store.state()["orders"]), before)

    def test_correction_keeps_confirmed_revision_and_history(self):
        original = self.store.latest(4)
        correction = self.store.submit_record(
            4, self.record_body(4, output="45", reason="紙本重量更正"), "clerk"
        )
        self.assertEqual(self.store.trace(7)["quantity"], 50)
        with self.assertRaisesRegex(Problem, "已送"):
            self.store.submit_record(4, self.record_body(4, reason="重複送出"), "clerk")
        self.store.record_action(correction["id"], "confirm", {}, "supervisor")
        self.assertEqual(self.store.trace(7)["quantity"], 45)
        self.assertEqual(
            self.store.get("SELECT output_qty FROM records WHERE id=?", original["id"])[
                "output_qty"
            ],
            weight("50"),
        )
        events = self.store.history(4)
        change = next(
            event for event in events if event["action"] == "correct_and_submit"
        )
        self.assertEqual(change["before"]["output_qty"], weight("50"))
        self.assertEqual(change["after"]["output_qty"], weight("45"))
        self.assertEqual(change["role"], "clerk")
        self.assertEqual(events[0]["role"], "supervisor")

    def test_invalid_inputs_and_stale_revisions_roll_back(self):
        before = len(self.store.all("SELECT * FROM records"))
        cases = [
            (
                6,
                {
                    "inputs": [
                        {"lot_id": 4, "quantity": "12"},
                        {"lot_id": 4, "quantity": "18"},
                    ]
                },
                "彙總",
            ),
            (6, {"inputs": [{"lot_id": 10, "quantity": "12"}]}, "尚未"),
            (4, {}, "修改原因"),
            (4, {"expected_record_id": 123, "reason": "錯誤"}, "已更新"),
            (
                1,
                {"reason": "錯誤", "inputs": [{"lot_id": 4, "quantity": "12"}]},
                "循環",
            ),
        ]
        for order_id, overrides, message in cases:
            with self.subTest(message=message), self.assertRaisesRegex(
                Problem, message
            ):
                self.store.submit_record(
                    order_id, self.record_body(order_id, **overrides), "clerk"
                )
        self.assertEqual(len(self.store.all("SELECT * FROM records")), before)

    def test_return_and_resubmission(self):
        pending = self.store.latest(7)
        with self.assertRaises(Problem):
            self.store.record_action(
                pending["id"], "return", {"reason": ""}, "supervisor"
            )
        self.store.record_action(
            pending["id"], "return", {"reason": "請核對紙本"}, "supervisor"
        )
        update = self.store.submit_record(
            7,
            self.record_body(
                7,
                output="12",
                reason="核對紙本後修正",
                inputs=[{"lot_id": 2, "quantity": "12"}],
            ),
            "clerk",
        )
        self.assertEqual(
            self.store.get("SELECT revision FROM records WHERE id=?", update["id"])[
                "revision"
            ],
            2,
        )
        with self.assertRaises(Problem):
            self.store.record_action(pending["id"], "confirm", {}, "supervisor")

    def test_draft_edits_and_approved_immutability(self):
        body = {
            "item_id": 5,
            "base": "10",
            "scheduled_at": INITIAL_TIME,
            "reason": "草稿",
            "lines": [{"item_id": 3, "quantity": "4"}, {"item_id": 4, "quantity": "6"}],
        }
        draft = self.store.create_bom(body, "planner")
        changed = {
            **body,
            "reason": "調整比例",
            "lines": [{"item_id": 3, "quantity": "5"}, {"item_id": 4, "quantity": "5"}],
        }
        self.store.create_bom(changed, "planner", draft["id"])
        self.assertEqual(
            self.store.get("SELECT version FROM boms WHERE id=?", draft["id"])[
                "version"
            ],
            2,
        )
        self.assertEqual(
            [
                row["quantity"]
                for row in self.store.all(
                    "SELECT quantity FROM bom_lines WHERE bom_id=?", draft["id"]
                )
            ],
            [weight("5"), weight("5")],
        )
        with self.assertRaises(Problem):
            self.store.create_bom({**changed, "lines": [None]}, "planner", draft["id"])
        self.assertEqual(
            len(self.store.all("SELECT * FROM bom_lines WHERE bom_id=?", draft["id"])),
            2,
        )
        self.store.bom_action(draft["id"], "submit", "planner")
        self.store.bom_action(draft["id"], "approve", "supervisor")
        with self.assertRaisesRegex(Problem, "僅草稿"):
            self.store.create_bom(body, "planner", draft["id"])

    def test_sqlite_reopen_and_legacy_event_payload(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "data.sqlite"
            store = Store(path, clock=lambda: INITIAL_TIME)
            opened = store.open_order(
                {"item_id": 5, "bom_id": 3, "target": "2.25", "unit": "包裝組"},
                "planner",
            )
            # Historical Node snapshots are JSON text in the same schema.
            event = store.get("SELECT * FROM record_events LIMIT 1")
            legacy_json = json.dumps(
                json.loads(event["after_data"]),
                separators=(",", ":"),
                ensure_ascii=False,
            )
            store.run(
                "UPDATE record_events SET after_data=? WHERE id=?",
                legacy_json,
                event["id"],
            )
            store.close()
            store = Store(path, clock=lambda: INITIAL_TIME)
            try:
                self.assertEqual(len(store.state()["orders"]), 8)
                self.assertEqual(kg(store.order(opened["id"])["target_qty"]), 2.25)
                self.assertEqual(
                    store.get(
                        "SELECT after_data FROM record_events WHERE id=?", event["id"]
                    )["after_data"],
                    legacy_json,
                )
                self.assertTrue(store.history(1)[0]["after"]["inputs"])
            finally:
                store.close()

    def test_concurrent_duplicate_submission(self):
        body = self.record_body(6)

        def submit():
            try:
                return self.store.submit_record(6, body, "clerk")
            except Problem as error:
                return error.status

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(lambda _: submit(), range(2)))
        self.assertEqual(sum(isinstance(result, dict) for result in results), 1)
        self.assertIn(409, results)
        self.assertEqual(
            len(self.store.all("SELECT * FROM records WHERE order_id=6")), 1
        )

    def test_http_static_api_roles_and_invalid_requests(self):
        server = create_server(self.store)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        root = f"http://127.0.0.1:{server.server_port}"

        def post(path, body, role="planner"):
            request = Request(
                root + path,
                data=body,
                headers={"Content-Type": "application/json", "x-simulation-role": role},
                method="POST",
            )
            return urlopen(request, timeout=5)

        try:
            with urlopen(root, timeout=5) as response:
                self.assertIn(
                    'type="module" src="/js/app.js"', response.read().decode()
                )
            with urlopen(root + "/js/app.js", timeout=5) as response:
                self.assertIn("boot()", response.read().decode())
            with self.assertRaises(HTTPError) as denied:
                post("/api/orders", b"{}", "field")
            self.assertEqual(denied.exception.code, 403)
            with urlopen(root + "/api/lots/7/trace", timeout=5) as response:
                self.assertEqual(len(json.load(response)["children"]), 3)
            for body in (b"[]", b"{", b'{"base":NaN}'):
                with self.subTest(body=body), self.assertRaises(HTTPError) as invalid:
                    post("/api/boms", body)
                self.assertEqual(invalid.exception.code, 400)
            with self.assertRaises(HTTPError) as oversized:
                post("/api/boms", b" " * (MAX_BODY_SIZE + 1))
            self.assertEqual(oversized.exception.code, 413)
            with self.assertRaises(HTTPError) as unknown:
                urlopen(root + "/api/unknown", timeout=5)
            self.assertEqual(unknown.exception.code, 404)
            with post(
                "/api/orders",
                json.dumps(
                    {"item_id": 5, "bom_id": 3, "target": "25.5", "unit": "包裝組"}
                ).encode(),
            ) as response:
                self.assertEqual(response.status, 201)
                self.assertTrue(json.load(response)["code"].startswith("MO-"))
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main()
