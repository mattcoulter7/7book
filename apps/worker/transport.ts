import { setTimeout as delay } from "node:timers/promises";
import { Kafka, Partitioners, logLevel } from "kafkajs";
import { z } from "zod";
import { pool } from "@7book/db";

const requestTopic = "7book.stage.requests.v1";
const deadTopic = "7book.stage.deadletter.v1";
const event = z.object({ eventId: z.uuid(), schemaVersion: z.literal(1), type: z.literal("stage.requested"),
  stageId: z.uuid(), generation: z.number().int().positive(), occurredAt: z.iso.datetime() });
const kafka = new Kafka({ clientId: "7book", brokers: (process.env.KAFKA_BROKERS ?? "127.0.0.1:9092").split(",").map((s) => s.trim()),
  logLevel: logLevel.NOTHING, ssl: process.env.KAFKA_TLS === "1",
  retry: { retries: 5 }, ...(process.env.KAFKA_USERNAME && process.env.KAFKA_PASSWORD ? {
    sasl: { mechanism: "plain" as const, username: process.env.KAFKA_USERNAME, password: process.env.KAFKA_PASSWORD },
  } : {}) });
const replicationFactor = Number(process.env.KAFKA_REPLICATION_FACTOR ?? 1);

async function configure() {
  const admin = kafka.admin();
  await admin.connect();
  try {
    await admin.createTopics({ topics: [requestTopic, deadTopic].map((topic) => ({ topic, numPartitions: 6, replicationFactor,
      configEntries: [{ name: "retention.ms", value: topic === requestTopic ? "604800000" : "2592000000" }] })) });
  } finally { await admin.disconnect(); }
}

async function reconcile() {
  await pool.query(`UPDATE processing_task SET state=CASE WHEN kind IN ('story','suggest','orientation','compose_book') AND attempt>=max_attempts THEN 'failed' ELSE 'pending' END,
    error=CASE WHEN kind IN ('story','suggest','orientation','compose_book') AND attempt>=max_attempts THEN 'The work could not finish.' ELSE error END,
    lease_until=NULL,lease_token=NULL,dispatched_at=NULL,available_at=now()+
      CASE WHEN attempt>=max_attempts THEN least(21600,900*power(2,least(5,attempt-max_attempts))) * interval '1 second'
      ELSE interval '15 seconds' END
    WHERE kind IN ('complete','prepare','vision','embedding','story','suggest','orientation','resolve_places','context_import','compose_book') AND state='running'
      AND (lease_until IS NULL OR lease_until<=now())`);
  await pool.query(`UPDATE project p SET editorial_pending=false WHERE editorial_pending AND EXISTS(
    SELECT 1 FROM processing_task t WHERE t.kind='compose_book' AND t.state='failed' AND t.input_key=p.id::text AND t.payload->>'revision'=p.revision::text)`);
  await pool.query(`UPDATE processing_task SET state='pending',available_at=now(),dispatched_at=NULL
    WHERE state='blocked' AND available_at<=now()`);
  await pool.query(`UPDATE workflow_outbox o SET published_at=NULL
    FROM processing_task t WHERE t.id=o.stage AND o.generation=t.generation AND t.state='pending'
    AND t.accepted_generation IS DISTINCT FROM t.generation AND o.event_type='stage.requested'
    AND o.published_at<now()-interval '2 minutes'`);
}

export async function runTransport(signal: AbortSignal) {
  while (!signal.aborted) {
    const producer = kafka.producer({ createPartitioner: Partitioners.DefaultPartitioner, allowAutoTopicCreation: false });
    const consumer = kafka.consumer({ groupId: process.env.KAFKA_GROUP_ID ?? "7book-stage-acceptance-v1", allowAutoTopicCreation: false,
      retry: { restartOnFailure: async () => false } });
    const crash = new AbortController();
    const session = AbortSignal.any([signal, crash.signal]);
    consumer.on(consumer.events.CRASH, ({ payload }) => crash.abort(payload.error));
    try {
      await configure();
      await producer.connect();
      await consumer.connect();
      await consumer.subscribe({ topic: requestTopic, fromBeginning: true });
      await consumer.run({ eachMessage: async ({ message }) => {
        let parsed: unknown;
        try { parsed = JSON.parse(message.value?.toString() || "null"); } catch { return; }
        const data = event.safeParse(parsed);
        if (!data.success) return;
        await pool.query(`UPDATE processing_task t SET accepted_generation=$2
          WHERE t.id=$1 AND t.generation=$2 AND t.state='pending' AND t.accepted_generation IS DISTINCT FROM $2
          AND EXISTS(SELECT 1 FROM workflow_outbox o WHERE o.id=$3 AND o.stage=t.id AND o.generation=$2 AND o.event_type='stage.requested')`,
        [data.data.stageId, data.data.generation, data.data.eventId]);
      } });
      while (!session.aborted) {
        await reconcile();
        const { rows } = await pool.query<{ id: string; stage: string; generation: number; event_type: string; aggregate: string }>(`SELECT
          o.id,o.stage,o.generation,o.event_type,coalesce(t.payload->>'asset',t.payload->>'project',o.stage::text) AS aggregate
          FROM workflow_outbox o JOIN processing_task t ON t.id=o.stage
          WHERE o.published_at IS NULL AND o.available_at<=now()
          ORDER BY o.available_at,o.id LIMIT 100`);
        if (rows.length) {
          await producer.sendBatch({ acks: -1, topicMessages: [requestTopic, deadTopic].map((topic) => ({ topic,
            messages: rows.filter((row) => (row.event_type === "stage.requested") === (topic === requestTopic)).map((row) => ({
              key: row.aggregate, value: JSON.stringify({ eventId: row.id, schemaVersion: 1, type: row.event_type,
                stageId: row.stage, generation: row.generation, occurredAt: new Date().toISOString() }),
            })),
          })).filter((item) => item.messages.length) });
          await pool.query("UPDATE workflow_outbox SET published_at=now() WHERE id=ANY($1::uuid[])", [rows.map((row) => row.id)]);
        }
        await delay(800, undefined, { signal: session }).catch(() => {});
      }
      crash.signal.throwIfAborted();
    } catch (error) {
      if (!signal.aborted) console.warn("Kafka dispatch will reconnect", error instanceof Error ? error.name : "Error");
    } finally {
      await Promise.allSettled([consumer.disconnect(), producer.disconnect()]);
    }
    await delay(3000, undefined, { signal }).catch(() => {});
  }
}
