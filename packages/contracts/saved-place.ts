import { z } from "zod";

export const savedPlace = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  regions: z.array(z.string().trim().min(1).max(100)).max(12).optional(),
});
export type SavedPlace = z.infer<typeof savedPlace>;
