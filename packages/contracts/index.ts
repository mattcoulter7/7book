import { z } from "zod";
import { savedPlace } from "./saved-place";

export class BookError extends Error {
  constructor(public code: string, message: string, public status = 400, public details?: unknown) {
    super(message);
  }
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const bounded = (limit: number) => z.string().max(limit * 16).trim().refine(
  (value) => Array.from(segmenter.segment(value)).length <= limit,
  "Use " + limit + " characters or fewer."
);
export const id = z.uuid();
export const ids = z.array(id).min(1).max(500);
export const revision = z.number().int().positive();
export const timezone = z.string().max(100).transform((value, ctx) => {
  try {
    if (!value.includes("/") && value.toUpperCase() !== "UTC") throw new RangeError();
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    ctx.addIssue({ code: "custom", message: "Choose a valid IANA timezone." });
    return z.NEVER;
  }
});
export const bookTitle = bounded(100).refine(Boolean, "Choose a book title.").refine((value) => Array.from(value).length <= 200, "Choose a shorter book title.");
export const projectInput = z.object({ title: bookTitle, requestKey: id.optional() });
export const profileInput = z.object({ displayName: bounded(80).refine(Boolean) });
export const memoryInput = z.object({
  revision,
  title: bounded(70).optional(),
  description: bounded(600).optional(),
  location: bounded(100).optional(),
  googlePlaceId: z.string().min(1).max(512).nullable().optional(),
  canonicalPlaceId: id.optional(),
  placeDetails: savedPlace.optional(),
  locationConfirmed: z.boolean().optional(),
  applyPlaceToPhotos: z.boolean().optional(),
  coordinates: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).nullable().optional(),
  startDate: z.iso.date().nullable().optional(),
  endDate: z.iso.date().nullable().optional(),
  included: z.boolean().optional(),
  position: z.number().int().min(1).max(100_000).optional(),
});
export const selectionInput = z.object({
  revision,
  picks: z.array(z.object({ asset: id, pinned: z.boolean().default(false) })).max(7),
  hero: id.nullable().default(null),
});
export const correction = z.object({
  capture: z.iso.datetime({ offset: true }).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
}).refine((value) => (value.latitude == null) === (value.longitude == null), "Enter both coordinates.");
