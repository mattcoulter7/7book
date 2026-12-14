import { createHash } from "node:crypto";
import { z } from "zod";
import { maxCurationFinalists, photosPerCurationCard, rankMemoryPhotos } from "@7book/ai/curation";
import { id } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import {
  curatedOrder, curationBatches, curationScores, maximumCurationPhotos, shortlist,
  type CurationBallot,
} from "@7book/selection/curation";
import { renderCurationCards } from "./contact-card";
import { curationInput } from "./curation-state";
import { takeHostedProviderBudget } from "./hosted-processing";
import { reviewData } from "./memories";
import { finishIngestionTask, lockIngestionTask, releaseIngestionTask, type IngestionTask } from "./task-state";

const payloadSchema = z.object({
  memory: id, project: id, snapshot: z.string().regex(/^[0-9a-f]{64}$/),
  rounds: z.record(z.string(), z.array(z.number().int())).default({}),
});

export async function runCuration(task: IngestionTask, signal: AbortSignal) {
  // Tasks dispatched before the upgrade have the old pair payload.
  const parsed = payloadSchema.safeParse(task.payload);
  const finish = () => transaction((tx) => finishIngestionTask(tx, task));
  if (!parsed.success) return finish();

  const { memory, project, snapshot, rounds } = parsed.data;
  const input = await curationInput(pool, memory);
  async function isCurrent() {
    const { rowCount } = await pool.query(`SELECT 1 FROM memory m JOIN project p ON p.id=m.project
      WHERE m.id=$1 AND p.id=$2 AND p.archived_at IS NULL AND m.included AND m.automatic_picks`, [memory, project]);
    return rowCount && (await curationInput(pool, memory)).snapshot === snapshot;
  }
  if (input.snapshot !== snapshot || input.rows.length < 2 || !await isCurrent()) return finish();

  const { candidates, photos } = await transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    return reviewData(tx, memory, undefined, true);
  });
  const thumbnails = new Map(input.rows.map(({ id, thumbnail }) => [id, thumbnail]));
  // Give current analysis a brief head start. The local picks remain usable while waiting.
  if (photos.some((photo) => thumbnails.has(photo.id) &&
    [photo.visionState, photo.embeddingState].some((state) => state === "pending" || state === "running"))) {
    const waiting = await pool.query("SELECT 1 FROM processing_task WHERE id=$1 AND created_at>now()-interval '3 minutes'", [task.id]);
    if (waiting.rowCount) return releaseIngestionTask(task, 20, false);
  }

  const poolPhotos = shortlist(candidates.filter((photo) => thumbnails.has(photo.id)), maximumCurationPhotos,
    (photo) => photo.quality ?? 0.5);
  if (poolPhotos.length < 2) return finish();

  async function vote(assets: string[], phase: "comparison" | "spread") {
    const key = createHash("sha256").update(JSON.stringify([phase, assets])).digest("hex");
    const cached = rounds[key];
    if (cached) return cached.map((position) => assets[position]);
    signal.throwIfAborted();
    if (!await isCurrent()) return null;
    const cards = await renderCurationCards(assets.map((asset) => thumbnails.get(asset)!), signal);
    if (!await isCurrent()) return null;
    if (!await takeHostedProviderBudget(task)) {
      await releaseIngestionTask(task, 300, false);
      return null;
    }
    const order = await rankMemoryPhotos(cards, assets.length, phase, signal, input.pickCount).catch((error: unknown) => {
      if (error instanceof z.ZodError) throw new Error("Photo comparison returned incomplete data.");
      throw error;
    });
    const checkpoint = await pool.query(`UPDATE processing_task SET payload=jsonb_set(payload,'{rounds}',
      coalesce(payload->'rounds','{}'::jsonb) || jsonb_build_object($3::text,$4::jsonb))
      WHERE id=$1 AND state='running' AND lease_token=$2`, [task.id, task.lease_token, key, JSON.stringify(order)]);
    return checkpoint.rowCount ? order.map((position) => assets[position]) : null;
  }
  async function compare(assets: string[], phase: "comparison" | "spread"): Promise<CurationBallot | null> {
    const order = curatedOrder(assets, snapshot + phase);
    const forward = await vote(order, phase);
    if (!forward) return null;
    const reverse = await vote([...order].reverse(), phase);
    return reverse ? { forward, reverse } : null;
  }
  // When a pass stops for budget or staleness, only finish if this worker still owns the lease.
  const ballots: CurationBallot[] = [];
  if (poolPhotos.length > maxCurationFinalists) {
    for (const panel of curationBatches(poolPhotos.map((photo) => photo.id), photosPerCurationCard)) {
      const ballot = await compare(panel, "comparison");
      if (!ballot) return finish();
      ballots.push(ballot);
    }
  }
  const preliminary = curationScores(ballots);
  const finalists = shortlist(poolPhotos, maxCurationFinalists, (photo) =>
    0.9 * (preliminary.get(photo.id) ?? 0.5) + 0.1 * (photo.quality ?? 0.5));
  const spread = await compare(finalists.map((photo) => photo.id), "spread");
  if (!spread) return finish();
  const scores = new Map([...preliminary].map(([asset, score]) => [asset, 0.30 + 0.16 * score]));
  for (const [asset, score] of curationScores([spread])) {
    const endorsed = Number(spread.forward.indexOf(asset) < input.pickCount) + Number(spread.reverse.indexOf(asset) < input.pickCount);
    scores.set(asset, 0.39 + 0.42 * score + 0.085 * endorsed);
  }

  await transaction(async (tx) => {
    const locked = await tx.query("SELECT 1 FROM project WHERE id=$1 AND archived_at IS NULL FOR UPDATE", [project]);
    const current = await tx.query(`SELECT 1 FROM memory WHERE id=$1 AND project=$2 AND included AND automatic_picks FOR UPDATE`, [memory, project]);
    if (!await lockIngestionTask(tx, task)) return;
    if (locked.rowCount && current.rowCount && (await curationInput(tx, memory)).snapshot === snapshot) {
      await tx.query(`INSERT INTO memory_curation(memory,snapshot,scores,ballots) VALUES ($1,$2,$3,$4)
        ON CONFLICT (memory) DO UPDATE SET snapshot=excluded.snapshot,scores=excluded.scores,ballots=excluded.ballots`,
      [memory, snapshot, Object.fromEntries(scores), JSON.stringify([...ballots, spread])]);
      await tx.query("UPDATE memory SET refresh_picks_at=now() WHERE id=$1", [memory]);
    }
    await finishIngestionTask(tx, task);
  });
}
