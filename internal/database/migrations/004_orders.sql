CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    owner TEXT NOT NULL CHECK (owner IN ('Kyan','Mama')),
    channel TEXT NOT NULL CHECK (channel IN ('btc','courier','direct')),
    delivery_address TEXT NOT NULL DEFAULT '',
    shipping_fee INTEGER NOT NULL DEFAULT 0 CHECK (shipping_fee >= 0),
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('keep','prepared','completed','cancelled')),
    payment_status TEXT NOT NULL CHECK (payment_status IN ('unpaid','paid','refunded')),
    payment_method TEXT NOT NULL CHECK (payment_method IN ('cash','transfer')),
    subtotal INTEGER NOT NULL DEFAULT 0 CHECK (subtotal >= 0 AND subtotal + shipping_fee <= 9007199254740991),
    keep_until INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    fulfillment_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE order_items (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id),
    variant_id INTEGER NOT NULL REFERENCES variants(id),
    model_name TEXT NOT NULL,
    motif_name TEXT NOT NULL,
    size TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    photo_id TEXT REFERENCES inventory_photos(id),
    legacy_photo TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE INDEX idx_orders_customer ON orders(customer_id, id DESC);
CREATE INDEX idx_orders_status_keep ON orders(status, keep_until);
CREATE INDEX idx_orders_status_fulfillment ON orders(status, fulfillment_at);
CREATE INDEX idx_order_items_order ON order_items(order_id, id);
CREATE INDEX idx_order_items_variant ON order_items(variant_id);
CREATE INDEX idx_order_items_photo ON order_items(photo_id) WHERE photo_id IS NOT NULL;

ALTER TABLE stock_movements ADD COLUMN order_id INTEGER REFERENCES orders(id);

CREATE TABLE order_events (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id),
    kind TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_order_events_order ON order_events(order_id, id);
