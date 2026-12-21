CREATE TABLE product_motif_sequences (
    product_id INTEGER PRIMARY KEY REFERENCES products(id),
    last_number INTEGER NOT NULL DEFAULT 0 CHECK (last_number >= 0)
) STRICT;

ALTER TABLE motifs ADD COLUMN motif_number INTEGER CHECK (motif_number IS NULL OR motif_number > 0);

CREATE UNIQUE INDEX idx_motifs_product_number
    ON motifs(product_id, motif_number)
    WHERE motif_number IS NOT NULL;

-- Preserve existing motif names untouched (non-destructive).
-- Seed each product's sequence from the highest existing numeric "Motif NNN" name
-- so new auto-named motifs never collide with or reuse existing codes.
INSERT INTO product_motif_sequences (product_id, last_number)
SELECT
    p.id,
    COALESCE(MAX(
        CASE
            WHEN m.name GLOB 'Motif [0-9]*'
                AND CAST(substr(m.name, 7) AS INTEGER) > 0
                AND m.name = 'Motif ' || printf('%03d', CAST(substr(m.name, 7) AS INTEGER))
            THEN CAST(substr(m.name, 7) AS INTEGER)
            ELSE 0
        END
    ), 0)
FROM products p
LEFT JOIN motifs m ON m.product_id = p.id
GROUP BY p.id;
