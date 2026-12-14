import assert from "node:assert/strict";
import { test } from "node:test";
import { ZodError } from "zod";
import { rankMemoryPhotos } from "./curation";

test("memory ballots compare numbered JPEGs and require exactly one entry per photo", async (t) => {
  const previousUrl = process.env.LITELLM_URL;
  const previousKey = process.env.LITELLM_KEY;
  const previousRoute = process.env.COMPARISON_ROUTE_VERSION;
  process.env.LITELLM_URL = "http://localhost:4000";
  process.env.LITELLM_KEY = "fixture";
  process.env.COMPARISON_ROUTE_VERSION = "gemini-3.1-flash-lite";
  t.after(() => {
    if (previousUrl === undefined) delete process.env.LITELLM_URL;
    else process.env.LITELLM_URL = previousUrl;
    if (previousKey === undefined) delete process.env.LITELLM_KEY;
    else process.env.LITELLM_KEY = previousKey;
    if (previousRoute === undefined) delete process.env.COMPARISON_ROUTE_VERSION;
    else process.env.COMPARISON_ROUTE_VERSION = previousRoute;
  });

  let order = [8, 4, 2, 1, 3, 6, 7, 5];
  const calls: { model: string; temperature?: number; reasoning_effort?: string; max_tokens?: number; max_completion_tokens?: number;
    store?: boolean; messages: { content: unknown[] }[] }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)));
    return Response.json({ choices: [{ message: { content: JSON.stringify({ order }) } }] });
  });
  const cards = ["YQ==", "Yg=="];
  assert.deepEqual(await rankMemoryPhotos(cards, 8, "spread"), [7, 3, 1, 0, 2, 5, 6, 4]);
  assert.equal(calls[0].model, "photo-comparison");
  assert.equal(calls[0].temperature, 1);
  assert.equal(calls[0].reasoning_effort, "medium");
  assert.equal(calls[0].max_tokens, 4096);
  const [prompt, ...images] = calls[0].messages[0].content;
  assert.match((prompt as { text: string }).text, /one coherent two-page memory spread/u);
  assert.deepEqual(images, cards.map((card) => ({ type: "image_url", image_url: { url: "data:image/jpeg;base64," + card, detail: "high" } })));

  for (const malformed of [[8, 4, 2, 1, 3, 6, 7, 7], [8, 4, 2, 1, 3, 6, 7, 9], [8, 4, 2, 1, 3, 6, 7]]) {
    order = malformed;
    await assert.rejects(rankMemoryPhotos(cards, 8, "comparison"), ZodError);
  }
  assert.equal(calls[1].reasoning_effort, "low");
  assert.equal(calls[1].max_tokens, 2048);
  delete process.env.COMPARISON_ROUTE_VERSION;
  order = [1, 2];
  assert.deepEqual(await rankMemoryPhotos(cards.slice(0, 1), 2, "comparison"), [0, 1]);
  assert.equal(calls[4].temperature, 0);
  assert.equal(calls[4].reasoning_effort, undefined);
  assert.equal(calls[4].max_tokens, 900);
  process.env.COMPARISON_ROUTE_VERSION = "gpt-6.2-sol";
  assert.deepEqual(await rankMemoryPhotos(cards.slice(0, 1), 2, "spread"), [0, 1]);
  assert.equal(calls[5].reasoning_effort, "medium");
  assert.equal(calls[5].max_completion_tokens, 4096);
  assert.equal(calls[5].store, false);
  assert.equal(calls[5].temperature, undefined);
  assert.equal(calls[5].max_tokens, undefined);
  await assert.rejects(rankMemoryPhotos(cards.slice(0, 1), 8, "comparison"), RangeError);
});
