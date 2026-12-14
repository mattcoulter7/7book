import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { ratePhoto, writeStory } from "@7book/ai/editorial";
import { rankMemoryPhotos } from "@7book/ai/curation";
import { structuredAI } from "@7book/ai/gateway";

async function main() {
  assert.equal(process.env.ASSESSMENT_ROUTE_VERSION, "gpt-6.2-sol");
  const routes = await fetch(new URL("/model/info", process.env.LITELLM_URL), {
    headers: { authorization: "Bearer " + process.env.LITELLM_KEY },
    signal: AbortSignal.timeout(10000),
  });
  assert.ok(routes.ok, "Could not verify the resolved proxy routes.");
  const { data: models } = await routes.json() as { data: { model_name: string; litellm_params: { model: string } }[] };
  for (const name of ["photo-assessment", "photo-comparison", "memory-story", "photo-context-suggestion"]) {
    assert.deepEqual(models.filter((model) => model.model_name === name).map((model) => model.litellm_params.model), ["azure/gpt-6.2-sol"]);
  }
  const photo = await readFile(process.argv[2] ?? ".local/wave31-fixtures/scene-1-thumb.jpg");
  const card = await readFile(process.argv[3] ?? ".local/7book-sol-fixture.jpg");
  const image = photo.toString("base64");
  const [rating, order, story, context] = await Promise.all([
    ratePhoto(photo),
    rankMemoryPhotos([card.toString("base64")], 2, "comparison"),
    writeStory({ project: "Coast walk", title: "Coast walk", existingStory: "", dates: null, location: null,
      personalContext: "We watched the hills from the shore.", photos: [{ observation: "Hills above a bay", sceneTags: ["coast"] }] }, undefined, image),
    structuredAI("photo-context-suggestion", z.strictObject({ evidence: z.enum(["venue-sign", "venue-scene", "contradiction", "unclear"]) }),
      "A calendar entry proposes a café. Check whether the picture itself shows evidence of that venue. Choose unclear if it does not show the venue.", [image], 0, undefined, { maxTokens: 128 }),
  ]);
  assert.ok("modelResponse" in rating.assessment);
  assert.match(rating.assessment.modelResponse, /^(photo-assessment|gpt-6\.2-sol.*)$/u);
  assert.ok(rating.assessment.score >= 0 && rating.assessment.score <= 100);
  assert.deepEqual(order.toSorted(), [0, 1]);
  assert.equal(story.description, "We watched the hills from the shore.");
  assert.ok("model" in context);
  assert.match(context.model, /^(photo-context-suggestion|gpt-6\.2-sol.*)$/u);
  assert.ok(["contradiction", "unclear"].includes(context.value.evidence));
  console.log("GPT-6.2 Sol served structured photo assessment, ranking, story and location review on synthetic inputs.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
