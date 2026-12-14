import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { bundledFontCss } from "./fonts";
import { PrintPage } from "./PrintPage";
import type { BookDimensions } from "./formats";
import type { Scene } from "./types";

export function chromiumSheet({ width, height }: BookDimensions) {
  // Six points are whole units in both CSS pixels and Chromium's print paper grid.
  return { width: Math.ceil(width / 6) * 6, height: Math.ceil(height / 6) * 6 };
}

export function printDocument(scene: Scene, source: (asset: string) => string) {
  const { width, height } = scene;
  const sheet = chromiumSheet(scene);
  const size = `${sheet.width}pt ${sheet.height}pt`;
  const css = `${bundledFontCss}
@page { size: ${size}; margin: 0; }
* { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
body { margin: 0; }
article { width: ${sheet.width}pt; height: ${sheet.height}pt; overflow: hidden; }
article > svg { display: block; width: 100%; height: 100%; }
@media print { article:not(:last-child) { break-after: page; } }
@media screen {
  body { background: #e9e6e4; }
  main { display: flex; flex-wrap: wrap; margin: auto; max-width: 1440px; }
  article { width: 50%; height: auto; aspect-ratio: ${width} / ${height}; }
  ${scene.pages[0]?.side === "right" ? "article:first-child { margin-left: 50%; }" : ""}
}`;

  return "<!doctype html>" + renderToStaticMarkup(<html lang="en"><head>
    <meta charSet="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{scene.title}</title>
    <style>{css}</style>
  </head><body><main>{scene.pages.map((page) => <article key={page.number}>
    <PrintPage page={page} source={source} dimensions={{ width, height }} fillSheet />
  </article>)}</main></body></html>);
}
