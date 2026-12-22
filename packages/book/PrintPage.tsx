import React from "react";
import { HEIGHT, INK, WIDTH, type Page } from "./types";
import type { BookDimensions } from "./formats";

export function PrintPage({ page, source, fallback, id, dimensions = { width: WIDTH, height: HEIGHT }, fillSheet }: {
  page: Page; source: (asset: string) => string; fallback?: (asset: string) => string; id?: string; dimensions?: BookDimensions; fillSheet?: boolean;
}) {
  const artwork = page.mapSource?.artwork;
  const basemapEnd = artwork ? page.mapSource?.basePaths ?? 0 : 0;
  return <svg id={id} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
    preserveAspectRatio={fillSheet ? "none" : undefined} overflow="hidden" role="img" aria-label={"Page " + page.number + " · " + page.label}>
    <rect width={dimensions.width} height={dimensions.height} fill={page.background} />
    {page.rectangles.map((rect, index) => <rect key={index} x={rect.x} y={rect.y} width={rect.w} height={rect.h} fill={rect.fill} />)}
    <g transform={page.pathOffsetX ? `translate(${page.pathOffsetX} 0)` : undefined}>
      {page.paths?.slice(0, basemapEnd).map((shape, index) => <path key={index} d={shape.path} fill={shape.fill} stroke={shape.stroke} />)}
      {artwork && <image href={source("map-" + artwork.key)} width={dimensions.width * 2} height={dimensions.height} preserveAspectRatio="none" />}
      {page.paths?.slice(basemapEnd).map((shape, index) => <path key={index} d={shape.path} fill={shape.fill} stroke={shape.stroke} />)}
    </g>
    {page.dots?.map((dot, index) => <circle key={index} cx={dot.x} cy={dot.y} r={dot.r} fill={dot.color} />)}
    {page.frames.map((frame) => <svg key={frame.asset} x={frame.x} y={frame.y} width={frame.w} height={frame.h}
      viewBox={[frame.crop.x, frame.crop.y, frame.crop.w, frame.crop.h].join(" ")} overflow="hidden" preserveAspectRatio="none">
      <title>{frame.alt}</title>
      {fallback && <image href={fallback(frame.asset)} width={frame.width} height={frame.height} preserveAspectRatio="none" />}
      <image href={source(frame.asset)} width={frame.width} height={frame.height} preserveAspectRatio="none"
        onError={fallback ? (event) => { event.currentTarget.style.visibility = "hidden"; } : undefined}
        onLoad={fallback ? (event) => { event.currentTarget.style.visibility = ""; } : undefined} />
    </svg>)}
    {page.overlays?.filter((rect) => !artwork || !rect.mapDetail).map((rect, index) => <rect key={index} x={rect.x} y={rect.y} width={rect.w} height={rect.h} fill={rect.fill} />)}
    {page.text.filter((line) => !artwork || !line.mapDetail).map((line, index) => <text key={index} x={line.x} y={line.y} fill={line.color ?? INK} fontSize={line.size}
      fontWeight={line.font === "story" ? 700 : undefined}
      fontFamily={(line.font === "title" ? "'7book Title', 'Titan One'" : line.font === "story" ? "'7book Story', 'Fraunces'" : "'7book Body', 'DM Sans'") + ", 'Noto Sans CJK SC', sans-serif"}>{line.text}</text>)}
  </svg>;
}
