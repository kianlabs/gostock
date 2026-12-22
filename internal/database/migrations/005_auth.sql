CREATE TABLE admin_auth (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    pin_salt BLOB NOT NULL CHECK (length(pin_salt) = 16),
    pin_hash BLOB NOT NULL CHECK (length(pin_hash) = 32),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
    first_failure_at INTEGER NOT NULL DEFAULT 0,
    blocked_until INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE admin_sessions (
    token_hash BLOB PRIMARY KEY CHECK (length(token_hash) = 32),
    revision INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    CHECK (expires_at > last_seen)
) STRICT, WITHOUT ROWID;

CREATE INDEX admin_sessions_expiry ON admin_sessions(expires_at);

CREATE TABLE admin_security_events (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('pin_initialized', 'pin_recovered', 'pin_changed')),
    created_at INTEGER NOT NULL
) STRICT;
