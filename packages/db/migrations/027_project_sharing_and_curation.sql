CREATE TABLE project_share (
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  viewer uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project,viewer)
);
CREATE INDEX project_share_viewer ON project_share(viewer,project);
CREATE INDEX profile_share_email ON app_profile(lower(verified_email)) WHERE enabled AND verified_email IS NOT NULL;
CREATE TABLE project_share_lookup (
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  day date NOT NULL,
  count integer NOT NULL,
  PRIMARY KEY(owner,day)
);

ALTER TABLE project ADD COLUMN photo_fit text NOT NULL DEFAULT 'fill' CHECK (photo_fit IN ('fill','fit'));
ALTER TABLE imported_sidecar ADD COLUMN related_assets uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE memory ADD COLUMN automatic_title_attempted boolean NOT NULL DEFAULT false;

INSERT INTO processing_task(kind,input_key,payload)
SELECT 'group',e.project || ':' || e.asset,jsonb_build_object('project',e.project,'asset',e.asset)
FROM clustering_exception e JOIN project p ON p.id=e.project AND NOT p.library_import AND p.archived_at IS NULL
JOIN project_asset pa ON pa.project=e.project AND pa.asset=e.asset AND pa.included
JOIN asset a ON a.id=e.asset AND a.state='ready' AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
WHERE e.resolution IS NULL AND NOT EXISTS (SELECT 1 FROM memory_asset ma WHERE ma.project=e.project AND ma.asset=e.asset)
ON CONFLICT (kind,input_key) DO UPDATE SET state='pending',attempt=0,available_at=now(),dispatched_at=NULL
WHERE processing_task.state IN ('done','failed','canceled');
