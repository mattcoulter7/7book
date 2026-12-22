ALTER TABLE memory ADD COLUMN pick_limit_override smallint CHECK (pick_limit_override BETWEEN 1 AND 7);

-- A smaller existing visit limit is compatible with the current book maximum.
-- Preserve it through future global changes. Larger values can arise from
-- protected picks and do not establish a separate deliberate limit.
UPDATE memory m SET pick_limit_override=m.pick_count
FROM project p WHERE p.id=m.project AND m.pick_count<p.pick_count;
