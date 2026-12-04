import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore, weight, scale } from "./domain.js";
import { createApp } from "./index.js";

const initialTime = "2026-12-04T12:00:00.000Z";
function setup(t) {
  let now = initialTime;
  const store = createStore(":memory:", { clock: () => now });
  t.after(() => store.db.close());
  return {
    store,
    setTime: (value) => {
      now = value;
    },
  };
}
function recipe(store, scheduled = initialTime, quantities = ["5", "5"]) {
  const bom = store.createBom(
    {
      item_id: 5,
      base: "10",
      scheduled_at: scheduled,
      reason: "配方更新",
      lines: [
        { item_id: 3, quantity: quantities[0] },
        { item_id: 4, quantity: quantities[1] },
      ],
    },
    "planner",
  );
  store.bomAction(bom.id, "submit", "planner");
  return bom.id;
}
function recordBody(store, orderId, overrides = {}) {
  const order = store.state().orders.find((order) => order.id === orderId);
  return {
    expected_record_id: order.latest?.id ?? null,
    output: "30",
    completed_at: initialTime,
    inputs: [
      { lot_id: 4, quantity: "12" },
      { lot_id: 6, quantity: "18" },
    ],
    ...overrides,
  };
}

test("decimal weights preserve six-place precision and reject invalid or unsafe values", () => {
  assert.equal(weight("0.000001"), 1);
  assert.equal(weight("12.75"), 12750000);
  assert.equal(
    scale(weight("0.1"), weight("0.3"), weight("1")),
    weight("0.03"),
  );
  for (const value of ["NaN", "-2", "0", "1.0000001", "10000000", "", "1e3"])
    assert.throws(() => weight(value));
});

test("seed supports split lots and mixed-lot inputs in both trace directions", (t) => {
  const { store } = setup(t);
  const backward = store.trace(7, "backward");
  assert.equal(backward.children.length, 3);
  assert.deepEqual(
    backward.children
      .filter((edge) => edge.node.item.id === 3)
      .map((edge) => edge.node.code),
    ["S000001", "S000002"],
  );
  const forward = store.trace(4, "forward");
  assert.deepEqual(
    forward.children.map((edge) => edge.node.code),
    ["F000004", "F000005"],
  );
  assert.equal(store.trace(1, "forward").children[0].node.children.length, 2);
});

test("future and late approval use correct effective time and preserve old orders", (t) => {
  const { store, setTime } = setup(t);
  const original = store.state().orders.find((order) => order.id === 6);
  const future = "2026-12-05T12:00:00.000Z";
  const id = recipe(store, future);
  assert.equal(store.activeBom(5).id, 3);
  store.bomAction(id, "approve", "supervisor");
  assert.equal(store.activeBom(5).id, 3);
  setTime(future);
  assert.equal(store.activeBom(5).id, id);
  const late = recipe(store, future);
  setTime("2026-12-06T12:00:00.000Z");
  assert.equal(store.activeBom(5).id, id);
  store.bomAction(late, "approve", "supervisor");
  assert.equal(store.activeBom(5).id, late);
  const saved = store.state().orders.find((order) => order.id === 6);
  assert.deepEqual(saved.materials, original.materials);
  assert.equal(saved.bom_id, 3);
});

test("opening an order requires version acknowledgement and rolls back on stale input", (t) => {
  const { store } = setup(t);
  const id = recipe(store);
  store.bomAction(id, "approve", "supervisor");
  const before = store.state().orders.length;
  const body = { item_id: 5, bom_id: id, target: "25.5", unit: "包裝組" };
  assert.throws(
    () => store.openOrder(body, "planner"),
    (error) => error.status === 409 && error.details.versionChanged,
  );
  assert.equal(store.state().orders.length, before);
  assert.throws(() =>
    store.openOrder(
      { ...body, acknowledged: true, previous_order_id: 4 },
      "planner",
    ),
  );
  const result = store.openOrder(
    { ...body, acknowledged: true, previous_order_id: 6 },
    "planner",
  );
  const saved = store.state().orders.find((order) => order.id === result.id);
  assert.deepEqual(
    saved.materials.map((line) => line.quantity),
    [12.75, 12.75],
  );
  assert.equal(
    store.get("SELECT COUNT(*) AS count FROM lots WHERE order_id=?", result.id)
      .count,
    1,
  );
  assert.throws(() => store.bomAction(id, "approve", "supervisor"));
});

test("corrections preserve confirmed revision until re-confirmed and retain before/after role history", (t) => {
  const { store } = setup(t);
  const original = store.state().orders.find((order) => order.id === 4);
  const correction = store.submitRecord(
    4,
    recordBody(store, 4, { output: "45", reason: "紙本重量更正" }),
    "clerk",
  );
  assert.equal(store.trace(7, "backward").quantity, 50);
  assert.throws(
    () =>
      store.submitRecord(
        4,
        recordBody(store, 4, { reason: "重複送出" }),
        "clerk",
      ),
    /已送/,
  );
  store.recordAction(correction.id, "confirm", {}, "supervisor");
  assert.equal(store.trace(7, "backward").quantity, 45);
  assert.equal(
    store.get("SELECT output_qty FROM records WHERE id=?", original.latest.id)
      .output_qty,
    weight("50"),
  );
  const events = store.history(4);
  const change = events.find((event) => event.action === "correct_and_submit");
  assert.equal(change.before.output_qty, weight("50"));
  assert.equal(change.after.output_qty, weight("45"));
  assert.equal(change.role, "clerk");
  assert.equal(events[0].role, "supervisor");
});

