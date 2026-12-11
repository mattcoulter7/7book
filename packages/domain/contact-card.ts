export async function renderContactCard(thumbnails: string[], signal: AbortSignal) {
  if (!thumbnails.length) return undefined;
  const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/contact-card", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ thumbnails }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  if (!response.ok || response.headers.get("content-type") !== "image/jpeg") throw new Error("Could not render the selected photos");
  const jpeg = Buffer.from(await response.arrayBuffer());
  if (!jpeg.length || jpeg.length > 512_000) throw new Error("Contact card image size is invalid");
  return jpeg.toString("base64");
}
