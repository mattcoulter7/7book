import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// This is a signed, short-lived capability for an already authorised preview.
// The digest itself binds the actor, project, revision, consent and actual scene.
// Use the same configured authentication secret on every web replica.
const secret = process.env.BETTER_AUTH_SECRET || randomBytes(32);
const minute = 60_000;
const lifetime = 10 * minute;
const pattern = /^(\d{13})\.([a-f0-9]{64})\.([a-f0-9]{64})$/u;
function signature(body: string) {
  return createHmac("sha256", secret).update("book-settings:" + body).digest("hex");
}
export function sealBookProposal(digest: string, now = Date.now()) {
  const expires = Math.floor(now / minute) * minute + lifetime;
  const body = expires + "." + digest;
  return body + "." + signature(body);
}
export function openBookProposal(token: string, now = Date.now()): string | null {
  const match = pattern.exec(token);
  if (!match) return null;
  const [, expires, digest, mac] = match;
  if (Number(expires) <= now || Number(expires) > now + lifetime) return null;
  return timingSafeEqual(Buffer.from(mac,"hex"),Buffer.from(signature(expires+"."+digest),"hex")) ? digest : null;
}
