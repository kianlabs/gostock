PRAGMA foreign_keys = ON;

BEGIN TRANSACTION;

INSERT INTO products (id, name, price)
VALUES (1, 'Virra Maxy', 70000);

INSERT INTO motifs (id, product_id, name, image_url)
VALUES
    (1, 1, 'Bunga', ''),
    (2, 1, 'Polos', '');

INSERT INTO variants
    (motif_id, size, price, stock, reserved)
VALUES
    (1, 'M', 70000, 5, 2),
    (1, 'L', 70000, 4, 1),
    (1, 'XL', 75000, 2, 2),
    (2, 'M', 70000, 4, 2),
    (2, 'L', 70000, 3, 1),
    (2, 'XL', 75000, 2, 2);

COMMIT;