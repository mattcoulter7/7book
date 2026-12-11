ALTER TABLE project ADD COLUMN memory_order jsonb NOT NULL DEFAULT '{"kind":"date"}';
ALTER TABLE memory ADD COLUMN date_confirmed boolean NOT NULL DEFAULT false;

UPDATE project p SET memory_order='{"kind":"manual"}'
WHERE EXISTS (SELECT 1 FROM board_change c WHERE c.project=p.id AND NOT c.undone AND c.result->>'message'='Spread moved.');
