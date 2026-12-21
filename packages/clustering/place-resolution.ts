import { duplicate, type Candidate } from "@7book/selection";
import { distanceKm } from "./index";
import type { Place } from "./metadata";

export type ResolutionRule = "gps-sign" | "calendar-sign" | "variant" | "bracket" | "continuity" | "context-sign";
export type PlaceCandidate = {
  id: string; label: string; point: Place | null; source: string;
  signals: { kind: "pin" | "sign" | "calendar" | "personal" | "site" | "context-hint" | "context-presence"; origin: string }[];
  contradictions?: string[];
  contextOnly?: boolean;
  contextReferences?: string[];
  contextHints?: string[];
};
export type PlacePhoto = Candidate & {
  day: string | null; point: Place | null; sign: string | null; manual?: string | null;
  cleared?: boolean; candidates: PlaceCandidate[];
  anchorEligible?: boolean;
  contextStops?: string[];
  device?: string|null;
  // A clock is reliable only within its known local day/device or with a real instant.
  clock?: string | null;
};
export type Resolution = { outcome: "manual" | "automatic" | "ambiguous" | "unknown" | "waiting";
  place: string | null; rule?: ResolutionRule; evidence: string[]; candidates: string[]; reason: string };

const minutes = 60_000;
export const normalizedVenue = (name: string) => name.normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function matchingSign(sign: string | null, name: string) {
  const label = normalizedVenue(name);
  return Boolean(sign && label.length >= 4 && label === normalizedVenue(sign));
}

function independentRule(candidate: PlaceCandidate): ResolutionRule | undefined {
  if (candidate.contradictions?.length) return;
  const sign = candidate.signals.find((item) => item.kind === "sign");
  if (!sign) return;
  if (candidate.contextOnly) return candidate.signals.some((item) => item.kind === "context-presence") ? "context-sign" : undefined;
  if (candidate.signals.some((item) => (item.kind === "pin" || item.kind === "site") && item.origin !== sign.origin)) return "gps-sign";
  if (candidate.signals.some((item) => item.kind === "calendar" && item.origin !== sign.origin)) return "calendar-sign";
  if (candidate.signals.some((item) => item.kind === "context-presence")) return "context-sign";
}

function disqualifies(photo: PlacePhoto, place: PlaceCandidate) {
  if (photo.point && place.point && distanceKm(photo.point, place.point) > .075) return true;
  if (photo.sign && !matchingSign(photo.sign, place.label)) return true;
  return photo.candidates.some((candidate) => candidate.id === place.id && candidate.contradictions?.length);
}
function compatibleClock(a: PlacePhoto, b: PlacePhoto, maxGap: number) {
  return a.day && a.day === b.day && a.clock && a.clock === b.clock &&
    a.at != null && b.at != null && Math.abs(a.at - b.at) <= maxGap;
}

