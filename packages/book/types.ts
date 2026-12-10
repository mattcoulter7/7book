export const WIDTH = 720;
export const HEIGHT = 576;
export const STYLE = "7book-v1";
export const PAPER = "#fff8ef";
export const INK = "#29243a";
export const ACCENTS = ["#f47a62", "#f3d66b", "#aaa8eb", "#b9dcc5"];

export type Rect = { x: number; y: number; w: number; h: number };
export type AssetGeometry = { id: string; width: number; height: number; focalX: number; focalY: number; alt: string };
export type Story = {
  id: string; title: string; description: string; location: string; dates: string; accent: number;
  names?: string[]; hero: string | null; photos: AssetGeometry[];
  coordinates: { latitude: number; longitude: number } | null;
};
export type SceneText = { x: number; y: number; size: number; text: string; font: "title" | "body"; color?: string };
export type SceneFrame = Rect & { asset: string; crop: Rect; width: number; height: number; ppi: number; alt: string };
export type ScenePath = { path: string; fill: string; stroke?: string };
export type SceneDot = { x: number; y: number; r: number; color: string };
export type Page = {
  number: number; side: "left" | "right"; label: string; memory?: string;
  background: string; text: SceneText[]; frames: SceneFrame[]; rectangles: (Rect & { fill: string })[];
  paths?: ScenePath[]; dots?: SceneDot[];
};
export type Scene = { revision: number; style: string; title: string; width: number; height: number; pages: Page[] };
export type Warning = { page: number; asset: string; ppi: number; level: "note" | "warning" | "strong" };