test("invalid input, missing correction reason, stale revisions and cyclic input leave no partial records", (t) => {
  const { store } = setup(t);
  const before = store.all("SELECT * FROM records").length;
  assert.throws(
    () =>
      store.submitRecord(
        6,
        recordBody(store, 6, {
          inputs: [
            { lot_id: 4, quantity: "12" },
            { lot_id: 4, quantity: "18" },
          ],
        }),
        "clerk",
      ),
    /彙總/,
  );
  assert.throws(
    () =>
      store.submitRecord(
        6,
        recordBody(store, 6, { inputs: [{ lot_id: 10, quantity: "12" }] }),
        "clerk",
      ),
    /尚未/,
  );
  assert.throws(
    () => store.submitRecord(4, recordBody(store, 4), "clerk"),
    /修改原因/,
  );
  assert.throws(
    () =>
      store.submitRecord(
        4,
        recordBody(store, 4, { expected_record_id: 123, reason: "錯誤" }),
        "clerk",
      ),
    /已更新/,
  );
  assert.throws(
    () =>
      store.submitRecord(
        1,
        recordBody(store, 1, {
          reason: "錯誤",
          inputs: [{ lot_id: 4, quantity: "12" }],
        }),
        "clerk",
      ),
    /循環/,
  );
  assert.equal(store.all("SELECT * FROM records").length, before);
});

test("supervisor return requires reason, correction produces a new revision", (t) => {
  const { store } = setup(t);
  const pending = store.state().orders.find((order) => order.id === 7).latest;
  assert.throws(() =>
    store.recordAction(pending.id, "return", { reason: "" }, "supervisor"),
  );
  store.recordAction(
    pending.id,
    "return",
    { reason: "請核對紙本" },
    "supervisor",
  );
  const update = store.submitRecord(
    7,
    recordBody(store, 7, {
      output: "12",
      reason: "核對紙本後修正",
      inputs: [{ lot_id: 2, quantity: "12" }],
    }),
    "clerk",
  );
  assert.equal(
    store.get("SELECT revision FROM records WHERE id=?", update.id).revision,
    2,
  );
  assert.throws(() =>
    store.recordAction(pending.id, "confirm", {}, "supervisor"),
  );
});

test("HTTP entry points serve native HTML and validate simulation roles", async (t) => {
  const { store } = setup(t);
  const server = createApp(store).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}`;
  assert.match(
    await (await fetch(root)).text(),
    /type="module" src="\/js\/app.js"/,
  );
  const denied = await fetch(`${root}/api/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-simulation-role": "field",
    },
    body: JSON.stringify({}),
  });
  assert.equal(denied.status, 403);
  const response = await fetch(`${root}/api/lots/7/trace`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).children.length, 3);
});

test("SQLite data survives closing and reopening without duplicating seed", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tracelab-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "data.sqlite");
  let store = createStore(path, { clock: () => initialTime });
  const result = store.openOrder(
    { item_id: 5, bom_id: 3, target: "2.25", unit: "包裝組" },
    "planner",
  );
  store.db.close();
  store = createStore(path, { clock: () => initialTime });
  assert.equal(store.state().orders.length, 8);
  assert.equal(
    store.state().orders.find((order) => order.id === result.id).target,
    2.25,
  );
  store.db.close();
});

test("draft edits replace lines atomically and approved recipes stay fixed", (t) => {
  const { store } = setup(t);
  const body = {
    item_id: 5,
    base: "10",
    scheduled_at: initialTime,
    reason: "草稿",
    lines: [
      { item_id: 3, quantity: "4" },
      { item_id: 4, quantity: "6" },
    ],
  };
  const draft = store.createBom(body, "planner");
  const next = {
    ...body,
    reason: "調整比例",
    lines: [
      { item_id: 3, quantity: "5" },
      { item_id: 4, quantity: "5" },
    ],
  };
  store.createBom(next, "planner", draft.id);
  assert.equal(
    store.get("SELECT version FROM boms WHERE id=?", draft.id).version,
    2,
  );
  assert.deepEqual(
    store
      .all("SELECT quantity FROM bom_lines WHERE bom_id=?", draft.id)
      .map((line) => line.quantity),
    [weight("5"), weight("5")],
  );
  assert.throws(() =>
    store.createBom({ ...next, lines: [null] }, "planner", draft.id),
  );
  assert.equal(
    store.all("SELECT * FROM bom_lines WHERE bom_id=?", draft.id).length,
    2,
  );
  store.bomAction(draft.id, "submit", "planner");
  store.bomAction(draft.id, "approve", "supervisor");
  assert.throws(() => store.createBom(body, "planner", draft.id), /僅草稿/);
});
