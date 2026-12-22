CREATE TABLE products (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    price INTEGER NOT NULL, CHECK (price >= 0)
) STRICT;

CREATE TABLE motifs (
    id INTEGER PRIMARY KEY,
    product_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    image_url TEXT NOT NULL,
     FOREIGN KEY (product_id) 
        REFERENCES products(id)
) STRICT;

CREATE TABLE variants (
    id INTEGER PRIMARY KEY,
    motif_id INTEGER NOT NULL,
    size TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price >= 0),
    stock INTEGER NOT NULL CHECK (stock >= 0),
    reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0 AND reserved <= stock),
    FOREIGN KEY (motif_id) 
        REFERENCES motifs(id),
    UNIQUE (motif_id, size)
) STRICT;

CREATE INDEX idx_motifs_product_id
ON motifs(product_id);