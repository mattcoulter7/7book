UPDATE memory m SET refresh_picks_at=coalesce(refresh_picks_at,now())
FROM project p
WHERE m.project=p.id AND p.archived_at IS NULL AND m.included AND m.automatic_picks
  AND EXISTS (
    SELECT 1 FROM memory_asset ma JOIN asset_metadata md ON md.asset=ma.asset
    WHERE ma.memory=m.id AND NOT ma.excluded AND cardinality(md.people_keys)>0
  );
