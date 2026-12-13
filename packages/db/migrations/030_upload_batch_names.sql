ALTER TABLE import_batch ADD COLUMN archive_names text[] NOT NULL DEFAULT '{}';

UPDATE import_batch b SET archive_names=uploads.names
FROM (SELECT batch,owner,array_agg(DISTINCT name ORDER BY name) AS names
  FROM upload_session WHERE name ~* '\.zip$' AND state<>'excluded' GROUP BY batch,owner) uploads
WHERE b.id=uploads.batch AND b.owner=uploads.owner;

CREATE INDEX imported_photo_name_asset_batch ON imported_photo_name(asset,batch);
