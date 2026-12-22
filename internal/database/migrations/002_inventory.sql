CREATE TABLE inventory_photos (
    id TEXT PRIMARY KEY,
    mime_type TEXT NOT NULL,
    original BLOB NOT NULL,
    thumbnail BLOB NOT NULL
) STRICT;

ALTER TABLE products ADD COLUMN archived_at TEXT;
ALTER TABLE products ADD COLUMN photo_id TEXT REFERENCES inventory_photos(id);
ALTER TABLE motifs ADD COLUMN archived_at TEXT;
ALTER TABLE motifs ADD COLUMN photo_id TEXT REFERENCES inventory_photos(id);
CREATE INDEX idx_products_photo_id ON products(photo_id) WHERE photo_id IS NOT NULL;
CREATE INDEX idx_motifs_photo_id ON motifs(photo_id) WHERE photo_id IS NOT NULL;

ALTER TABLE variants ADD COLUMN uses_default_price INTEGER NOT NULL DEFAULT 0 CHECK (uses_default_price IN (0, 1));

-- Reserved IDs prevent stale stock forms from targeting a replacement size.
CREATE TABLE variant_id_sequence (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    last_id INTEGER NOT NULL
) STRICT;
INSERT INTO variant_id_sequence SELECT 1, COALESCE(MAX(id), 0) FROM variants;

CREATE TABLE stock_movements (
    id INTEGER PRIMARY KEY,
    variant_id INTEGER NOT NULL REFERENCES variants(id),
    size TEXT NOT NULL,
    reason TEXT NOT NULL,
    physical_before INTEGER NOT NULL,
    physical_after INTEGER NOT NULL,
    reserved_before INTEGER NOT NULL,
    reserved_after INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK (physical_before >= reserved_before AND reserved_before >= 0),
    CHECK (physical_after >= reserved_after AND reserved_after >= 0)
) STRICT;

CREATE INDEX idx_stock_movements_variant ON stock_movements(variant_id, id DESC);

CREATE TABLE inventory_requests (
    scope TEXT NOT NULL,
    key TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    response TEXT NOT NULL,
    PRIMARY KEY (scope, key)
) STRICT;
