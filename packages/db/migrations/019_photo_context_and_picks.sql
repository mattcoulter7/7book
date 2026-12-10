ALTER TABLE asset ADD COLUMN context_note text NOT NULL DEFAULT '';
ALTER TABLE asset ADD COLUMN context_revision integer NOT NULL DEFAULT 1;
ALTER TABLE memory ADD COLUMN automatic_picks boolean NOT NULL DEFAULT true;
ALTER TABLE memory ADD COLUMN refresh_picks_at timestamptz;

UPDATE memory SET automatic_picks=false WHERE selection_accepted
  OR EXISTS (SELECT 1 FROM selection_item WHERE memory=memory.id);
UPDATE memory m SET refresh_picks_at=now() WHERE automatic_picks
  AND EXISTS (SELECT 1 FROM memory_asset WHERE memory=m.id AND NOT excluded);
CREATE INDEX memory_refresh_picks ON memory(refresh_picks_at,id) WHERE automatic_picks AND refresh_picks_at IS NOT NULL;

CREATE FUNCTION mark_memory_picks() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='memory_asset' THEN
    IF TG_OP <> 'INSERT' THEN
      UPDATE memory SET refresh_picks_at=now() WHERE id=OLD.memory AND automatic_picks;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      UPDATE memory SET refresh_picks_at=now() WHERE id=NEW.memory AND automatic_picks;
    END IF;
  ELSE
    UPDATE memory SET refresh_picks_at=now() WHERE automatic_picks AND id IN
      (SELECT memory FROM memory_asset WHERE asset=NEW.asset AND NOT excluded);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER refresh_picks_membership AFTER INSERT OR DELETE OR UPDATE OF excluded,memory ON memory_asset
  FOR EACH ROW EXECUTE FUNCTION mark_memory_picks();
CREATE TRIGGER refresh_picks_assessment AFTER INSERT ON asset_analysis FOR EACH ROW EXECUTE FUNCTION mark_memory_picks();
CREATE TRIGGER refresh_picks_embedding AFTER INSERT ON asset_embedding FOR EACH ROW EXECUTE FUNCTION mark_memory_picks();
