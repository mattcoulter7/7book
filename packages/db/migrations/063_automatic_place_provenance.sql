CREATE TEMP TABLE active_place_change ON COMMIT DROP AS
WITH latest AS (
  SELECT DISTINCT ON (c.project,j.asset) c.id AS change,c.project,j.asset,c.suggestion_type,c.automatic
  FROM photo_metadata_change c
  CROSS JOIN LATERAL jsonb_to_recordset(c.photos) j(asset uuid,before jsonb,after jsonb)
  JOIN project_asset pa ON pa.project=c.project AND pa.asset=j.asset
  WHERE c.undone_at IS NULL AND NOT j.asset=ANY(c.undone_assets)
    AND j.after->>'placeLabel'<>'' AND NOT pa.overrides ? 'automaticPlaceSource'
    AND j.after->'placeLabel'=pa.overrides->'placeLabel'
    AND j.after->'latitude' IS NOT DISTINCT FROM pa.overrides->'latitude'
    AND j.after->'longitude' IS NOT DISTINCT FROM pa.overrides->'longitude'
    AND j.after->'googlePlaceId' IS NOT DISTINCT FROM pa.overrides->'googlePlaceId'
    AND (c.suggestion_type IN ('gps','place','calendar')
      OR j.before->'placeLabel' IS DISTINCT FROM j.after->'placeLabel'
      OR j.before->'latitude' IS DISTINCT FROM j.after->'latitude'
      OR j.before->'longitude' IS DISTINCT FROM j.after->'longitude'
      OR j.before->'googlePlaceId' IS DISTINCT FROM j.after->'googlePlaceId')
  ORDER BY c.project,j.asset,c.created_at DESC,c.id
)
SELECT change,project,asset,suggestion_type FROM latest
WHERE automatic AND suggestion_type IN ('gps','place','calendar');

UPDATE project_asset pa SET overrides=pa.overrides||jsonb_build_object('automaticPlaceSource',r.suggestion_type)
FROM active_place_change r WHERE pa.project=r.project AND pa.asset=r.asset;

UPDATE photo_metadata_change c SET photos=(
  SELECT jsonb_agg(CASE WHEN r.suggestion_type IS NULL THEN j.item
    ELSE jsonb_set(j.item,'{after,automaticPlaceSource}',to_jsonb(r.suggestion_type)) END ORDER BY j.ordinal)
  FROM jsonb_array_elements(c.photos) WITH ORDINALITY j(item,ordinal)
  LEFT JOIN active_place_change r ON r.change=c.id AND r.asset=(j.item->>'asset')::uuid
) WHERE EXISTS (SELECT 1 FROM active_place_change r WHERE r.change=c.id);

UPDATE photo_review_scan SET revision=-1,scanned_at='-infinity';
