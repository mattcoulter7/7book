import assert from "node:assert/strict";
import { cpus, totalmem } from "node:os";
import { writeFile } from "node:fs/promises";
import { enumerateVisitLayouts, type VisitLayoutCache } from "@7book/book/layout";
import { bookFormats } from "@7book/book/formats";
import type { Page, Story } from "@7book/book/types";
import { composeBook, pruneVisitLayouts, type EditorialVisitMenu, type EditorialCandidate, type EditorialLayoutOption } from "@7book/selection/editorial";

const dimensions = bookFormats["28x21"];
function template(maximum: number) {
  const assets = Array.from({ length: maximum }, (_, index) => ({ id: `photo-${index}`, width: index % 3 ? 4000 : 3000,
    height: index % 3 ? 3000 : 4000, focalX: .5, focalY: .5, alt: "Synthetic photo", score: 85 }));
  const story: Story = { id: "visit", title: "Synthetic visit", description: "", location: "Synthetic place", dates: "2025-02-01", accent: 0,
    hero: assets[0].id, photos: assets, coordinates: null, photoFit: "fill", pageLayout: "auto" };
  const options: Record<Page["side"], EditorialLayoutOption[]> = { left: [], right: [] };
  const cache: VisitLayoutCache = new Map();
  for (let count = 1; count <= maximum; count++) for (const side of ["left", "right"] as const) {
    const selected = assets.slice(0, count);
    for (const [index, layout] of enumerateVisitLayouts({ ...story, photos: selected }, dimensions, side, undefined, cache).entries()) {
      options[side].push({ ...layout, id: `${count}:${index}`, picks: selected.map(asset => ({ asset: asset.id, pinned: false })),
        hero: assets[0].id, current: count === maximum && index === 0 });
    }
  }
  return options;
}

function instantiate(templates: Record<Page["side"], EditorialLayoutOption[]>, count: number, candidateCount: number) {
  return Array.from({ length: count }, (_, index): EditorialVisitMenu => {
    const id = `visit-${index}`;
    const asset = (key: string) => `${id}/${key}`;
    const candidates: EditorialCandidate[] = Array.from({ length: candidateCount }, (_, photo) => ({ id: asset(`photo-${photo}`),
      quality: .75 + (photo % 4) * .04, type: ["portrait", "wide", "detail"][photo % 3], tags: [`venue-${index % 12}`],
      people: [`person-${photo % 5}`], vector: Array.from({ length: 64 }, (_, dimension) => Math.sin((photo + 1) * (dimension + 1)) / Math.sqrt(32)) }));
    const options = Object.fromEntries((["left", "right"] as const).map(side => [side,
      templates[side].map(option => ({ ...option, id: `${id}/${option.id}`, hero: option.hero ? asset(option.hero) : null,
        picks: option.picks.map(pick => ({ ...pick, asset: asset(pick.asset) })),
        pages: option.pages.map(page => ({ ...page, memory: id, frames: page.frames.map(frame => ({ ...frame, asset: asset(frame.asset) })) })),
        recipe: { ...option.recipe, photos: option.recipe.photos.map(asset), parts: option.recipe.parts.map(part => ({ ...part, assets: part.assets.map(asset) })) },
      }))])) as Record<Page["side"], EditorialLayoutOption[]>;
    return pruneVisitLayouts({ id, candidates, current: options.left.find(option => option.current)!.picks, options, complete: false });
  });
}

function measure(visits: EditorialVisitMenu[], repetitions: number) {
  let peak = process.memoryUsage().rss;
  const durations: number[] = [];
  for (let index = 0; index <= repetitions; index++) {
    const started = performance.now();
    const result = composeBook({ visits, sections: { prefix: 4, closing: true, cover: true } });
    durations.push(performance.now() - started);
    peak = Math.max(peak, process.memoryUsage().rss);
    assert.ok(result.compact && result.recommended && result.detailed);
    assert.equal(result.recommended.choices.length, visits.length);
    assert.ok(result.compact.inside <= result.recommended.inside && result.recommended.inside <= result.detailed.inside);
    for (const count of result.reachability.inside) assert.ok(result.reachability.witness(count));
  }
  const cold = durations.shift()!;
  const sorted = [...durations].sort((a, b) => a - b);
  return { visits: visits.length, assets: visits.reduce((sum, visit) => sum + visit.candidates.length, 0),
    layoutOptions: visits.reduce((sum, visit) => sum + visit.options.left.length + visit.options.right.length, 0),
    firstMs: Math.round(cold * 10) / 10, iterationsMs: durations.map(value => Math.round(value * 10) / 10),
    p95Ms: Math.round(sorted[Math.ceil(repetitions * .95) - 1] * 10) / 10, peakRssMiB: Math.round(peak / 1024 / 1024) };
}

async function main() {
  const geometryStart = performance.now();
  const full = template(7), compact = template(3);
  const geometryMs = performance.now() - geometryStart;
  const hundredStart = performance.now();
  const hundredMenus = instantiate(full, 100, 10);
  const hundredPruneMs = performance.now() - hundredStart;
  const hundred = measure(hundredMenus, 5);
  const thousandStart = performance.now();
  const thousandMenus = instantiate(compact, 1000, 6);
  const thousandPruneMs = performance.now() - thousandStart;
  const thousand = measure(thousandMenus, 1);
  const result = { policy: 1, hardware: { cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryMiB: Math.round(totalmem() / 1024 / 1024) },
    geometryTemplateMs: Math.round(geometryMs * 10) / 10,
    hundred: { ...hundred, rawLayoutOptions: 100 * (full.left.length + full.right.length), instantiateAndPruneMs: Math.round(hundredPruneMs * 10) / 10 },
    thousand: { ...thousand, rawLayoutOptions: 1000 * (compact.left.length + compact.right.length), instantiateAndPruneMs: Math.round(thousandPruneMs * 10) / 10 },
    scope: "Synthetic cached real recipe geometry; solver only. No provider, domain DB, cold worker, UI or queue timing." };
  console.log(JSON.stringify(result, null, 2));
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(result, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
