import React from "react";
import { HEIGHT, INK, WIDTH, type Page } from "./types";

export function PrintPage({ page, source, fallback, id }: {
  page: Page; source: (asset: string) => string; fallback?: (asset: string) => string; id?: string;
}) {
  return <svg id={id} xmlns="http://www.w3.org/2000/svg" viewBox={"0 0 " + WIDTH + " " + HEIGHT} role="img" aria-label={"Page " + page.number + " · " + page.label}>
    <rect width={WIDTH} height={HEIGHT} fill={page.background} />
    {page.rectangles.map((rect, index) => <rect key={index} x={rect.x} y={rect.y} width={rect.w} height={rect.h} fill={rect.fill} />)}
    {page.paths?.map((shape, index) => <path key={index} d={shape.path} fill={shape.fill} stroke={shape.stroke} />)}
    {page.dots?.map((dot, index) => <circle key={index} cx={dot.x} cy={dot.y} r={dot.r} fill={dot.color} />)}
    {page.frames.map((frame) => <svg key={frame.asset} x={frame.x} y={frame.y} width={frame.w} height={frame.h}
      viewBox={[frame.crop.x, frame.crop.y, frame.crop.w, frame.crop.h].join(" ")} overflow="hidden" preserveAspectRatio="none">
      <title>{frame.alt}</title>
      {fallback && <image href={fallback(frame.asset)} width={frame.width} height={frame.height} preserveAspectRatio="none" />}
      <image href={source(frame.asset)} width={frame.width} height={frame.height} preserveAspectRatio="none"
        onError={fallback ? (event) => { event.currentTarget.style.visibility = "hidden"; } : undefined}
        onLoad={fallback ? (event) => { event.currentTarget.style.visibility = ""; } : undefined} />
    </svg>)}
    {page.overlays?.map((rect, index) => <rect key={index} x={rect.x} y={rect.y} width={rect.w} height={rect.h} fill={rect.fill} />)}
    {page.text.map((line, index) => <text key={index} x={line.x} y={line.y} fill={line.color ?? INK} fontSize={line.size}
      fontFamily={(line.font === "title" ? "'7book Title', 'Titan One'" : "'7book Body', 'DM Sans'") + ", 'Noto Sans CJK SC', sans-serif"}>{line.text}</text>)}
  </svg>;
}
