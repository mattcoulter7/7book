CREATE FUNCTION imported_photo_people(metadata jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT coalesce(array_agg(DISTINCT trim(normalize(person, NFC))), '{}')
  FROM jsonb_each(CASE WHEN jsonb_typeof(metadata->'7book:Sidecars')='object'
    THEN metadata->'7book:Sidecars' ELSE '{}' END) s(key,value)
  CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(s.value->'people')='array'
    THEN s.value->'people' ELSE '[]' END) g(person)
  WHERE s.value->>'source'='Google Photos' AND length(trim(person)) BETWEEN 1 AND 140
$$;

CREATE FUNCTION imported_photo_people_keys(metadata jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT ARRAY(SELECT DISTINCT lower(person) FROM unnest(imported_photo_people(metadata)) person)
$$;

ALTER TABLE asset_metadata ADD COLUMN people_keys text[] GENERATED ALWAYS AS (imported_photo_people_keys(raw)) STORED;
CREATE INDEX photo_metadata_people ON asset_metadata USING gin(people_keys);

CREATE TABLE photo_share (
  asset uuid NOT NULL,
  owner uuid NOT NULL,
  viewer uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  FOREIGN KEY(asset,owner) REFERENCES asset(id,owner) ON DELETE CASCADE,
  PRIMARY KEY (asset,viewer),
  CHECK (owner<>viewer)
);
CREATE INDEX photo_share_recipient ON photo_share(viewer,owner);

CREATE TABLE photo_library_share (
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  viewer uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  PRIMARY KEY(owner,viewer),
  CHECK (owner<>viewer)
);
CREATE INDEX photo_library_share_recipient ON photo_library_share(viewer,owner);

CREATE TABLE photo_person_profile (
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  person text NOT NULL,
  person_key text GENERATED ALWAYS AS (lower(trim(normalize(person, NFC)))) STORED,
  profile uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  PRIMARY KEY(owner,person_key),
  CHECK (length(person) BETWEEN 1 AND 140)
);
CREATE INDEX photo_person_recipient ON photo_person_profile(profile,owner,person_key);

CREATE VIEW received_photo_access AS
  SELECT asset,owner,viewer FROM photo_share
  UNION ALL
  SELECT a.id,a.owner,g.viewer FROM photo_library_share g JOIN asset a ON a.owner=g.owner
  UNION ALL
  SELECT a.id,a.owner,b.profile FROM photo_person_profile b JOIN asset a ON a.owner=b.owner AND a.owner<>b.profile
    JOIN asset_metadata md ON md.asset=a.id AND md.people_keys @> ARRAY[b.person_key]
  UNION ALL
  SELECT pa.asset,pa.owner,s.viewer FROM project_share s JOIN project p ON p.id=s.project AND p.archived_at IS NULL AND NOT p.library_import
    JOIN project_asset pa ON pa.project=p.id AND pa.owner=p.owner AND pa.included;
