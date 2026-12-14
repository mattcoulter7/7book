ALTER TABLE memory DROP CONSTRAINT memory_grouping_check;
ALTER TABLE memory ADD CONSTRAINT memory_grouping_check CHECK (grouping IN ('time','place','similarity','manual','uncertain','theme'));
ALTER TABLE memory ADD COLUMN theme_tag text;
ALTER TABLE project ADD COLUMN refresh_themes_at timestamptz;
CREATE INDEX project_refresh_themes ON project(refresh_themes_at,id) WHERE refresh_themes_at IS NOT NULL;
