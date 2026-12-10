ALTER TABLE credit_entry ADD COLUMN photo_name text;
ALTER TABLE credit_entry ADD COLUMN photo_asset uuid;
CREATE INDEX credit_history_owner ON credit_entry(owner,id DESC)
  WHERE action IN ('grant','consume','expire','reverse');

UPDATE credit_entry e SET photo_name=a.name,photo_asset=a.id
FROM photo_processing_request r JOIN asset a ON a.id=r.asset AND a.owner=r.owner
WHERE e.owner=r.owner AND e.action='consume' AND e.business_key='consume:' || r.reservation::text;
