import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { CreateBucketCommand, ListObjectsV2Command, PutBucketVersioningCommand, S3Client } from "@aws-sdk/client-s3";
import { checkpointObject, fileResponse, headBlob, immutableOriginal, purgePrivateObject, readBlob, restoreCheckpointObject } from "../packages/storage";

async function run() {
  const fixture = ".local/fixtures/rotated-complete.heic";
  const owner = randomUUID();
  const data = await readFile(fixture);
  const sum = createHash("sha256").update(data).digest("hex");
  const bucket = process.env.BLOB_BUCKET ?? "7book";
  const endpoint = process.env.BLOB_ENDPOINT;
  const client = endpoint && process.env.BLOB_BACKEND === "s3"
    ? new S3Client({ endpoint, region: "us-east-1", forcePathStyle: true }) : null;
  if (client) {
    await client.send(new CreateBucketCommand({ Bucket: bucket })).catch((error) => {
      if (error.name !== "BucketAlreadyOwnedByYou") throw error;
    });
    await client.send(new PutBucketVersioningCommand({ Bucket: bucket, VersioningConfiguration: { Status: "Enabled" } }));
  }
  const originals = await Promise.all(Array.from({ length: 5 }, () => immutableOriginal(owner, fixture)));
  assert.equal(new Set(originals.map((item) => item.key)).size, 1);
  const { key, sha } = originals[0];
  assert.equal(sha, sum);
  assert.equal((await headBlob(key))?.bytes, data.length);
  assert.deepEqual(await buffer(await readBlob(key)), data);
  const response = await fileResponse(key, "image/heif", undefined, false, new Request("http://localhost", { headers: { range: "bytes=11-25" } }));
  assert.equal(response.status, 206);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), data.subarray(11, 26));
  if (client) {
    const objects = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: `originals/${owner}/` }));
    assert.equal(objects.KeyCount, 1);
    const scratch = await mkdtemp(join(tmpdir(), "7book-object-fixture-"));
    try {
      const path = join(scratch, "object");
      const saved = await checkpointObject(key, path);
      assert.ok(saved.version);
      assert.equal(saved.sha256, sum);
      const restored = `checkpoint-fixture/${owner}/photo`;
      await restoreCheckpointObject(restored, path, saved);
      await restoreCheckpointObject(restored, path, saved);
      assert.deepEqual(await buffer(await readBlob(restored)), data);
      await purgePrivateObject(restored);
      assert.equal(await headBlob(restored), null);
      assert.equal((await headBlob(key))?.bytes, data.length);
    } finally { await rm(scratch, { force: true, recursive: true }); }
    console.log("Versioned S3 checkpoint and idempotent restore passed");
  }
  if (process.env.S3_IMAGE_TEST_URL) {
    const prefix = `derivatives/${owner}/fixture`;
    const result = await fetch(process.env.S3_IMAGE_TEST_URL + "/process", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ original: key, prefix, operation: "prepare" }) });
    assert.ok(result.ok, await result.text());
    assert.ok((await headBlob(prefix + "/thumb.jpg"))?.bytes);
    console.log("The image service read the S3 original and published private derivatives");
  }
  console.log(`${client ? "S3" : "Local"} streaming, ranges, ownership key and five concurrent finalizations passed`);
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
