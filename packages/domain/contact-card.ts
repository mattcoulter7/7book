import { maxCurationFinalists, photosPerCurationCard } from "@7book/ai/curation";

async function requestContactCard(thumbnails: string[], signal?: AbortSignal, firstLabel?: number) {
  const timeout = AbortSignal.timeout(30_000);
  const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/contact-card", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ thumbnails, first_label: firstLabel }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok || response.headers.get("content-type") !== "image/jpeg") throw new Error("Could not render the selected photos");
  const jpeg = Buffer.from(await response.arrayBuffer());
  if (!jpeg.length || jpeg.length > 512_000) throw new Error("Contact card image size is invalid");
  return jpeg.toString("base64");
}

export async function renderContactCard(thumbnails: string[], signal: AbortSignal) {
  if (thumbnails.length) return requestContactCard(thumbnails, signal);
}

export async function renderCurationCards(thumbnails: string[], signal?: AbortSignal) {
  if (!thumbnails.length || thumbnails.length > maxCurationFinalists) throw new RangeError("Invalid contact sheet size");
  const cards = [requestContactCard(thumbnails.slice(0, photosPerCurationCard), signal, 1)];
  if (thumbnails.length > photosPerCurationCard) {
    cards.push(requestContactCard(thumbnails.slice(photosPerCurationCard), signal, photosPerCurationCard + 1));
  }
  return Promise.all(cards);
}
