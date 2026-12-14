ALTER TABLE app_profile ADD COLUMN avatar_asset uuid REFERENCES asset(id) ON DELETE SET NULL;
ALTER TABLE app_profile ADD COLUMN avatar_image bytea CHECK (octet_length(avatar_image) <= 512000);
ALTER TABLE app_profile ADD COLUMN avatar_revision integer NOT NULL DEFAULT 0;
