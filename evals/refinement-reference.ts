import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

export const referenceHash = "edcf3c5d6c284537fa490d083c8bb1cca3025659b0f73d33f4bbb036b56e2696";
export type ReferencePhoto = { name: string; large: string; width: number; height: number };
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Read the actual tracked, offline visual fixture in a browser. Callers use
 * only its image bytes and names as isolated comparison input. */
export async function readRefinementReference() {
  const reference = resolve("7book-v2.2-walkthrough.html");
  const bytes = await readFile(reference);
  const checkoutHash = hash(bytes);
  // A Windows checkout can contain CRLF. Verify the canonical tracked bytes
  // without rewriting the reference or any embedded photograph.
  assert.equal(hash(Buffer.from(bytes.toString("utf8").replaceAll("\r\n", "\n"), "utf8")), referenceHash, "The designated visual reference must retain its exact identity");
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route("**/*", route => {
      const protocol = new URL(route.request().url()).protocol;
      return protocol === "http:" || protocol === "https:" ? route.abort() : route.continue();
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(reference).href);
    await page.waitForFunction("typeof samples !== 'undefined' && samples.length === 9 && typeof city !== 'undefined' && city.length === 9");
    const photos = await page.evaluate<ReferencePhoto[]>("[...samples,...city].map(({name,large,full})=>({name,large,width:full.width,height:full.height}))");
    assert.equal(photos.length, 18);
    assert.equal(photos[0].name, "Striped beach huts");
    assert.equal(photos[3].name, "Bicycle by the huts");
    assert.equal(photos[15].name, "City tram");
    return { photos, checkoutHash };
  } finally { await browser.close(); }
}

export function referencePhotoBytes(photo: ReferencePhoto) {
  assert.ok(photo.large.startsWith("data:image/jpeg;base64,"), `Reference ${photo.name} must contain an embedded JPEG`);
  const bytes = Buffer.from(photo.large.split(",")[1], "base64");
  assert.equal(bytes.subarray(0, 2).toString("hex"), "ffd8");
  return bytes;
}

/** Explicit synthetic capture facts based on the reference's place and day. */
export function referenceCaptureFacts(index: number) {
  const place = index < 5 || index === 8 ? "Brighton Beach" : index === 5 ? "The Jetty" : index < 8 ? "Garden Café" : index < 12 ? "Queen Victoria Market" : index < 15 ? "Fitzroy Gardens" : "Swanston Street";
  const day = index < 6 ? "2026-02-14" : index < 9 ? "2026-02-15" : index < 15 ? "2026-10-03" : "2026-10-04";
  const time = index < 5 ? `10:${String(index * 8).padStart(2, "0")}:00` : index === 5 ? "18:30:00" : index === 6 ? "09:30:00" : index === 7 ? "09:42:00" : index === 8 ? "18:45:00" : index < 12 ? `09:${String((index - 9) * 12).padStart(2, "0")}:00` : index < 15 ? `14:${String((index - 12) * 12).padStart(2, "0")}:00` : `11:${String((index - 15) * 12).padStart(2, "0")}:00`;
  return { place, day, time, offset: day === "2026-10-03" ? "+10:00" : "+11:00" };
}
