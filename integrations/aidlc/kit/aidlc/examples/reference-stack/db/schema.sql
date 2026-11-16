-- The constraint lives here, not only in application code: it is the only
-- place that still holds when a second writer appears.
CREATE TABLE IF NOT EXISTS items (
    id       INTEGER PRIMARY KEY,
    name     TEXT    NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity >= 0)
);
