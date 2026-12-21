-- Record the exact preview accepted for a frozen snapshot. Existing snapshots
-- retain their original scene and bytes, even when no preview hash was stored.
ALTER TABLE book_snapshot ADD COLUMN preview_hash text CHECK (preview_hash IS NULL OR preview_hash ~ '^[a-f0-9]{64}$');
