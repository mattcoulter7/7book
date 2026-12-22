import assert from "node:assert/strict";
import type { Scene } from "@7book/book/types";
import { readMemory } from "@7book/domain/memories";

type MemoryDetail = NonNullable<Awaited<ReturnType<typeof readMemory>>>;
type EditTarget = { page: Scene["pages"][number]; frame: Scene["pages"][number]["frames"][number]; memory: MemoryDetail };

export function legalSwapAlternatives(memory: MemoryDetail, selected: string) {
  const used = new Set(memory.picks.map(({ asset }) => asset));
  const otherStacks = new Set(memory.photos.filter(photo => photo.id !== selected && used.has(photo.id)).map(photo => photo.stack));
  return memory.photos.filter(photo => !used.has(photo.id) && !photo.excluded && !otherStacks.has(photo.stack));
}

export async function chooseFrameEditTargets(owner: string, project: string, scene: Scene) {
  const memories = new Map<string, MemoryDetail>();
  let crop: EditTarget | undefined;
  let swap: EditTarget | undefined;
  const diagnostics: { page: number; visit: string; photos: number; picks: number; alternatives: number[] }[] = [];
  for (const page of scene.pages) {
    if (!page.memory || page.frames.length < 2) continue;
    let memory = memories.get(page.memory);
    if (!memory) {
      memory = (await readMemory(owner, project, page.memory))!;
      assert.ok(memory);
      memories.set(page.memory, memory);
    }
    const detail = memory;
    const alternatives = page.frames.slice(1).map(frame => legalSwapAlternatives(detail, frame.asset).length);
    diagnostics.push({ page: page.number, visit: memory.memory.title, photos: memory.photos.length,
      picks: memory.picks.length, alternatives });
    for (const [index, frame] of page.frames.slice(1).entries()) {
      const target = { page, frame, memory: detail };
      const cropped = page.frames.length >= 3 && (frame.crop.w < frame.width * .95 || frame.crop.h < frame.height * .95);
      if (cropped) crop ??= target;
      if (alternatives[index] && (!swap || swap.page.frames.length < 3 && page.frames.length >= 3)) swap = target;
      if (cropped && alternatives[index]) return { crop: target, swap: target };
    }
  }
  // A small visit may print every photo, so it can support crop and position
  // editing yet legitimately have no Swap. Keep both real multi-frame journeys.
  assert.ok(crop, `Expected a cropped non-first frame in a multi-photo visit: ${JSON.stringify(diagnostics)}`);
  assert.ok(swap, `Expected an unused eligible alternative for a non-first collage photo: ${JSON.stringify(diagnostics)}`);
  return { crop, swap };
}
