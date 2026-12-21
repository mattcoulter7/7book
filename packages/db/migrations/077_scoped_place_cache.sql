ALTER TABLE geoapify_cache ADD COLUMN owner uuid REFERENCES app_profile(id) ON DELETE CASCADE;
CREATE INDEX geoapify_cache_owner ON geoapify_cache(owner) WHERE owner IS NOT NULL;