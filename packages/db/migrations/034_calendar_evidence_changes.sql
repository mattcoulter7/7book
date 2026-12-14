CREATE FUNCTION clear_calendar_place_on_metadata_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM google_calendar_photo_place WHERE asset=NEW.asset;
  RETURN NULL;
END
$$;

CREATE TRIGGER clear_calendar_place_on_metadata_change AFTER UPDATE OF raw ON asset_metadata
  FOR EACH ROW WHEN (OLD.raw IS DISTINCT FROM NEW.raw) EXECUTE FUNCTION clear_calendar_place_on_metadata_change();
