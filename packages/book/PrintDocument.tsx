import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { bundledFontCss } from "./fonts";
import { PrintPage } from "./PrintPage";
import { HEIGHT, WIDTH, type Scene } from "./types";

export function printDocument(scene: Scene, source: (asset: string) => string) {
  const size = `${WIDTH}pt ${HEIGHT}pt`;
  const css = `${bundledFontCss}
@page { size: ${size}; margin: 0; }
* { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
body { margin: 0; }
article { width: ${WIDTH}pt; height: ${HEIGHT}pt; overflow: hidden; }
article > svg { display: block; width: 100%; height: 100%; }
@media print { article:not(:last-child) { break-after: page; } }
@media screen {
  body { background: #e9e6e4; }
  main { display: flex; flex-wrap: wrap; margin: auto; max-width: 1440px; }
  article { width: 50%; height: auto; aspect-ratio: ${WIDTH} / ${HEIGHT}; }
  article:first-child { margin-left: 50%; }
}`;

  return "<!doctype html>" + renderToStaticMarkup(<html lang="en"><head>
    <meta charSet="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{scene.title}</title>
    <style>{css}</style>
  </head><body><main>{scene.pages.map((page) => <article key={page.number}>
    <PrintPage page={page} source={source} />
  </article>)}</main></body></html>);
}
