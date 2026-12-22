-- Preserve the device's chosen order for the intake preview. Earlier uploads
-- have no recorded selection order and retain their actual file identities.
ALTER TABLE upload_session ADD COLUMN selection_order integer
  CHECK (selection_order >= 0 AND selection_order < 50000);
