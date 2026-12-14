ALTER TABLE project ADD COLUMN audience text[] NOT NULL DEFAULT '{}';

CREATE TABLE photo_visual_change (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('crop','rotation','crop_rotation','automatic_rotation','restore','undo')),
  prior_transform jsonb,
  next_transform jsonb,
  undone_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (asset,revision)
);

CREATE INDEX photo_visual_history ON photo_visual_change(asset,created_at DESC);

ALTER TABLE photo_metadata_change ADD COLUMN undone_assets uuid[] NOT NULL DEFAULT '{}';
CREATE INDEX photo_metadata_history_assets ON photo_metadata_change USING gin(photos jsonb_path_ops);

ALTER TABLE processing_task DROP CONSTRAINT processing_task_kind_check;
ALTER TABLE processing_task ADD CONSTRAINT processing_task_kind_check
  CHECK (kind IN ('prepare','embedding','vision','group','suggest','export','complete','story','orientation'));

INSERT INTO processing_task(kind,input_key,payload,owner)
SELECT DISTINCT ON (a.id) 'orientation',a.id::text||':'||d.checksum,jsonb_build_object('asset',a.id,'checksum',d.checksum),a.owner
FROM asset a JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis'
JOIN LATERAL (SELECT result FROM asset_analysis ar WHERE ar.asset=a.id AND ar.input_checksum=d.checksum AND result ? 'score'
  ORDER BY created_at DESC LIMIT 1) ar ON true
WHERE a.state='ready' AND a.deleted_at IS NULL AND a.visual_revision=1 AND NOT a.original_missing
  AND ar.result->'rotation'->>'turn' IN ('90','180','270')
  AND CASE WHEN jsonb_typeof(ar.result->'rotation'->'confidence')='number'
    THEN (ar.result->'rotation'->>'confidence')::numeric>=.85 ELSE false END
ORDER BY a.id,d.preprocess_version DESC
ON CONFLICT (kind,input_key) DO NOTHING;
