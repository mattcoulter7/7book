import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { fontHashes } from "../packages/book/fonts";
import { layoutBook } from "../packages/book/layout";
import { printDocument } from "../packages/book/PrintDocument";
import type { AssetGeometry, Story } from "../packages/book/types";

async function proof() {
  const fixtures = resolve(process.argv[2] ?? ".local/fixtures");
  const output = resolve(process.argv[3] ?? ".local/proof");
  const includeApollo = process.argv[4] === "--apollo";
  const sizes = [[4032, 3024], [3024, 4032], [4032, 2268], [3200, 3200], [3600, 2700], [2600, 3900], [4032, 1320]];
  const photos: AssetGeometry[] = sizes.map(([width, height], index) => ({
    id: `scene-${index + 1}`, width, height, focalX: 0.5, focalY: 0.5, alt: "Synthetic landscape test image",
  }));
  if (includeApollo) {
    photos[0] = { id: "apollo", width: 4048, height: 3968, focalX: 0.47, focalY: 0.32,
      alt: "Astronaut Buzz Aldrin on the Moon. Photograph by Neil Armstrong, NASA." };
  }
  const base = {
    description: "We followed the coast above a quiet bay. The sun set on the way home.",
    location: "São Paulo", dates: "16 January 2025", coordinates: null,
  };
  const stories: Story[] = ["First light", "The headland", "Clifftop walk", "À l’heure dorée",
    "The long way down to the little beach at the far end", "Look back at the cliffs", "One last swim"].map((title, index) => ({
    ...base, id: `memory-${index}`, title, accent: index % 4, hero: photos[index % 2].id, photos: photos.slice(0, index + 1),
  }));
  stories[3].coordinates = { latitude: -37.814, longitude: 144.963 };
  stories[3].location = "Melbourne";
  stories[4].coordinates = { latitude: -37.868, longitude: 144.98 };
  stories[4].location = "St Kilda";
  stories[4].description = "We took the coast path back to the beach and sat on the warm rocks until the tide came in. Someone had packed a spare towel and biscuits. I can still hear the waves slipping between the stones. After the walk we stopped just long enough to look back at the cliffs.";
  if (includeApollo) {
    stories[0] = { ...stories[0], title: "Apollo 11", dates: "20 July 1969", location: "Sea of Tranquility",
      description: "Neil Armstrong photographed Buzz Aldrin during their first moonwalk. Photograph courtesy of NASA." };
  }
  const scene = layoutBook("Postcards from the coast", 1, stories, true, true, photos[includeApollo ? 0 : 1]);
  for (const story of stories) {
    const spread = scene.pages.filter((page) => page.memory === story.id);
    assert.deepEqual(spread.map((page) => page.side), ["left", "right"]);
    assert.deepEqual(spread.flatMap((page) => page.frames.map((frame) => frame.asset)).sort(),
      story.photos.map((photo) => photo.id).sort());
  }

  const sources = new Map(await Promise.all(photos.map(async ({ id }) => [
    id, `data:image/jpeg;base64,${(await readFile(resolve(fixtures, `${id}.jpg`))).toString("base64")}`,
  ] as const)));
  const html = printDocument(scene, (id) => {
    const image = sources.get(id);
    assert.ok(image, `Missing fixture ${id}`);
    return image;
  });
  await mkdir(output, { recursive: true });
  await writeFile(resolve(output, "preview.html"), html);
  await writeFile(resolve(output, "scene.json"), JSON.stringify({ scene, fontHashes }, null, 2));

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, offline: true });
    // Data URLs and inline fonts keep both outputs independent of the network.
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: "load", timeout: 120_000 });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: resolve(output, "preview.png"), fullPage: true });
    await page.pdf({ path: resolve(output, "book.pdf"), preferCSSPageSize: true, printBackground: true });
    console.log(JSON.stringify({ output, pages: scene.pages.length, chromium: browser.version(), fontHashes }, null, 2));
  } finally {
    await browser.close();
  }
}

proof().catch((error) => { console.error(error); process.exitCode = 1; });
