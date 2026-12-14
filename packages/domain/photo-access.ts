import { z } from "zod";
import { lock } from "@7book/ai";
import { BookError, id, ids } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import { findShareProfiles, trackRecipientLookup } from "./sharing";

const nameQuery = z.string().trim().min(3).max(254);
const personLabel = z.string().trim().min(1).max(140);
export const photoAccessAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("search"), query: nameQuery }),
  z.object({ op: z.literal("linkMe"), person: personLabel }),
  z.object({ op: z.literal("linkPerson"), person: personLabel, query: nameQuery, viewer: id }),
  z.object({ op: z.literal("shareLibrary"), query: nameQuery, viewer: id }),
  z.object({ op: z.literal("sharePhotos"), query: nameQuery, viewer: id, assets: ids }),
  z.object({ op: z.literal("revokePerson"), person: personLabel, viewer: id }),
  z.object({ op: z.literal("revokeLibrary"), viewer: id }),
  z.object({ op: z.literal("revokePhotos"), viewer: id, assets: ids.optional() }),
]);

export async function photoAccessSettings(owner: string, assets?: string[]) {
  const [people, links, grants] = await Promise.all([
    pool.query<{ person: string }>(`SELECT DISTINCT person FROM asset a JOIN asset_metadata md ON md.asset=a.id
      CROSS JOIN LATERAL unnest(imported_photo_people(md.raw)) person
      WHERE a.owner=$1 AND a.deleted_at IS NULL ORDER BY person`, [owner]),
    pool.query<{ person: string; viewer: string; name: string }>(`SELECT g.person,g.profile AS viewer,u.display_name AS name
      FROM photo_person_profile g JOIN app_profile u ON u.id=g.profile WHERE g.owner=$1 ORDER BY g.person`, [owner]),
    pool.query<{ viewer: string; name: string; count: number; scope: "library" | "photos" }>(`SELECT u.id AS viewer,u.display_name AS name,0 AS count,'library' AS scope
      FROM photo_library_share g JOIN app_profile u ON u.id=g.viewer WHERE g.owner=$1
      UNION ALL SELECT u.id,u.display_name,count(*)::int,'photos' FROM photo_share g JOIN app_profile u ON u.id=g.viewer
      JOIN asset a ON a.id=g.asset AND a.deleted_at IS NULL WHERE g.owner=$1 AND ($2::uuid[] IS NULL OR g.asset=ANY($2))
      GROUP BY u.id,u.display_name ORDER BY name,scope`, [owner, assets ?? null]),
  ]);
  return { people: people.rows.map(({ person }) => person), links: links.rows, grants: grants.rows };
}

export async function editPhotoAccess(owner: string, action: z.infer<typeof photoAccessAction>) {
  return transaction(async (tx) => {
    if ("query" in action) {
      await trackRecipientLookup(tx, owner);
      const matches = await findShareProfiles(tx, owner, action.query, action.op === "search" ? undefined : action.viewer);
      if (action.op === "search") return { matches };
      if (matches.length !== 1) throw new BookError("SHARE_NOT_FOUND", "Search for the recipient again.", 404);
    }
    if (action.op === "linkPerson" || action.op === "linkMe") {
      const viewer = action.op === "linkMe" ? owner : action.viewer;
      const result = await tx.query(`INSERT INTO photo_person_profile(owner,person,profile)
        SELECT $1,$2,$3 WHERE EXISTS(SELECT 1 FROM asset a JOIN asset_metadata md ON md.asset=a.id
          WHERE a.owner=$1 AND a.deleted_at IS NULL AND md.people_keys @> ARRAY[lower(trim(normalize($2, NFC)))])
        ON CONFLICT(owner,person_key) DO UPDATE SET profile=excluded.profile,person=excluded.person`, [owner, action.person, viewer]);
      if (!result.rowCount) throw new BookError("PERSON_NOT_FOUND", "Choose a person from your imported photos.", 404);
    } else if (action.op === "revokePerson") {
      await tx.query("DELETE FROM photo_person_profile WHERE owner=$1 AND person_key=lower(trim(normalize($2, NFC))) AND profile=$3",
        [owner, action.person, action.viewer]);
    } else if (action.op === "sharePhotos") {
      const assets = [...new Set(action.assets)];
      const owned = await tx.query(`SELECT id FROM asset WHERE owner=$1 AND id=ANY($2::uuid[]) AND state='ready' AND deleted_at IS NULL FOR KEY SHARE`, [owner, assets]);
      if (owned.rowCount !== assets.length) throw new BookError("PHOTO_UNAVAILABLE", "One or more photos are unavailable to share.", 409);
      await tx.query(`INSERT INTO photo_share(owner,viewer,asset) SELECT $1,$2,asset FROM unnest($3::uuid[]) asset ON CONFLICT DO NOTHING`,
        [owner, action.viewer, assets]);
    } else if (action.op === "revokePhotos") {
      await tx.query("DELETE FROM photo_share WHERE owner=$1 AND viewer=$2 AND ($3::uuid[] IS NULL OR asset=ANY($3))",
        [owner, action.viewer, action.assets ?? null]);
    } else if (action.op === "shareLibrary") {
      await tx.query("INSERT INTO photo_library_share(owner,viewer) VALUES ($1,$2) ON CONFLICT DO NOTHING", [owner, action.viewer]);
    } else if (action.op === "revokeLibrary") {
      await tx.query("DELETE FROM photo_library_share WHERE owner=$1 AND viewer=$2", [owner, action.viewer]);
    }
    return { saved: true };
  });
}

export async function readReceivedPhotos(viewer: string, after?: string, assets?: string[]) {
  const { rows } = await pool.query<{ id: string; score: number | null }>(`SELECT a.id,(rating.result->>'score')::int AS score
    FROM asset a JOIN app_profile owner ON owner.id=a.owner AND owner.enabled
    LEFT JOIN asset_derivative prepared ON prepared.asset=a.id AND prepared.purpose='analysis' AND prepared.preprocess_version=$3
    LEFT JOIN LATERAL (SELECT result FROM asset_analysis WHERE asset=a.id AND input_checksum=prepared.checksum AND result ? 'score'
      ORDER BY created_at DESC LIMIT 1) rating ON true
    WHERE a.deleted_at IS NULL AND a.state='ready' AND a.owner<>$1 AND ($2::uuid IS NULL OR a.id>$2)
      AND ($4::uuid[] IS NULL OR a.id=ANY($4))
      AND EXISTS(SELECT 1 FROM received_photo_access g WHERE g.viewer=$1 AND g.owner=a.owner AND g.asset=a.id)
    ORDER BY a.id LIMIT 121`, [viewer, after ?? null, lock.preprocessingVersion, assets ?? null]);
  return { photos: rows.slice(0, 120), next: rows.length > 120 ? rows[119].id : null };
}

export async function receivedPhotoKey(viewer: string, asset: string, purpose: "thumb" | "preview") {
  const { rows: [photo] } = await pool.query<{ key: string }>(`SELECT d.storage_key AS key FROM asset a
    JOIN app_profile profile ON profile.id=a.owner AND profile.enabled
    JOIN asset_derivative d ON d.asset=a.id AND d.purpose=$3 AND d.preprocess_version=$4
    WHERE a.id=$2 AND a.state='ready' AND a.deleted_at IS NULL
    AND EXISTS(SELECT 1 FROM received_photo_access g WHERE g.viewer=$1 AND g.asset=a.id AND g.owner=a.owner)`,
  [viewer, asset, purpose, lock.preprocessingVersion]);
  return photo?.key;
}
