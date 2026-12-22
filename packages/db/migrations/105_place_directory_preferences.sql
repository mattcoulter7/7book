-- Owner-only directory presentation. These records are deliberately separate
-- from place, place_alias, context observations and per-photo place decisions.
CREATE TABLE place_directory_preference (
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  place_id uuid,
  origin text NOT NULL CHECK (origin IN ('canonical','previous','imported','personal')),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  latitude double precision CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision CHECK (longitude BETWEEN -180 AND 180),
  regions text[] NOT NULL DEFAULT '{}',
  provider_namespace text,
  provider_id text,
  favorite boolean NOT NULL DEFAULT false,
  nickname text CHECK (length(nickname) BETWEEN 1 AND 100),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner,id),
  FOREIGN KEY (place_id,owner) REFERENCES place(id,owner) ON DELETE SET NULL (place_id),
  CHECK ((latitude IS NULL)=(longitude IS NULL)),
  CHECK ((provider_namespace IS NULL)=(provider_id IS NULL))
);
CREATE UNIQUE INDEX place_directory_canonical_preference ON place_directory_preference(owner,place_id) WHERE place_id IS NOT NULL;
CREATE UNIQUE INDEX place_directory_provider_preference ON place_directory_preference(owner,provider_namespace,provider_id) WHERE provider_id IS NOT NULL;

-- Keep the canonical places the previous directory advertised as saved. An
-- imported observation remains visible through its live grant; copying it here
-- without the owner saving it would retain removed private source information.
INSERT INTO place_directory_preference(owner,id,place_id,origin,label,latitude,longitude,regions,provider_namespace,provider_id,favorite)
SELECT p.owner,p.id,p.id,'previous',p.label,p.latitude,p.longitude,p.regions,alias.namespace,alias.external_id,true
FROM place p LEFT JOIN LATERAL (SELECT namespace,external_id FROM place_alias a WHERE a.owner=p.owner AND a.place_id=p.id
  AND a.namespace IN ('google','geoapify','osm','overture') ORDER BY a.namespace,a.external_id LIMIT 1) alias ON true
WHERE p.label IS NOT NULL AND (p.source='manual' OR EXISTS(
  SELECT 1 FROM photo_place_decision d WHERE d.owner=p.owner AND d.place_id=p.id AND d.mode='manual'))
ON CONFLICT DO NOTHING;
