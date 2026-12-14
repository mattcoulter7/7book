CREATE TABLE generated_print_photo (
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  storage_key text NOT NULL,
  PRIMARY KEY (asset, storage_key)
);
