import assert from "node:assert/strict";
import { test } from "node:test";
import { renderContactCard, renderCurationCards } from "./contact-card";

test("curation sheets keep continuous photo IDs and story cards have no labels", async (t) => {
  const requests: { thumbnails: string[]; first_label?: number }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.match(url, /\/contact-card$/u);
    const request = JSON.parse(String(init.body));
    requests.push(request);
    return new Response(String(request.first_label ?? "story"), { headers: { "content-type": "image/jpeg" } });
  });
  const thumbnails = Array.from({ length: 9 }, (_, index) => `thumb_${index + 1}`);
  const cards = await renderCurationCards(thumbnails);
  assert.deepEqual(cards.map((card) => Buffer.from(card, "base64").toString()), ["1", "8"]);
  assert.deepEqual(requests, [
    { thumbnails: thumbnails.slice(0, 7), first_label: 1 },
    { thumbnails: thumbnails.slice(7), first_label: 8 },
  ]);
  assert.equal(await renderContactCard([], new AbortController().signal), undefined);
  await renderContactCard(thumbnails.slice(0, 3), new AbortController().signal);
  assert.deepEqual(requests[2], { thumbnails: thumbnails.slice(0, 3) });
  await assert.rejects(renderCurationCards([...thumbnails, ...thumbnails]), RangeError);
  assert.equal(requests.length, 3);
});
