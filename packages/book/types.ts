export const WIDTH = 720;
export const HEIGHT = 576;
export const STYLE = "7book-v6";
export const PAPER = "#fff8ee";
export const INK = "#272238";
export const ACCENTS = ["#ff795f", "#f7d66b", "#b7b0ed", "#b8ddc9"];

export type Rect = { x: number; y: number; w: number; h: number };
export type CropIntent = { x: number; y: number; zoom: number };
export type AssetGeometry = { id: string; width: number; height: number; focalX: number; focalY: number; cropZoom?: number; alt: string; note?: string; score?: number | null };
export type PhotoFit = "fill" | "fit";
export type PageLayout = "auto" | "single";
export type PaperStyle = "warm" | "tinted";
export type CoverColor = "paper" | "plum" | "butter" | "coral";
export type PrintFont = "title" | "body" | "story";
export type VisitRecipePart = { kind: "page" | "feature" | "panorama"; assets: string[] };
/** The ordered selection and a printable partition. A panorama consumes two
 * facing leaves from one asset. Geometry is always rebuilt by the renderer. */
export type VisitRecipe = { version: 1; photos: string[]; parts: VisitRecipePart[] };
export type Story = {
  id: string; title: string; description: string; location: string; dates: string; accent: number;
  logicalId?: string; recipe?: VisitRecipe;
  names?: string[]; hero: string | null; photos: AssetGeometry[]; photoFit?: PhotoFit;
  chapter?: string | null; note?: string; captionTitle?: string;
  paperStyle?: PaperStyle; pageLayout?: PageLayout; captions?: boolean; captionYear?: boolean;
  coordinates: { latitude: number; longitude: number } | null;
  places?: { latitude: number; longitude: number; name: string | null; photos: number }[];
  destinations?: { name: string | null; photos: number; googlePlaceId?: string | null }[];
  googlePlaceId?: string | null;
  placeAttribution?: string;
};
export type SceneText = { x: number; y: number; size: number; text: string; font: PrintFont; color?: string; bounds?: Rect; mapDetail?: boolean };
export type SceneFrame = Rect & { asset: string; crop: Rect; width: number; height: number; ppi: number; alt: string; cropIntent?: CropIntent };
export type ScenePath = { path: string; fill: string; stroke?: string };
export type SceneDot = { x: number; y: number; r: number; color: string };
export type Page = {
  number: number; side: "left" | "right"; label: string; memory?: string; googlePlaceId?: string;
  background: string; text: SceneText[]; frames: SceneFrame[]; rectangles: (Rect & { fill: string })[];
  overlays?: (Rect & { fill: string; mapDetail?: boolean })[];
  paths?: ScenePath[]; dots?: SceneDot[]; pathOffsetX?: number;
  mapSource?: { version: string; bounds: [number, number, number, number];
    view?: { longitude: number; latitude: number; scale: number }; basePaths?: number;
    artwork?: { key: string; width: number; height: number; bytes: number } };
};
export type Scene = { revision: number; style: string; title: string; width: number; height: number; pages: Page[];
  format?: import("./formats").BookSize };
export type Warning = { page: number; asset: string; ppi: number; level: "note" | "warning" | "strong" };
