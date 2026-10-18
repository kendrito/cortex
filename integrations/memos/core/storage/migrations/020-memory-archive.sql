-- Reversible archive for the memory "tidy" pass. Archived traces are moved
-- here verbatim (row + evidence links) and removed from `traces`, so recall,
-- Brain and evolution no longer see them; restoring re-inserts them unchanged.
-- Policies, skills and world models keep their own row and only record the
-- status they had before being archived.
CREATE TABLE IF NOT EXISTS memory_archive (
  id          TEXT    PRIMARY KEY,
  batch_id    TEXT    NOT NULL,
  ref_kind    TEXT    NOT NULL CHECK (ref_kind IN ('trace', 'policy', 'skill', 'world_model')),
  ref_id      TEXT    NOT NULL,
  prior_json  TEXT    NOT NULL CHECK (json_valid(prior_json)),
  importance  INTEGER,
  reason      TEXT,
  archived_at INTEGER NOT NULL,
  restored_at INTEGER
) STRICT;

CREATE INDEX IF NOT EXISTS idx_memory_archive_batch ON memory_archive(batch_id);
CREATE INDEX IF NOT EXISTS idx_memory_archive_ref ON memory_archive(ref_kind, ref_id);