export function resolvePlacePhotos(photos: PlacePhoto[], enabled: ReadonlySet<ResolutionRule>, different = new Set<string>()) {
  const sorted = [...photos].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.id.localeCompare(b.id));
  const decisions = new Map<string, Resolution>();
  const anchors: { photo: PlacePhoto; candidate: PlaceCandidate; contextual?:boolean }[] = [];
  for (const photo of sorted) {
    const plausible = photo.candidates.filter((candidate) => !candidate.contradictions?.length);
    const ranked = [...new Set([...plausible].sort((a, b) =>
      Number(Boolean(independentRule(b))) - Number(Boolean(independentRule(a))) ||
      new Set(b.signals.map(({ origin }) => origin)).size - new Set(a.signals.map(({ origin }) => origin)).size ||
      a.id.localeCompare(b.id)).map(({ id }) => id))];
    const independent = plausible.filter((candidate) => independentRule(candidate));
    if (photo.manual || photo.cleared) {
      decisions.set(photo.id, { outcome: "manual", place: photo.manual ?? null, evidence: [], candidates: ranked, reason: "Explicit choice" });
      const candidate = plausible.find(({ id }) => id === photo.manual);
      if (candidate && photo.anchorEligible !== false) anchors.push({ photo, candidate });
      continue;
    }
    // A competing supported venue is a hard ambiguity even if only one rule is enabled.
    if (independent.length === 1) {
      const candidate = independent[0];
      const rule = independentRule(candidate)!;
      if (enabled.has(rule)) {
        decisions.set(photo.id, { outcome: "automatic", place: candidate.id, rule,
          evidence: [...new Set([...candidate.signals.map(({ origin }) => origin), ...(rule === "context-sign" ? candidate.contextReferences ?? [] : [])])], candidates: ranked, reason: "Independent place evidence agrees" });
        anchors.push({ photo, candidate, contextual:rule==="context-sign" });
        continue;
      }
    }
    decisions.set(photo.id, { outcome: ranked.length ? "ambiguous" : "unknown", place: null, evidence: [], candidates: ranked,
      reason: ranked.length > 1 ? "Several places could match these photos." : ranked.length ? "A possible place needs your confirmation." : "No supported venue" });
  }
  // Propagated decisions never enter this independent anchor pool.
  for (const photo of sorted) {
    const current = decisions.get(photo.id)!;
    if (current.outcome !== "unknown" && current.outcome !== "ambiguous") continue;
    if (photo.candidates.filter((candidate) => independentRule(candidate)).length > 1) continue;
    const allowed = anchors.filter(({ photo: anchor, candidate }) =>
      !different.has([photo.id, anchor.id].sort().join(":")) && !disqualifies(photo, candidate));
    // Context-derived anchors must stay within a qualified stop and camera.
    // Same-capture variants or distinctive near-duplicates supply independent
    // individual evidence; generic nearby frames remain unresolved.
    if(enabled.has("context-sign")&&photo.device&&photo.contextStops?.length){
      const compatible=allowed.filter(({photo:anchor,candidate,contextual})=>contextual&&anchor.device===photo.device&&
        photo.contextStops!.some((stop)=>anchor.contextStops?.includes(stop))&&compatibleClock(photo,anchor,2*minutes)&&
        photo.candidates.some((c)=>c.id===candidate.id&&!c.contradictions?.length)&&
        (photo.variantKeys?.some((key)=>anchor.variantKeys?.includes(key))||Boolean(photo.hash&&photo.vector&&anchor.hash&&anchor.vector&&duplicate(photo,anchor))));
      const places=new Set(compatible.map(({candidate})=>candidate.id));
      if(places.size===1&&!anchors.some(({photo:anchor,candidate})=>compatibleClock(photo,anchor,2*minutes)&&!places.has(candidate.id))){
        decisions.set(photo.id,{outcome:"automatic",place:compatible[0].candidate.id,rule:"context-sign",
          evidence:[...new Set(compatible.flatMap(({photo:anchor,candidate})=>[anchor.id,...(candidate.contextReferences??[])]))],
          candidates:[...places],reason:"Matching capture at an independently identified stop"});
        continue;
      }
    }
    const ordinary = allowed.filter(({contextual})=>!contextual);
    const variants = ordinary.filter(({ photo: anchor }) => photo.day && photo.day === anchor.day &&
      photo.variantKeys?.some((key) => anchor.variantKeys?.includes(key)) &&
      (photo.at == null || anchor.at == null || compatibleClock(photo, anchor, 2 * minutes)));
    const variantPlaces = new Set(variants.map(({ candidate }) => candidate.id));
    if (enabled.has("variant") && variantPlaces.size === 1) {
      decisions.set(photo.id, { outcome: "automatic", place: variants[0].candidate.id, rule: "variant",
        evidence: variants.map(({ photo }) => photo.id).sort(), candidates: [...variantPlaces], reason: "Verified same-capture variant" });
      continue;
    }
    if (enabled.has("continuity") && photo.hash && photo.vector) {
      const close = ordinary.filter(({ photo: anchor }) => compatibleClock(photo, anchor, 2 * minutes) && anchor.hash && anchor.vector &&
        !photo.variantKeys?.some((key) => anchor.variantKeys?.includes(key)) && duplicate(photo, anchor));
      const places = new Set(close.map(({ candidate }) => candidate.id));
      if (places.size === 1 && !anchors.some(({ photo: anchor, candidate,contextual }) => !contextual&&compatibleClock(photo, anchor, 2 * minutes) && !places.has(candidate.id))) {
        decisions.set(photo.id, { outcome: "automatic", place: close[0].candidate.id, rule: "continuity", evidence: close.map(({ photo }) => photo.id).sort(),
          candidates: [...places], reason: "Distinctive nearby capture matches an independent reference" });
        continue;
      }
    }
    if (!enabled.has("bracket") || photo.at == null) continue;
    const local = ordinary.filter(({ photo: anchor }) => compatibleClock(photo, anchor, 20 * minutes));
    const before = local.filter(({ photo: anchor }) => anchor.at! < photo.at!).at(-1);
    const after = local.find(({ photo: anchor }) => anchor.at! > photo.at!);
    if (!before || !after || before.candidate.id !== after.candidate.id ||
      after.photo.at! - before.photo.at! > 30 * minutes) continue;
    // A conflicting intervening anchor breaks continuity.
    if (anchors.some(({ photo: anchor, candidate,contextual }) => !contextual&&anchor.at != null && anchor.at > before.photo.at! && anchor.at < after.photo.at! &&
      anchor.day === photo.day && candidate.id !== before.candidate.id)) continue;
    if (!duplicate(photo, before.photo) && !duplicate(photo, after.photo)) continue;
    decisions.set(photo.id, { outcome: "automatic", place: before.candidate.id, rule: "bracket",
      evidence: [before.photo.id, after.photo.id], candidates: [before.candidate.id], reason: "Two independent anchors and a matching capture" });
  }
  return decisions;
}
