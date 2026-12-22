import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { create } from "fontkit";
import type { PrintFont, Scene } from "./types";

function fontPackage(name: string) {
  let directory = process.cwd();
  while (true) {
    const candidate = join(directory, "node_modules", name);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(directory);
    if (parent === directory) throw new Error("Missing bundled font package " + name);
    directory = parent;
  }
}
export const fontFiles = [
  { family: "7book Title", package: "@fontsource/titan-one", font: "titan-one", weight: 400, subsets: ["latin", "latin-ext"] },
  { family: "7book Body", package: "@fontsource/dm-sans", font: "dm-sans", weight: 400, subsets: ["latin", "latin-ext"] },
  { family: "7book Story", package: "@fontsource/fraunces", font: "fraunces", weight: 700, subsets: ["latin", "latin-ext"] },
].flatMap((font) => font.subsets.map((subset) => {
  const directory = fontPackage(font.package);
  const file = `${font.weight}.css`;
  const css = readFileSync(join(directory, file), "utf8");
  const stem = `${font.font}-${subset}-${font.weight}-normal`;
  const face = css.split("}").find((block) => block.includes(`/files/${stem}.woff2`));
  const unicodeRange = face?.match(/unicode-range:\s*([^;]+);/)?.[1];
  if (!unicodeRange) throw new Error(`Missing font coverage in ${font.package}/${file}`);
  return { ...font, subset, unicodeRange, data: readFileSync(join(directory, "files", stem + ".woff2")) };
}));

export const bundledFontCss = fontFiles.map(({ family, weight, data, unicodeRange }) =>
  `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:font/woff2;base64,${data.toString("base64")}) format('woff2');unicode-range:${unicodeRange};}`
).join("\n");

export const fontHashes = Object.fromEntries(fontFiles.map((file) => [
  file.font + "-" + file.subset, createHash("sha256").update(file.data).digest("hex"),
]));
export function sceneFontHashes(scene: Scene) {
  const story = scene.pages.some(page => page.text.some(line => line.font === "story"));
  return Object.fromEntries(Object.entries(fontHashes).filter(([name]) => story || !name.startsWith("fraunces-")));
}
const fonts = fontFiles.map((file) => ({ ...file, layout: create(file.data) }));
function fontSections(family: PrintFont) {
  return fonts.filter((file) => file.family === (family === "title" ? "7book Title" : family === "story" ? "7book Story" : "7book Body"));
}

export function lineMetrics(size: number, family: PrintFont) {
  const { layout } = fontSections(family)[0];
  if (!("unitsPerEm" in layout)) throw new Error("Expected an individual font face");
  return { ascent: Math.ceil(size * Math.max(0.96, layout.ascent / layout.unitsPerEm)),
    descent: Math.ceil(size * Math.max(0.25, -layout.descent / layout.unitsPerEm)) };
}

export function measure(line: string, size: number, family: PrintFont) {
  const sections = fontSections(family);
  const basic = sections[0].layout;
  if ("hasGlyphForCodePoint" in basic && Array.from(line).every((character) => basic.hasGlyphForCodePoint(character.codePointAt(0)!))) {
    return basic.layout(line).advanceWidth * size / basic.unitsPerEm;
  }
  return Array.from(line).reduce((total, character) => {
    for (const { layout } of sections) {
      const code = character.codePointAt(0)!;
      if ("hasGlyphForCodePoint" in layout && layout.hasGlyphForCodePoint(code)) {
        return total + layout.glyphForCodePoint(code).advanceWidth * size / layout.unitsPerEm;
      }
    }
    return total + size * 1.1;
  }, 0);
}
