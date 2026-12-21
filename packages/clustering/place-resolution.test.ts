import assert from "node:assert/strict";
import test from "node:test";
import { resolvePlacePhotos, type PlacePhoto, type PlaceCandidate, type ResolutionRule } from "./place-resolution";

const enabled = new Set<ResolutionRule>(["gps-sign", "context-sign", "variant", "bracket"]);
const day = "2025-02-01";
const candidate = (id: string, signals: PlaceCandidate["signals"] = []): PlaceCandidate => ({ id, label: id, point: null, source: "fixture", signals });
const photo = (id: string, input: Partial<PlacePhoto> = {}): PlacePhoto => ({ id, day, point: null, sign: null, clock: "device", candidates: [], ...input });

test("a weak or duplicated clue never creates an automatic decision; competing branches abstain", () => {
  const sign = { kind: "sign" as const, origin: "photo" };
  const pin = { kind: "pin" as const, origin: "gps" };
  const same = { kind: "pin" as const, origin: "photo" };
  const rows = [
    photo("weak", { candidates: [candidate("Museum", [sign, same])] }),
    photo("strong", { candidates: [candidate("Museum", [sign, pin])] }),
    photo("branches", { candidates: [candidate("Museum A", [sign, pin]), candidate("Museum B", [sign, pin])] }),
    photo("clear", { cleared: true, candidates: [candidate("Museum", [sign, pin])] }),
  ];
  const result = resolvePlacePhotos(rows, enabled);
  assert.equal(result.get("weak")?.outcome, "ambiguous");
  assert.equal(result.get("strong")?.rule, "gps-sign");
  assert.equal(result.get("branches")?.place, null);
  assert.equal(result.get("clear")?.outcome, "manual");
  assert.deepEqual([...resolvePlacePhotos(rows.reverse(), enabled)], [...result]);
});

test("same-capture variant follows an independent anchor, propagation cannot chain or cross a date", () => {
  const rows = [
    photo("anchor", { manual: "Museum", candidates: [candidate("Museum")], variantKeys: ["original"] }),
    photo("variant", { variantKeys: ["original", "other"] }),
    photo("chain", { variantKeys: ["other"] }),
    photo("tomorrow", { day: "2025-02-02", variantKeys: ["original"] }),
    photo("different-sign", { variantKeys: ["original"], sign: "Library" }),
  ];
  const result = resolvePlacePhotos(rows, enabled);
  assert.equal(result.get("variant")?.place, "Museum");
  for (const id of ["chain", "tomorrow", "different-sign"]) assert.equal(result.get(id)?.place, null);
});

test("imported schedules require qualified presence and independent premises evidence", () => {
  const schedule = { kind: "context-hint" as const, origin: "event" };
  const sign = { kind: "sign" as const, origin: "photo" };
  const presence = { kind: "context-presence" as const, origin: "qualified-timeline-stop" };
  const result = (signals: PlaceCandidate["signals"]) => resolvePlacePhotos([photo("p", { candidates: [candidate("Caf?", signals)] })], enabled).get("p");
  assert.equal(result([schedule])?.place, null);
  assert.equal(result([schedule, sign])?.place, null);
  assert.equal(result([schedule, presence])?.place, null);
  assert.equal(result([schedule, presence, sign])?.rule, "context-sign");
});

test("a bounded visual continuation needs a trusted independent anchor and respects a different-shot choice", () => {
  const rules = new Set<ResolutionRule>([...enabled, "continuity"]);
  const visual = { hash: "0000000000000001", vector: [1, 0] };
  const rows = [
    photo("anchor", { ...visual, manual: "Museum", at: 0, candidates: [candidate("Museum")] }),
    photo("near", { ...visual, at: 60_000 }),
    photo("far", { ...visual, at: 180_000 }),
    photo("copy", { ...visual, manual: "Café", at: 2_000_000, anchorEligible: false, candidates: [candidate("Café")] }),
    photo("near-copy", { ...visual, at: 2_060_000 }),
  ];
  assert.equal(resolvePlacePhotos(rows, rules).get("near")?.rule, "continuity");
  assert.equal(resolvePlacePhotos(rows, enabled).get("near")?.place, null);
  assert.equal(resolvePlacePhotos(rows, rules).get("far")?.place, null);
  assert.equal(resolvePlacePhotos(rows, rules).get("near-copy")?.place, null);
  assert.equal(resolvePlacePhotos(rows, rules, new Set(["anchor:near"])).get("near")?.place, null);
  assert.equal(resolvePlacePhotos([...rows, photo("other", { manual: "Café", at: 90_000, candidates: [candidate("Café")] })], rules).get("near")?.place, null);
});
