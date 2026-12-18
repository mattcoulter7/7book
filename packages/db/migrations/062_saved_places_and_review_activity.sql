ALTER TABLE book_suggestion_preference DROP CONSTRAINT book_suggestion_preference_type_check;
ALTER TABLE book_suggestion_preference ADD CHECK (type IN ('gps','text','similar','version','memory','place','calendar','date','rotation','move'));

ALTER TABLE memory ADD COLUMN saved_places jsonb NOT NULL DEFAULT '[]';
ALTER TABLE memory_trip ADD COLUMN saved_places jsonb NOT NULL DEFAULT '[]';

CREATE TABLE photo_review_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('review_places','review_apply','review_undo')),
  remaining integer NOT NULL CHECK (remaining>=0),
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project,kind)
);

-- Restore the chosen venue point from the existing saved lookup. Keep the
-- camera coordinates and amend the matching change so Undo restores both.
CREATE TEMP TABLE recovered_venue ON COMMIT DROP AS
WITH changes AS (
  SELECT DISTINCT ON (c.project,j.asset) c.id AS change,c.project,j.asset,
    j.after->>'placeLabel' AS name,md.raw
  FROM photo_metadata_change c
  CROSS JOIN LATERAL jsonb_to_recordset(c.photos) j(asset uuid,after jsonb)
  JOIN project_asset pa ON pa.project=c.project AND pa.asset=j.asset
  JOIN asset_metadata md ON md.asset=j.asset
  WHERE c.suggestion_type='gps' AND c.undone_at IS NULL AND NOT j.asset=ANY(c.undone_assets)
    AND j.after=pa.overrides AND j.after->>'placeLabel'<>'' AND NOT j.after ? 'placeDetails'
    AND coalesce(j.after->>'googlePlaceId','')=''
  ORDER BY c.project,j.asset,c.created_at DESC,c.id
)
SELECT DISTINCT ON (c.project,c.asset) c.change,c.project,c.asset,option->'point' AS details
FROM changes c
JOIN photo_review_lookup l ON l.request->>'atPin'='true'
  AND round((l.request->'near'->>'latitude')::numeric,6)=
    CASE WHEN jsonb_typeof(c.raw->'Composite:GPSLatitude')='number' THEN round((c.raw->>'Composite:GPSLatitude')::numeric,6) END
  AND round((l.request->'near'->>'longitude')::numeric,6)=
    CASE WHEN jsonb_typeof(c.raw->'Composite:GPSLongitude')='number' THEN round((c.raw->>'Composite:GPSLongitude')::numeric,6) END
CROSS JOIN LATERAL jsonb_array_elements(l.results) option
WHERE option->>'label'=c.name AND option->>'source'='geoapify' AND jsonb_typeof(option->'point')='object'
ORDER BY c.project,c.asset,(option->>'cameraDistanceMeters')::integer NULLS LAST,l.key;

UPDATE project_asset pa SET overrides=pa.overrides||jsonb_build_object('placeDetails',r.details)
FROM recovered_venue r WHERE pa.project=r.project AND pa.asset=r.asset;

UPDATE photo_metadata_change c SET photos=(
  SELECT jsonb_agg(CASE WHEN r.details IS NULL THEN j.item
    ELSE jsonb_set(j.item,'{after,placeDetails}',r.details) END ORDER BY j.ordinal)
  FROM jsonb_array_elements(c.photos) WITH ORDINALITY j(item,ordinal)
  LEFT JOIN recovered_venue r ON r.change=c.id AND r.asset=(j.item->>'asset')::uuid
) WHERE EXISTS (SELECT 1 FROM recovered_venue r WHERE r.change=c.id);

UPDATE photo_review_scan SET revision=-1,scanned_at='-infinity';
