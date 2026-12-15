UPDATE project p SET reconcile_venues_at=coalesce(p.reconcile_venues_at,now())
WHERE NOT p.library_import AND p.archived_at IS NULL AND EXISTS (
  SELECT 1 FROM memory m WHERE m.project=p.id AND m.included AND m.start_date IS NOT NULL
  GROUP BY m.start_date HAVING count(*)>1
);
