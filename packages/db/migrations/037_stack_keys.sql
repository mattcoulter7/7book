ALTER TABLE memory_asset ADD COLUMN stack_preferred_at timestamptz;

CREATE FUNCTION edited_takeout_variant(filename text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT filename ~* '[-_](edited|modifi[ée]|modificato|bearbeitet|editad[oa]|bewerkt|redigerad|redigert|muokattu)(\([0-9]+\))?\.[^.]+$'
$$;

CREATE TEMP TABLE stack_pick_replacements ON COMMIT DROP AS
SELECT s.memory,s.asset AS old_asset,preferred.asset AS new_asset
FROM selection_item s JOIN memory m ON m.id=s.memory AND m.automatic_picks
JOIN asset current ON current.id=s.asset
JOIN LATERAL (
  SELECT ma.asset FROM memory_asset ma JOIN asset a ON a.id=ma.asset AND a.deleted_at IS NULL AND a.state='ready'
  WHERE ma.memory=s.memory AND ma.stack=s.stack AND ma.asset<>s.asset AND NOT ma.excluded AND edited_takeout_variant(a.name)
  ORDER BY a.created_at DESC,a.id LIMIT 1
) preferred ON true
WHERE NOT s.pinned AND NOT edited_takeout_variant(current.name);

UPDATE selection_item s SET asset=r.new_asset FROM stack_pick_replacements r WHERE s.memory=r.memory AND s.asset=r.old_asset;
UPDATE memory m SET hero=r.new_asset FROM stack_pick_replacements r WHERE m.id=r.memory AND m.hero=r.old_asset;
UPDATE memory m SET selection_revision=selection_revision+1,revision=revision+1,refresh_picks_at=now()
WHERE EXISTS (SELECT 1 FROM stack_pick_replacements r WHERE r.memory=m.id);
UPDATE project p SET cover_asset=r.new_asset,revision=p.revision+1
FROM stack_pick_replacements r JOIN memory m ON m.id=r.memory WHERE p.id=m.project AND p.cover_asset=r.old_asset;
