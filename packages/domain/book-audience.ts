import type { Tx } from "@7book/db";
import { lock } from "@7book/ai";
import type { AssetGeometry } from "@7book/book/types";

export async function bookAudienceOptions(tx: Tx, owner: string, project: string) {
  const { rows } = await tx.query<{ key: string; label: string; kind: "profile" | "person" }>(`WITH people AS (
    SELECT DISTINCT imported.person_name AS name FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.deleted_at IS NULL
    JOIN asset_metadata md ON md.asset=a.id CROSS JOIN LATERAL unnest(imported_photo_people(md.raw)) AS imported(person_name)
    WHERE pa.project=$2 AND pa.owner=$1 AND pa.included
  )
  SELECT 'profile:'||p.id AS key,CASE WHEN p.id=$1 THEN 'Me' ELSE p.display_name END AS label,'profile' AS kind
    FROM app_profile p WHERE p.enabled AND (p.id=$1 OR EXISTS (SELECT 1 FROM photo_person_profile b WHERE b.owner=$1 AND b.profile=p.id)
      OR EXISTS (SELECT 1 FROM project_share s WHERE s.project=$2 AND s.viewer=p.id))
  UNION ALL SELECT 'person:'||lower(name),min(name),'person' FROM people GROUP BY lower(name)
  ORDER BY kind DESC,label,key`, [owner, project]);
  return rows;
}

export async function audienceCoverPhotos(tx: Tx, owner: string, project: string, audience: string[]) {
  const { rows } = await tx.query<AssetGeometry & { memory: string | null; score: number | null }>(`SELECT a.id,a.width,a.height,a.name AS alt,ma.memory,
    coalesce(ma.focal_x,.5) AS "focalX",coalesce(ma.focal_y,.5) AS "focalY",rating.score
    FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.deleted_at IS NULL AND a.state='ready'
    JOIN asset_metadata md ON md.asset=a.id
    LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=a.id
    LEFT JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$4
    LEFT JOIN LATERAL (SELECT (result->>'score')::int AS score FROM asset_analysis
      WHERE asset=a.id AND input_checksum=d.checksum AND result?'score' ORDER BY created_at DESC LIMIT 1) rating ON true
    WHERE pa.project=$2 AND pa.owner=$1 AND pa.included AND NOT a.original_missing AND NOT coalesce(ma.excluded,false)
      AND (NOT EXISTS(SELECT 1 FROM project WHERE id=$2 AND pipeline_version=2) OR EXISTS(
        SELECT 1 FROM memory m WHERE m.id=ma.memory AND m.included))
      AND a.width>0 AND a.height>0
      AND NOT EXISTS (SELECT 1 FROM unnest($3::text[]) AS wanted(key) WHERE NOT (
        left(wanted.key,7)='person:' AND substr(wanted.key,8)=ANY(md.people_keys)
        OR left(wanted.key,8)='profile:' AND EXISTS (SELECT 1 FROM photo_person_profile b JOIN app_profile p ON p.id=b.profile AND p.enabled
          WHERE b.owner=pa.owner AND b.profile::text=substr(wanted.key,9) AND b.person_key=ANY(md.people_keys))))
    ORDER BY rating.score DESC NULLS LAST,pa.imported_at,a.id`, [owner, project, audience, lock.preprocessingVersion]);
  return rows;
}
