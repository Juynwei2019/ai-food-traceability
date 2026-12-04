PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS items (
 id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 type TEXT NOT NULL CHECK(type IN ('raw','semi','finished'))
);
CREATE TABLE IF NOT EXISTS boms (
 id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id), version INTEGER NOT NULL,
 base_qty INTEGER NOT NULL CHECK(base_qty>0), status TEXT NOT NULL CHECK(status IN ('draft','pending','approved')),
 scheduled_at TEXT NOT NULL, approved_at TEXT, approved_role TEXT, reason TEXT NOT NULL,
 UNIQUE(item_id,version)
);
CREATE TABLE IF NOT EXISTS bom_lines (
 id INTEGER PRIMARY KEY, bom_id INTEGER NOT NULL REFERENCES boms(id), item_id INTEGER NOT NULL REFERENCES items(id),
 quantity INTEGER NOT NULL CHECK(quantity>0), UNIQUE(bom_id,item_id)
);
CREATE TABLE IF NOT EXISTS orders (
 id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, item_id INTEGER NOT NULL REFERENCES items(id),
 bom_id INTEGER NOT NULL REFERENCES boms(id), target_qty INTEGER NOT NULL CHECK(target_qty>0),
 unit TEXT NOT NULL, opened_at TEXT NOT NULL, previous_order_id INTEGER REFERENCES orders(id),
 acknowledged_at TEXT, role TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS order_materials (
 id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), item_id INTEGER NOT NULL REFERENCES items(id),
 quantity INTEGER NOT NULL CHECK(quantity>0), UNIQUE(order_id,item_id)
);
CREATE TABLE IF NOT EXISTS lots (
 id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, item_id INTEGER NOT NULL REFERENCES items(id),
 order_id INTEGER UNIQUE REFERENCES orders(id), supplier TEXT, source_reference TEXT, received_on TEXT, expires_on TEXT,
 initial_qty INTEGER CHECK(initial_qty>0)
);
CREATE TABLE IF NOT EXISTS records (
 id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), revision INTEGER NOT NULL,
 output_qty INTEGER NOT NULL CHECK(output_qty>=0), completed_at TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','confirmed','returned')),
 reason TEXT NOT NULL, entered_role TEXT NOT NULL, submitted_at TEXT NOT NULL,
 confirmed_role TEXT, confirmed_at TEXT, UNIQUE(order_id,revision)
);
CREATE TABLE IF NOT EXISTS inputs (
 id INTEGER PRIMARY KEY, record_id INTEGER NOT NULL REFERENCES records(id), lot_id INTEGER NOT NULL REFERENCES lots(id),
 quantity INTEGER NOT NULL CHECK(quantity>0), UNIQUE(record_id,lot_id)
);
CREATE TABLE IF NOT EXISTS record_events (
 id INTEGER PRIMARY KEY, record_id INTEGER NOT NULL REFERENCES records(id), action TEXT NOT NULL,
 role TEXT NOT NULL, reason TEXT NOT NULL, before_data TEXT, after_data TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS bom_item_status ON boms(item_id,status);
CREATE INDEX IF NOT EXISTS orders_item_time ON orders(item_id,opened_at,id);
CREATE INDEX IF NOT EXISTS orders_bom ON orders(bom_id);
CREATE INDEX IF NOT EXISTS material_item ON order_materials(item_id);
CREATE INDEX IF NOT EXISTS lot_item ON lots(item_id);
CREATE INDEX IF NOT EXISTS input_lot ON inputs(lot_id,record_id);
CREATE INDEX IF NOT EXISTS event_record ON record_events(record_id);
CREATE INDEX IF NOT EXISTS bom_material ON bom_lines(item_id);
