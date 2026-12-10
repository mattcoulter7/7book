import { resolve } from "node:path";
import { lock, OllamaVision } from "../packages/ai";

async function evaluate() {
  const provider = new OllamaVision();
  await provider.verifyModel();
  const inputs = process.argv.slice(2);
  const photos = inputs.length ? inputs : [1, 2, 5].map((index) => `.local/fixtures/processed/scene-${index}/analysis.jpg`);
  console.log(JSON.stringify({ model: lock.vision.tag, digest: lock.vision.digest }));
  let failures = 0;
  for (const input of photos) {
    const started = performance.now();
    try {
      const { elapsedMs, assessment } = await provider.assess(resolve(input));
      console.log(JSON.stringify({ input, elapsedMs, schemaVersion: assessment.schemaVersion, valid: true }));
    } catch (error) {
      failures++;
      console.error(JSON.stringify({ input, elapsedMs: Math.round(performance.now() - started), valid: false,
        error: error instanceof Error ? error.message : String(error) }));
    }
  }
  console.log(JSON.stringify({ evaluated: photos.length, valid: photos.length - failures, failures }));
  if (failures) process.exitCode = 1;
}

evaluate().catch((error) => { console.error(error); process.exitCode = 1; });
