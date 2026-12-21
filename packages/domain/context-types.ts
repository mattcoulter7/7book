import { createHash } from "node:crypto";
import type { ContextProduct } from "@7book/contracts/takeout";
import type { Place } from "@7book/clustering/metadata";

export const contextParserVersion = 1;
export const contextPolicyVersion = "takeout-context-1";
export const contextEnabled = () => process.env.SEVEN_V21_CONTEXT === "1";
export const contextAutomatic = () => contextEnabled() && process.env.SEVEN_V21_CONTEXT_AUTOMATIC === "1";
export const calendarFileOnly = () => process.env.SEVEN_V21_CALENDAR_FILE_ONLY === "1";
export const contextHash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export type ContextKind = "stop" | "sample" | "movement" | "plan" | "reservation" | "saved" | "site" | "alias" | "direction";
export type ContextObservation = {
  recordKey: string; kind: ContextKind; start: string | null; end: string | null;
  precision: "instant" | "interval" | "floating" | "date" | "untimed";
  point: Place | null; radius: number | null; name: string | null; address: string | null;
  device: string | null; status: "active" | "cancelled"; origin: string;
  details: Record<string, unknown>;
};
export type ParsedContext = { product: ContextProduct; format: string; observations: ContextObservation[]; skipped: number };

export function textFragment(value: unknown, limit = 160) {
  if (typeof value !== "string") return null;
  const trimmed = value.normalize("NFC").replace(/\s+/gu, " ").trim();
  return !trimmed || trimmed.length > limit || /^[=+@]/u.test(trimmed) || /[\p{Cc}<>]/u.test(trimmed) ? null : trimmed;
}

export function instant(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/u.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && time > -2208988800000 && time < 7258118400000 ? new Date(time).toISOString() : null;
}

export function observation(kind: ContextKind, key: unknown, fields: Partial<Omit<ContextObservation, "kind" | "recordKey" | "origin">> = {}, origin: unknown = key): ContextObservation {
  return { recordKey: contextHash(key), kind, start: null, end: null, precision: "untimed", point: null, radius: null,
    name: null, address: null, device: null, status: "active", details: {}, ...fields, origin: contextHash(origin) };
}
