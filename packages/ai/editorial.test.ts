import assert from "node:assert/strict";
import { test } from "node:test";
import { editorialSchema, editorialScore, groundStory, storyDraftSchema } from "./editorial";

test("editorial scores use the versioned weighted rubric and strict model fields", () => {
  const assessment = {
    dimensions: { impact: 10, composition: 9, lightColour: 8, moment: 7, technical: 6, distinctiveness: 4 },
    positive: "Color and framing lead the eye.", limitation: null, sceneTags: ["coast"],
    shotType: "wide", uncertainty: "medium", technicalFlags: [], observation: "Waves break below a headland.",
  };
  const parsed = editorialSchema.parse(assessment);
  assert.equal(editorialScore(parsed.dimensions), 79);
  assert.equal(editorialSchema.safeParse({ ...assessment, score: 99 }).success, false);
  assert.equal(editorialSchema.safeParse({ ...assessment, dimensions: { ...assessment.dimensions, impact: 11 } }).success, false);
  assert.equal(storyDraftSchema.safeParse({ title: "At the beach", description: "I watched the waves.", location: "Sydney" }).success, false);
});

test("a locally drafted story drops unsupported details and uses observations only without personal context", () => {
  const input = { project: "Coast days", title: "At the lookout", dates: null, location: null,
    existingStory: "We followed the coast.", personalContext: "We took chips to the lookout. The wind made the chips cold and we laughed.",
    photos: [{ observation: "A rocky lookout above the waves.", sceneTags: ["coast"] }] };
  const bad = { title: "Alone at sunset", description: "We took chips to the lookout. No one else was there. Just us and the fading light." };
  const grounded = groundStory(bad, input);
  assert.equal(grounded.title, "At the lookout");
  assert.match(grounded.description, /the chips cold/u);
  assert.doesNotMatch(grounded.description, /No one|fading light|rocky/u);
  assert.equal(groundStory(bad, { ...input, existingStory: "", personalContext: "" }).description, "A rocky lookout above the waves.");
});
