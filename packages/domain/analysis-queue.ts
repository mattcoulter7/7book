import { embeddingSpace } from "@7book/ai";
import { editorialVersion } from "@7book/ai/editorial";
import type { Tx } from "@7book/db";

export async function queueAnalysis(tx: Tx, asset: string, checksum: string, stage: "vision" | "embedding", retry = false) {
  const version = stage === "vision" ? editorialVersion : embeddingSpace;
  await tx.query(`INSERT INTO processing_task(kind,input_key,payload) VALUES ($1,$2,$3)
    ON CONFLICT (kind,input_key) DO UPDATE SET state='pending',attempt=0,available_at=now(),error=NULL,dispatched_at=NULL
    WHERE processing_task.state IN ('failed','canceled') AND $4`, [stage, `${asset}:${version}:${checksum}`, { asset, checksum }, retry]);
}
