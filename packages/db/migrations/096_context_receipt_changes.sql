-- Tie each automatic decision revision to its causal import receipt. A window
-- can contain decisions attributed to several different imports.
ALTER TABLE place_change ADD UNIQUE(id,owner);
CREATE TABLE context_receipt_change (
  receipt uuid NOT NULL,
  owner uuid NOT NULL,
  change_id uuid NOT NULL,
  asset uuid NOT NULL,
  FOREIGN KEY(receipt,owner) REFERENCES context_import_receipt(id,owner) ON DELETE CASCADE,
  FOREIGN KEY(change_id,owner) REFERENCES place_change(id,owner) ON DELETE CASCADE,
  FOREIGN KEY(change_id,asset) REFERENCES place_change_item(change_id,asset) ON DELETE CASCADE,
  PRIMARY KEY(receipt,change_id,asset)
);
