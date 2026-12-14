import { z } from "zod";
import { revision } from "./index";

export const fullCrop = { x: 0, y: 0, width: 1, height: 1 };
const unit = z.number().min(0).max(1);
export const cropRectangle = z.object({ x: unit, y: unit, width: unit, height: unit })
  .refine(({ x, y, width, height }) => width >= .02 && height >= .02 && x + width <= 1.0000001 && y + height <= 1.0000001);
export type CropRectangle = z.infer<typeof cropRectangle>;
const quarterTurns = z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]);
export const rotationSuggestion = z.object({
  turn: z.union([z.literal(90), z.literal(180), z.literal(270)]),
  confidence: z.number().min(0).max(1),
  evidence: z.string().trim().min(1).max(110),
});
export const photoTransform = z.object({ turn: quarterTurns, crop: cropRectangle });
export type PhotoTransform = z.infer<typeof photoTransform>;
export const photoEdit = z.discriminatedUnion("op", [
  z.object({ op: z.literal("edit"), revision, turn: quarterTurns, crop: cropRectangle }),
  z.object({ op: z.literal("restore"), revision }),
  z.object({ op: z.literal("undoEdit"), change: z.uuid() }),
]);

export function composePhotoEdit(current: PhotoTransform, crop: CropRectangle, turn: number): PhotoTransform {
  const { x, y, width, height } = crop;
  const original = current.turn === 90 ? { x: y, y: 1 - x - width, width: height, height: width }
    : current.turn === 180 ? { x: 1 - x - width, y: 1 - y - height, width, height }
    : current.turn === 270 ? { x: 1 - y - height, y: x, width: height, height: width } : crop;
  const prior = current.crop;
  return {
    turn: ((current.turn + turn) % 360) as PhotoTransform["turn"],
    crop: {
      x: Math.max(0, prior.x + prior.width * original.x),
      y: Math.max(0, prior.y + prior.height * original.y),
      width: prior.width * original.width,
      height: prior.height * original.height,
    },
  };
}
