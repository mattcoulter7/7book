import { z } from "zod";
import { id } from "./index";

const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const coordinates = z.tuple([longitude, latitude]);
const polygon = z.array(z.array(coordinates).min(4).max(4096)).min(1).max(32);
export const searchBoundary = z.object({
  bounds: z.tuple([latitude, latitude, longitude, longitude]).refine(([south, north]) => south <= north),
  polygons: z.array(polygon).max(32).refine((areas) => areas.flat(2).length <= 4096).optional(),
});
export type SearchBoundary = z.infer<typeof searchBoundary>;

const searchArea = z.object({ latitude, longitude, radius: z.number().min(.1).max(1000), boundary: searchBoundary.optional() });
export type SearchArea = z.infer<typeof searchArea>;

const searchFacet = z.object({
  kind: z.enum(["tag", "person", "place", "date"]), label: z.string().trim().min(1).max(140),
  personKey: z.string().min(1).max(150).optional(),
  placeId: id.optional(),
}).refine((facet) => (!facet.personKey || facet.kind === "person") && (!facet.placeId || facet.kind === "place"));
export type SearchFacet = z.infer<typeof searchFacet>;
export type PhotoPersonOption = { label: string; personKey: string; importedLabel?: string };
export const photoSearch = z.object({
  batch:id.optional(), place:id.optional(), project: id.optional(), memory: id.optional(), reuse: z.boolean().optional(), details: z.boolean().optional(), ready: z.boolean().optional(),
  after: id.optional(),
  text: z.string().trim().max(160), visual: z.boolean().optional(),
  facets: z.array(searchFacet).max(12), area: searchArea.optional(), peopleMode: z.enum(["include", "only"]).optional(),
  me: z.boolean().optional(), sharedLibrary: z.boolean().optional(),
}).refine((input) => (!input.memory || input.project) && (!input.reuse || input.project && !input.memory)
  && (!input.sharedLibrary || !input.project) && (!input.batch || !input.project && !input.memory && !input.reuse && !input.sharedLibrary && !input.place)
  && (!input.place || !input.project && !input.memory && !input.reuse && !input.sharedLibrary && !input.batch));
export type PhotoSearch = z.infer<typeof photoSearch>;
