import { HEIGHT, WIDTH } from "./types";

function metric(name: string, widthCm: number, heightCm: number) {
  return { label: `${name} · ${widthCm} × ${heightCm} cm`, width: widthCm * 72 / 2.54, height: heightCm * 72 / 2.54 };
}

function inches(name: string, widthIn: number, heightIn: number) {
  return { label: `${name} · ${widthIn} × ${heightIn} inches`, width: widthIn * 72, height: heightIn * 72 };
}

export const inchBookSizes = ["8x6", "11x8.5", "14x10.5"] as const;
export const paperBookSizes = ["a4-portrait", "a4-landscape", "a5-portrait", "a5-landscape"] as const;

export const bookFormats = {
  "13x10": metric("Small landscape", 13, 10),
  "14x14": metric("Medium square", 14, 14),
  "20x15": metric("Medium landscape", 20, 15),
  "21x21": metric("Large square", 21, 21),
  "28x21": metric("Large landscape", 28, 21),
  "21x28": metric("Large portrait", 21, 28),
  "30x30": metric("XL square", 30, 30),
  "39x29": metric("XL landscape", 39, 29),
  "8x6": inches("Small landscape", 8, 6),
  "11x8.5": inches("Medium landscape", 11, 8.5),
  "14x10.5": inches("Large landscape", 14, 10.5),
  "a4-portrait": metric("A4 portrait", 21, 29.7),
  "a4-landscape": metric("A4 landscape", 29.7, 21),
  "a5-portrait": metric("A5 portrait", 14.8, 21),
  "a5-landscape": metric("A5 landscape", 21, 14.8),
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
