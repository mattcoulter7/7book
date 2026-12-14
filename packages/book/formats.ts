import { HEIGHT, WIDTH } from "./types";

function metric(name: string, widthCm: number, heightCm: number) {
  return { label: `${name} · ${widthCm} × ${heightCm} cm`, width: widthCm * 72 / 2.54, height: heightCm * 72 / 2.54 };
}

export const bookFormats = {
  "13x10": metric("Small landscape", 13, 10),
  "14x14": metric("Medium square", 14, 14),
  "20x15": metric("Medium landscape", 20, 15),
  "21x21": metric("Large square", 21, 21),
  "28x21": metric("Large landscape", 28, 21),
  "21x28": metric("Large portrait", 21, 28),
  "30x30": metric("XL square", 30, 30),
  "39x29": metric("XL landscape", 39, 29),
  legacy: { label: "Landscape · 10 × 8 inches", width: WIDTH, height: HEIGHT },
};

export type BookSize = keyof typeof bookFormats;
export type BookDimensions = { width: number; height: number };

export function isBookSize(value: unknown): value is BookSize {
  return typeof value === "string" && Object.hasOwn(bookFormats, value);
}

export function bookSize(value: string | null | undefined): BookSize {
  return isBookSize(value) ? value : "legacy";
}
