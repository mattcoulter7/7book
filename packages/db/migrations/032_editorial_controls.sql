ALTER TABLE memory ADD COLUMN pick_count smallint NOT NULL DEFAULT 7 CHECK (pick_count BETWEEN 1 AND 7);
ALTER TABLE memory ADD COLUMN title_manual boolean NOT NULL DEFAULT false;
UPDATE memory m SET title_manual=true WHERE m.protected AND m.title NOT IN ('Untitled memory','Undated photos')
  AND NOT EXISTS (SELECT 1 FROM memory_story_draft d WHERE d.memory=m.id AND d.state='applied' AND d.output->>'title'=m.title);
ALTER TABLE project_share ADD COLUMN role text NOT NULL DEFAULT 'view' CHECK (role IN ('view','edit'));
CREATE TRIGGER refresh_picks_reassessment AFTER UPDATE OF result ON asset_analysis
  FOR EACH ROW WHEN (OLD.result IS DISTINCT FROM NEW.result) EXECUTE FUNCTION mark_memory_picks();
