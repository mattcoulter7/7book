import { embeddingSpace, lock } from "@7book/ai";
import { pool } from "@7book/db";

export type SimilarityPoint = { id: string; name: string; x: number; y: number };
type Vector = { id: string; name: string; values: number[] };
const maxPlotPhotos = 480;
const nearestNeighborCount = 3;

function dot(a: ArrayLike<number>, b: ArrayLike<number>) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

// Project the centred, unit-length image embeddings onto two principal axes.
export function projectSimilarPhotos(vectors: Vector[]): SimilarityPoint[] {
  if (!vectors.length) return [];
  const dimensions = vectors[0].values.length;
  const mean = new Float64Array(dimensions);
  for (const { values } of vectors) {
    for (let i = 0; i < dimensions; i++) mean[i] += values[i] / vectors.length;
  }
  const centered = vectors.map(({ values }) => Float64Array.from(values, (value, i) => value - mean[i]));
  function principalAxis(seed: number, first?: Float64Array) {
    let axis = Float64Array.from(mean, (_, i) => Math.sin((i + 1) * seed));
    for (let pass = 0; pass < 18; pass++) {
      const next = new Float64Array(dimensions);
      for (const vector of centered) {
        const weight = dot(vector, axis);
        for (let i = 0; i < dimensions; i++) next[i] += vector[i] * weight;
      }
      const overlap = first ? dot(next, first) : 0;
      if (first) for (let i = 0; i < dimensions; i++) next[i] -= overlap * first[i];
      const norm = Math.sqrt(dot(next, next));
      if (norm < 1e-9) return new Float64Array(dimensions);
      axis = next.map((value) => value / norm);
    }
    return axis;
  }
  const horizontal = principalAxis(1.7);
  const vertical = principalAxis(2.9, horizontal);
  const x = centered.map((vector) => dot(vector, horizontal));
  const y = centered.map((vector) => dot(vector, vertical));
  const left = Math.min(...x), top = Math.min(...y);
  const width = Math.max(...x) - left, height = Math.max(...y) - top;
  const scale = Math.max(width, height, 1e-9);
  return vectors.map(({ id, name }, i) => ({ id, name,
    x: .5 + (x[i] - left - width / 2) / scale * .88,
    y: .5 + (y[i] - top - height / 2) / scale * .88,
  }));
}

// Draw links from original embeddings rather than guessing similarity from the 2D projection.
export function linkSimilarPhotos(vectors: Vector[]) {
  const neighbors = vectors.map(() => [] as { id: string; score: number }[]);
  function keepNeighbor(index: number, id: string, score: number) {
    const closest = neighbors[index];
    const insertion = closest.findIndex((neighbor) => score > neighbor.score);
    if (insertion < 0 && closest.length < nearestNeighborCount) closest.push({ id, score });
    if (insertion >= 0) closest.splice(insertion, 0, { id, score });
    if (closest.length > nearestNeighborCount) closest.pop();
  }
  for (let first = 0; first < vectors.length; first++) {
    for (let second = first + 1; second < vectors.length; second++) {
      const score = dot(vectors[first].values, vectors[second].values);
      keepNeighbor(first, vectors[second].id, score);
      keepNeighbor(second, vectors[first].id, score);
    }
  }
  return projectSimilarPhotos(vectors).map((point, index) => ({ ...point,
    neighbors: neighbors[index].map(({ id }) => id),
  }));
}

export async function readPhotoSimilarity(owner: string, assets: string[], project?: string) {
  if (!assets.length) return { points: [], comparable: 0 };
  const { rows } = await pool.query<{ id: string; name: string; embedding: string; total: number }>(`
    WITH comparable AS (
      SELECT a.id,a.name,e.embedding,row_number() OVER (ORDER BY a.id) AS position,count(*) OVER ()::int AS total
      FROM asset a JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$3
      JOIN asset_embedding e ON e.asset=a.id AND e.preprocess_version=$3 AND e.space=$4 AND e.input_checksum=d.checksum
      WHERE a.id=ANY($2::uuid[]) AND a.deleted_at IS NULL AND a.state='ready'
        AND ($6::uuid IS NULL OR EXISTS(SELECT 1 FROM project_asset pa JOIN project p ON p.id=pa.project AND p.archived_at IS NULL
          WHERE pa.project=$6 AND pa.asset=a.id AND pa.owner=a.owner AND pa.included AND (p.owner=$1 OR EXISTS(SELECT 1 FROM project_share s WHERE s.project=p.id AND s.viewer=$1 AND s.role='edit'))))
        AND (a.owner=$1 OR EXISTS (
        SELECT 1 FROM project_asset pa JOIN project p ON p.id=pa.project AND p.owner=a.owner
        JOIN app_profile author ON author.id=p.owner AND author.enabled
        JOIN project_share s ON s.project=p.id AND s.viewer=$1 AND s.role='edit'
        WHERE pa.asset=a.id AND pa.owner=a.owner AND pa.included AND p.archived_at IS NULL AND NOT p.library_import))
    )
    SELECT id,name,embedding::text,total FROM comparable
    WHERE (position-1) % greatest(1,ceil(total::numeric/$5::int)::int)=0 ORDER BY position LIMIT $5`,
  [owner, assets, lock.preprocessingVersion, embeddingSpace, maxPlotPhotos, project ?? null]);
  const vectors = rows.map(({ id, name, embedding }) => ({ id, name, values: JSON.parse(embedding) as number[] }));
  return { points: linkSimilarPhotos(vectors), comparable: rows[0]?.total ?? 0 };
}
