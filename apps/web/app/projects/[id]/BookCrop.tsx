"use client";

import { useRef, type CSSProperties, type PointerEvent } from "react";
import type { Rect, SceneFrame } from "@7book/book/types";
import type { BookDimensions } from "@7book/book/formats";

export type CropPoint = { x: number; y: number };
export const cropPoint = (frame: SceneFrame, region = frame.crop) => ({
  x: (region.x + region.w / 2) / frame.width,
  y: (region.y + region.h / 2) / frame.height,
});

export function BookCrop({ frame, region = frame.crop, dimensions, point, busy, preview, save }: {
  frame: SceneFrame; region?: Rect; dimensions: BookDimensions; point: CropPoint; busy: boolean;
  preview: (point?: CropPoint) => void; save: (next: CropPoint, before: CropPoint) => void;
}) {
  const drag = useRef<{ id: number; x: number; y: number; dx: number; dy: number; start: CropPoint }>(null);
  const width = region.w / frame.width;
  const height = region.h / frame.height;
  const horizontal = width < .999;
  const vertical = height < .999;
  const clamp = (value: number, size: number) => Math.max(size / 2, Math.min(1 - size / 2, value));
  const offset = (start: CropPoint, x: number, y: number) => ({ x: clamp(start.x + x, width), y: clamp(start.y + y, height) });
  const moved = (event: PointerEvent<HTMLButtonElement>, start: NonNullable<typeof drag.current>) =>
    offset(start.start, (start.x - event.clientX) * start.dx, (start.y - event.clientY) * start.dy);
  const changed = (a: CropPoint, b: CropPoint) => Math.abs(a.x - b.x) > .00001 || Math.abs(a.y - b.y) > .00001;
  return <button type="button" className="book-crop-frame"
    aria-label={`Position photo in book · ${frame.alt}`} title="Drag to position the photo"
    aria-keyshortcuts={[horizontal?"ArrowLeft ArrowRight":"",vertical?"ArrowUp ArrowDown":""].filter(Boolean).join(" ")}
    aria-disabled={busy}
    style={{
      left: frame.x / dimensions.width * 100 + "%", top: frame.y / dimensions.height * 100 + "%",
      width: frame.w / dimensions.width * 100 + "%", height: frame.h / dimensions.height * 100 + "%",
      touchAction: "none",
    } as CSSProperties}
    onPointerDown={(event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.stopPropagation();
      if (busy) return;
      const box = event.currentTarget.getBoundingClientRect();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY,
        dx: frame.crop.w / frame.width / box.width, dy: frame.crop.h / frame.height / box.height, start: point };
    }}
    onPointerMove={(event) => { if (drag.current?.id === event.pointerId) preview(moved(event, drag.current)); }}
    onPointerUp={(event) => {
      const start = drag.current;
      if (!start || start.id !== event.pointerId) return;
      drag.current = null;
      const next = moved(event, start);
      if (changed(next, start.start)) save(next, start.start);
      preview();
    }}
    onLostPointerCapture={() => { if (drag.current) { const original = drag.current.start; drag.current = null; preview(original); } }}
    onKeyDown={(event) => {
      if (busy || drag.current) return;
      const step = event.shiftKey ? .12 : .03;
      const x = horizontal ? Number(event.key === "ArrowLeft") - Number(event.key === "ArrowRight") : 0;
      const y = vertical ? Number(event.key === "ArrowUp") - Number(event.key === "ArrowDown") : 0;
      if (!x && !y) return;
      event.preventDefault();
      const next = offset(point, x * step, y * step);
      if (changed(next, point)) save(next, point);
    }} />;
}
