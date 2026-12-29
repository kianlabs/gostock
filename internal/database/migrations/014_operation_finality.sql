-- EXT006-C: Identitas instance database stabil, independen dari PIN, salt,
-- hash, dan auth revision. Hanya berubah saat database benar-benar diganti
-- atau dibuat ulang.
CREATE TABLE db_metadata (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    instance_id TEXT NOT NULL CHECK (length(instance_id) >= 16),
    created_at INTEGER NOT NULL
) STRICT;

INSERT INTO db_metadata (singleton, instance_id, created_at)
VALUES (1, lower(hex(randomblob(16))), CAST(strftime('%s', 'now') AS INTEGER));

-- EXT006-A: Cancellation fence / tombstone atomik agar permintaan tertunda
-- yang terlambat datang tidak dapat commit setelah rekonsiliasi terminal
-- menyatakan operasi dibatalkan.
CREATE TABLE aborted_operations (
    scope TEXT NOT NULL,
    key TEXT NOT NULL,
    aborted_at INTEGER NOT NULL,
    PRIMARY KEY (scope, key)
) STRICT, WITHOUT ROWID;
