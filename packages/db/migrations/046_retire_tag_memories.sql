ALTER TABLE project ADD COLUMN retire_tag_memories_at timestamptz;
CREATE INDEX project_retire_tag_memories ON project(retire_tag_memories_at,id) WHERE retire_tag_memories_at IS NOT NULL;

UPDATE project p SET retire_tag_memories_at=now()
WHERE EXISTS (SELECT 1 FROM memory m WHERE m.project=p.id AND m.grouping='theme');

CREATE VIEW visible_memory_asset AS
SELECT ma.* FROM memory_asset ma
JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset AND pa.included
JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.state='ready' AND a.deleted_at IS NULL;

UPDATE memory m SET included=false,hero=NULL,revision=revision+1
WHERE m.included AND NOT EXISTS (SELECT 1 FROM memory_asset ma WHERE ma.memory=m.id);
